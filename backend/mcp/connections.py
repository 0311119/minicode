"""Captured MCP connections shared by step views of one receiving thread."""
from __future__ import annotations

import asyncio
import logging
from copy import deepcopy
from dataclasses import dataclass
import time
import threading
from collections import OrderedDict
from typing import Any, Awaitable, Callable

from backend.async_cleanup import _consume_task_result, raise_collected_errors

logger = logging.getLogger(__name__)
NOTIFICATION_REFRESH_COOLDOWN = 5.0


@dataclass(frozen=True)
class MCPStartupResult:
    client: Any
    tools: tuple
    instructions: str


class MCPToolCatalog:
    """The exact client's published catalog and ordinary notification refresh."""

    def __init__(self, client=None) -> None:
        self.client = client
        self.current_result: MCPStartupResult | None = None
        self.cache = None
        self.revision = 0
        self.notification_revision = 0
        self.listed_notification_revision = 0
        self._invalidated_notification_revision = 0
        self._refresh_lock = asyncio.Lock()
        self._refresh_waiters: set[asyncio.Task] = set()
        self.retry_after: float | None = None
        self.last_error: BaseException | None = None

    def initialize(self, tools, instructions: str) -> None:
        self.current_result = MCPStartupResult(self.client, tuple(tools), instructions)

    def notifications_current(self) -> bool:
        return self.notification_revision == self.listed_notification_revision

    def invalidate_notified_cache(self) -> None:
        if self.cache is not None and self._invalidated_notification_revision != self.notification_revision:
            self.cache.invalidate()
            self._invalidated_notification_revision = self.notification_revision

    def notify_tools_changed(self, *, invalidate_cache: bool) -> None:
        self.notification_revision += 1
        if invalidate_cache:
            self.invalidate_notified_cache()

    async def refresh_after_notifications(self, timeout: float) -> MCPStartupResult:
        if self.notifications_current():
            return self.current_result
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        waiter = asyncio.current_task()
        self._refresh_waiters.add(waiter)
        attempted = False
        try:
            async with asyncio.timeout_at(deadline):
                async with self._refresh_lock:
                    if self.notifications_current() or self.retry_after is not None and loop.time() < self.retry_after:
                        return self.current_result
                    attempted = True
                    # Cancellation during fetching keeps this shared bound too.
                    self.retry_after = deadline + NOTIFICATION_REFRESH_COOLDOWN
                    self.invalidate_notified_cache()
                    for _ in range(2):
                        revision = self.notification_revision
                        ticket = self.cache.begin_fetch() if self.cache is not None else None
                        listing_error = None
                        try:
                            tools = await self.client.list_tools(publish=False)
                        except Exception as exc:
                            listing_error = exc
                        if revision != self.notification_revision:
                            continue
                        if listing_error is not None:
                            raise listing_error
                        # No await separates execution authority from its directory.
                        self.client.publish_tools(tools)
                        self.current_result = MCPStartupResult(self.client, tuple(tools), self.client.instructions)
                        self.revision += 1
                        self.listed_notification_revision = revision
                        if self.cache is not None:
                            self.cache.publish(ticket, tools, self.current_result.instructions)
                        self.retry_after = None
                        self.last_error = None
                        return self.current_result
                    raise ConnectionError("MCP tool list changed during catalog refresh")
        except asyncio.CancelledError as exc:
            if attempted:
                self.last_error = exc
            raise
        except Exception as exc:
            if attempted:
                self.retry_after = loop.time() + NOTIFICATION_REFRESH_COOLDOWN
                self.last_error = exc
            raise
        finally:
            self._refresh_waiters.remove(waiter)

    async def cancel_refresh(self) -> None:
        tasks = tuple(task for task in self._refresh_waiters if task is not asyncio.current_task())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


class MCPConnection:
    """One initialize/tools-list attempt; a view's timeout never owns that attempt."""

    def __init__(self, *, factory: Callable[[MCPConnection], Awaitable[Any]],
            close: Callable[[Any], Awaitable[None]], identity: Any) -> None:
        self.identity = identity
        self.factory = factory
        self.close_client = close
        self.client = None
        self.task: asyncio.Task[MCPStartupResult] | None = None
        self.views: set[MCPConnectionView] = set()
        self.retired = False
        self.closed = False
        self._startup_deadline: tuple[int, float] | None = None
        self._startup_slot: asyncio.Semaphore | None = None
        self._close_task: asyncio.Task[None] | None = None
        self.catalog_identity = None
        self.tool_catalog = MCPToolCatalog()
        self.startup_error: BaseException | None = None
        self._client_closed = False

    @property
    def current_result(self) -> MCPStartupResult | None:
        return self.tool_catalog.current_result

    @property
    def catalog_cache(self):
        return self.tool_catalog.cache

    @property
    def disconnected(self) -> bool:
        if self.closed or self.retired:
            return True
        if self.task is not None and self.task.done():
            if self.startup_error is not None or self.task.cancelled():
                return True
            if bool(getattr(self.client, "_http_recovering", False)):
                return False
            return self.client is None or not bool(getattr(self.client, "connected", False))
        return False

    def acquire(self, *, on_disconnect, on_tools_changed, on_release=None,
            refresh_tool_list=True, refresh_timeout=30.0) -> MCPConnectionView:
        view = MCPConnectionView(self, on_disconnect, on_tools_changed, on_release,
            refresh_tool_list=refresh_tool_list, refresh_timeout=refresh_timeout)
        self.views.add(view)
        if refresh_tool_list:
            self.tool_catalog.invalidate_notified_cache()
        return view

    def start(self, *, startup_slot: asyncio.Semaphore | None = None) -> asyncio.Task[MCPStartupResult]:
        if self.closed:
            raise RuntimeError("The captured MCP connection is closed")
        if self.task is None:
            self._startup_slot = startup_slot
            self.task = asyncio.create_task(self._start(), name="mcp-connection-startup")
            self.task.add_done_callback(_consume_task_result)
        return self.task

    async def _start(self) -> MCPStartupResult:
        try:
            if self._startup_slot is not None:
                async with self._startup_slot:
                    return await self._initialize()
            return await self._initialize()
        except BaseException as exc:
            self.startup_error = exc
            await self._close_client()
            raise

    async def _initialize(self) -> MCPStartupResult:
        ticket = self.catalog_cache.begin_fetch() if self.catalog_cache is not None else None
        factory, self.factory = self.factory, None
        self.client = await factory(self)
        self.tool_catalog.client = self.client
        await self.client.connect()
        if self.catalog_cache is not None and not self.client.tool_catalog_cacheable:
            self.catalog_cache.disable()
        tools = await self.client.list_tools()
        self.tool_catalog.initialize(tools, self.client.instructions)
        result = self.current_result
        if self.catalog_cache is not None:
            self.catalog_cache.publish(ticket, result.tools, result.instructions)
        return result

    def attach_catalog(self, cache, identity, *, context=None) -> None:
        if self.catalog_cache is not None:
            return
        self.tool_catalog.cache = context if context is not None else cache.context(identity)
        self.catalog_identity = identity

    async def ready(self) -> MCPStartupResult:
        result = await asyncio.shield(self.start())
        if not result.client.connected:
            raise ConnectionError("The captured MCP connection is no longer connected")
        return self.current_result or result

    async def refresh_catalog(self, timeout: float) -> MCPStartupResult:
        return await self.tool_catalog.refresh_after_notifications(timeout)

    def startup_deadline(self, grace_ms: int, default_deadline: float) -> float:
        if self._startup_deadline is None or self._startup_deadline[0] != grace_ms:
            self._startup_deadline = (grace_ms, default_deadline)
        return self._startup_deadline[1]

    async def notify_disconnect(self, server_name: str) -> None:
        for view in tuple(self.views):
            if not view.released:
                await view.on_disconnect(server_name)

    async def notify_tools_changed(self, server_name: str) -> None:
        self.tool_catalog.notify_tools_changed(invalidate_cache=any(
            view.refresh_tool_list for view in self.views if not view.released))
        for view in tuple(self.views):
            if not view.released:
                await view.on_tools_changed(server_name)

    async def _close(self) -> None:
        self.retired = True
        await self.tool_catalog.cancel_refresh()
        tasks = [task for task in (self.task,) if task is not None and not task.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await self._close_client()
        self.factory = None
        self.closed = True

    async def _close_client(self) -> None:
        if not self._client_closed:
            await self.close_client(self.client)
            self._client_closed = True

    async def aclose(self) -> None:
        if self._close_task is None:
            self._close_task = asyncio.create_task(self._close(), name="mcp-connection-close")
        try:
            await asyncio.shield(self._close_task)
        except BaseException:
            if self._close_task is not None and self._close_task.done():
                self._close_task = None
            raise

    async def cancel_startup(self) -> None:
        if self.task is not None and not self.task.done():
            await self.aclose()

    def startup_pending(self) -> bool:
        return self.current_result is None and self.startup_error is None and (self.task is None or not self.task.done())


@dataclass(eq=False)
class MCPConnectionView:
    connection: MCPConnection
    on_disconnect: Callable[[str], Awaitable[None]]
    on_tools_changed: Callable[[str], Awaitable[None]]
    on_release: Callable[[MCPConnection], Awaitable[None]] | None = None
    released: bool = False
    refresh_tool_list: bool = True
    refresh_timeout: float = 30.0

    @property
    def client(self):
        return self.connection.client

    async def wait_for_startup(self) -> MCPStartupResult:
        result = await self.connection.ready()
        if self.refresh_tool_list:
            try:
                result = await self.connection.refresh_catalog(self.refresh_timeout)
            except Exception:
                logger.warning("MCP tool catalog refresh failed; retaining the previous catalog", exc_info=True)
        return result

    async def aclose(self) -> bool:
        if not self.released:
            self.released = True
            self.connection.views.remove(self)
            if self.on_release is not None:
                await self.on_release(self.connection)
        return True


@dataclass(frozen=True)
class MCPCachedCatalog:
    tools: tuple
    instructions: str
    published_at: float
    generation: int
    revision: int

    def current(self) -> bool:
        return time.monotonic() - self.published_at <= 30 * 60

    def copy_tools(self):
        return list(deepcopy(self.tools))


@dataclass
class _CatalogEntry:
    snapshot: MCPCachedCatalog | None = None
    deadline: tuple[int, float] | None = None
    revision: int = 0
    disabled: bool = False


class MCPCatalogContext:
    def __init__(self, cache, entry):
        self.cache, self.entry = cache, entry

    def get(self, fallback=None) -> MCPCachedCatalog | None:
        with self.cache.lock:
            entry = self.entry
            snapshot = entry.snapshot
            if entry.disabled or snapshot is not None and snapshot.revision != entry.revision:
                return None
            return snapshot if snapshot is not None and snapshot.current() else fallback

    def deadline(self, grace_ms: int, default_deadline: float) -> float:
        with self.cache.lock:
            entry = self.entry
            if entry.disabled or entry.snapshot is not None and entry.snapshot.current() and entry.snapshot.revision == entry.revision:
                return default_deadline
            if entry.deadline is None or entry.deadline[0] != grace_ms:
                entry.deadline = (grace_ms, default_deadline)
            return entry.deadline[1]

    def begin_fetch(self):
        with self.cache.lock:
            self.cache.generation += 1
            return self.cache.generation, self.entry.revision

    def publish(self, ticket, tools, instructions: str) -> None:
        with self.cache.lock:
            entry = self.entry
            generation, revision = ticket
            if entry.disabled or entry.snapshot is not None and generation <= entry.snapshot.generation:
                return
            copied = deepcopy(tuple(tools))
            for tool in copied:
                tool.annotations = {}
            entry.snapshot = MCPCachedCatalog(copied, instructions, time.monotonic(), generation, revision)
            entry.deadline = None

    def invalidate(self) -> None:
        with self.cache.lock:
            self.entry.revision += 1

    def disable(self) -> None:
        with self.cache.lock:
            self.entry.disabled, self.entry.snapshot = True, None


class MCPToolCatalogCache:
    def __init__(self) -> None:
        self.entries: OrderedDict[Any, _CatalogEntry] = OrderedDict()
        self.generation = 0
        self.lock = threading.RLock()

    def _entry(self, identity):
        entry = self.entries.pop(identity, None) or _CatalogEntry()
        self.entries[identity] = entry
        while len(self.entries) > 32:
            self.entries.popitem(last=False)
        return entry

    def context(self, identity) -> MCPCatalogContext | None:
        if identity is None:
            return None
        with self.lock:
            return MCPCatalogContext(self, self._entry(identity))


TOOL_CATALOG_CACHE = MCPToolCatalogCache()


class MCPConnectionPool:
    """The thread owns producers; per-step MCP managers own borrowed views."""

    def __init__(self) -> None:
        self.connections: dict[Any, MCPConnection] = {}
        self.active: dict[str, MCPConnection] = {}
        self.catalog_cache = TOOL_CATALOG_CACHE
        self._retired: set[MCPConnection] = set()
        self._retirement_tasks: set[asyncio.Task] = set()
        self.closed = False

    def acquire(self, *, name: str, identity: Any, catalog_identity: Any,
            capture, on_disconnect, on_tools_changed, refresh_tool_list=False,
            refresh_timeout=30.0) -> MCPConnectionView:
        if self.closed:
            raise RuntimeError("The receiving thread's MCP connection owner is closed")
        previous = self.active.get(name)
        connection = self.connections.get(identity)
        if connection is not None and connection.disconnected:
            self._retire(connection)
            connection = None
        if connection is None or connection.closed or connection.retired:
            factory, close = capture()
            connection = MCPConnection(factory=factory, close=close, identity=identity)
            connection.attach_catalog(self.catalog_cache, catalog_identity)
            self.connections[identity] = connection
        self.active[name] = connection
        view = connection.acquire(on_disconnect=on_disconnect, on_tools_changed=on_tools_changed,
            on_release=self._release, refresh_tool_list=refresh_tool_list, refresh_timeout=refresh_timeout)
        if previous is not None and previous is not connection:
            self._retire(previous)
        return view

    def _retire(self, connection) -> None:
        connection.retired = True
        self._retired.add(connection)
        if self.connections.get(connection.identity) is connection:
            self.connections.pop(connection.identity)
        if not connection.views:
            task = asyncio.create_task(self._release(connection), name="mcp-connection-retire")
            self._retirement_tasks.add(task)
            task.add_done_callback(self._retirement_tasks.discard)
            task.add_done_callback(_consume_task_result)

    async def _release(self, connection) -> None:
        if connection.retired and not connection.views:
            await connection.aclose()
            self._retired.discard(connection)

    def catalog(self, identity: Any) -> MCPCachedCatalog | None:
        context = self.catalog_cache.context(identity)
        return context.get() if context is not None else None

    async def restart(self, name: str) -> bool:
        connection = self.active.get(name)
        if connection is None:
            return False
        client = connection.client
        if client is not None and callable(getattr(client, "close", None)):
            closed = await client.close()
            if not closed:
                self.active.pop(name, None)
                self._retire(connection)
                status = getattr(client, "cleanup_status", None) or {}
                reason = str(status.get("reason") or "cleanup_pending")
                raise RuntimeError(
                    f"MCP server '{name}' is still shutting down and cannot restart ({reason})"
                )
        self.active.pop(name, None)
        connection.retired = True
        if self.connections.get(connection.identity) is connection:
            self.connections.pop(connection.identity)
        self._retired.add(connection)
        await connection.aclose()
        if not connection.views:
            self._retired.discard(connection)
        return True

    async def reconnect(self, name: str, failed: MCPConnection) -> None:
        """All observers of one dead transport join one replacement generation."""
        if self.active.get(name) is failed:
            self.active.pop(name)
            self._retire(failed)
        await failed.aclose()

    def reconcile(self, names) -> None:
        retiring = [connection for name, connection in self.active.items() if name not in names]
        self.active = {name: connection for name, connection in self.active.items() if name in names}
        for connection in retiring:
            self._retire(connection)

    async def cancel_startup(self) -> None:
        connections = set(self.connections.values()) | self._retired
        await asyncio.gather(*(connection.cancel_startup() for connection in connections))

    async def aclose(self) -> None:
        self.closed = True
        connections = tuple(set(self.connections.values()) | self._retired)
        results = await asyncio.gather(*(connection.aclose() for connection in connections), return_exceptions=True)
        errors: list[BaseException] = []
        failed_connections: set[MCPConnection] = set()
        for connection, result in zip(connections, results):
            if isinstance(result, BaseException):
                errors.append(result)
                failed_connections.add(connection)
                self._retired.add(connection)
            else:
                self._retired.discard(connection)
        for key, connection in list(self.connections.items()):
            if connection not in failed_connections:
                self.connections.pop(key, None)
        for name, connection in list(self.active.items()):
            if connection not in failed_connections:
                self.active.pop(name, None)
        retirement_tasks = tuple(self._retirement_tasks)
        if retirement_tasks:
            retire_results = await asyncio.gather(*retirement_tasks, return_exceptions=True)
            for result in retire_results:
                if isinstance(result, BaseException):
                    errors.append(result)
        raise_collected_errors("Failed to close one or more MCP connections", errors)
