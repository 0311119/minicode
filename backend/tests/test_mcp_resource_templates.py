import asyncio
import json
from pathlib import Path
import sys
import time

import pytest
from mcp.shared.exceptions import McpError
from mcp.types import ErrorData

from backend.services.tool_registry_factory import build_tool_registry as _build_tool_registry
from backend.artifact.store import ArtifactStore
from backend.mcp.client import MCPAuthenticationError, MCPClient, MCPServerCapabilities
from backend.mcp.manager import ServerStatus, classify_mcp_phase
from backend.mcp.manager import MCP_DEFAULT_TOOL_TIMEOUT_SECONDS
from backend.tools.mcp_tools import (
    ListMcpResourcesTool,
    ListMcpResourceNotificationsTool,
    ListMcpResourceTemplatesTool,
    ReadMcpResourceTool,
    SubscribeMcpResourceTool,
    UnsubscribeMcpResourceTool,
)


class _ResourceClient(MCPClient):
    def __init__(self) -> None:
        super().__init__(server_name="docs")
        self._connected = True
        self._server_capabilities = MCPServerCapabilities(
            resources=True,
            resources_subscribe=True,
            resources_list_changed=True,
        )
        self.calls: list[tuple[str, dict | None]] = []

    async def _request(self, method, params=None):
        self.calls.append((method, params))
        if method == "resources/templates/list":
            return {
                "resourceTemplates": [
                    {
                        "uriTemplate": "docs://{package}/{version}",
                        "name": "Package docs",
                        "description": "Versioned package docs",
                        "mimeType": "text/markdown",
                    }
                ]
            }
        if method in {"resources/subscribe", "resources/unsubscribe"}:
            return {}
        return None


class _ResourceManager:
    registry_version = 0

    def __init__(self) -> None:
        self.client = _ResourceClient()

    def iter_connected_clients(self):
        return [("docs", self.client)]

    def get_client(self, name):
        return self.client if name == "docs" else None

    def get_all_tools(self):
        return {}


def test_mcp_client_lists_resource_templates_and_tracks_subscriptions() -> None:
    async def run() -> None:
        client = _ResourceClient()

        templates = await client.list_resource_templates()
        subscribed = await client.subscribe_resource("docs://mini/latest")
        unsubscribed = await client.unsubscribe_resource("docs://mini/latest")

        assert templates[0].uri_template == "docs://{package}/{version}"
        assert templates[0].mime_type == "text/markdown"
        assert subscribed is True
        assert unsubscribed is True
        assert client.list_resource_subscriptions() == []
        assert ("resources/subscribe", {"uri": "docs://mini/latest"}) in client.calls

    asyncio.run(run())


def test_mcp_client_exposes_one_page_and_preserves_resource_blob() -> None:
    class _PagedClient(_ResourceClient):
        async def _request(self, method, params=None):
            self.calls.append((method, params))
            if method == "resources/list":
                if params is None:
                    return {"resources": [{"uri": "docs://one", "name": "One"}], "nextCursor": "page-2"}
                return {"resources": [{"uri": "docs://two", "name": "Two"}]}
            if method == "resources/read":
                return {"contents": [{"uri": params["uri"], "blob": "AQID", "mimeType": "application/octet-stream"}]}
            return await super()._request(method, params)

    async def run() -> None:
        client = _PagedClient()
        first, cursor = await client.list_resources_page()
        second, end = await client.list_resources_page(cursor)
        contents = await client.read_resource("docs://two")

        assert [item.uri for item in first] == ["docs://one"]
        assert cursor == "page-2"
        assert [item.uri for item in second] == ["docs://two"]
        assert end is None
        assert contents[0]["blob"] == "AQID"
        assert ("resources/list", {"cursor": "page-2"}) in client.calls

    asyncio.run(run())


def test_mcp_client_template_page_and_default_tool_timeout() -> None:
    class _PagedClient(_ResourceClient):
        async def _request(self, method, params=None):
            self.calls.append((method, params))
            if method == "resources/templates/list":
                if params is None:
                    return {"resourceTemplates": [{"uriTemplate": "docs://{name}", "name": "Docs"}], "nextCursor": "more"}
                return {"resourceTemplates": [{"uriTemplate": "db://{name}", "name": "Database"}]}
            return await super()._request(method, params)

    async def run() -> None:
        client = _PagedClient()
        first, cursor = await client.list_resource_templates_page()
        second, end = await client.list_resource_templates_page(cursor)
        assert [item.uri_template for item in first] == ["docs://{name}"]
        assert cursor == "more"
        assert [item.uri_template for item in second] == ["db://{name}"]
        assert end is None
        assert client._tool_timeout == MCP_DEFAULT_TOOL_TIMEOUT_SECONDS == 300.0
        assert MCPClient(server_name="override", tool_timeout=45)._tool_timeout == 45

    asyncio.run(run())


def test_mcp_resource_notification_buffer_is_consumed_once() -> None:
    client = _ResourceClient()

    client._record_resource_notification(
        "notifications/resources/updated",
        {"uri": "docs://mini/latest"},
    )

    first = client.consume_resource_notifications()
    second = client.consume_resource_notifications()

    assert first == [
        {
            "method": "notifications/resources/updated",
            "uri": "docs://mini/latest",
            "params": {"uri": "docs://mini/latest"},
        }
    ]
    assert second == []


def test_mcp_client_disconnect_callback_fires_immediately() -> None:
    async def run() -> None:
        disconnected: list[str] = []

        async def on_disconnect(name: str) -> None:
            disconnected.append(name)

        client = MCPClient(server_name="docs", on_disconnect=on_disconnect)
        client._loop = asyncio.get_running_loop()
        client._connected = True

        client._mark_disconnected()
        await asyncio.sleep(0)

        assert disconnected == ["docs"]

    asyncio.run(run())


def test_mcp_client_responds_to_roots_list_request(tmp_path) -> None:
    async def run() -> None:
        # Roots are owned by the client instance: with no explicit
        # ``workspace_root`` the client deliberately fails closed rather than
        # consulting process-global workspace state (which could leak another
        # conversation's tree into this MCP session). Only an explicitly
        # scoped client advertises a root.
        unscoped = MCPClient(server_name="roots")
        unscoped_result = await unscoped._sdk_list_roots(None)
        assert unscoped_result.model_dump(by_alias=True, mode="json")["roots"] == []

        client = MCPClient(server_name="roots", workspace_root=tmp_path)
        result = await client._sdk_list_roots(None)
        roots = result.model_dump(by_alias=True, mode="json")["roots"]
        assert roots
        assert all(root["uri"].startswith("file:///") for root in roots)
        assert [root["uri"] for root in roots] == [tmp_path.resolve().as_uri()]

    asyncio.run(run())


def test_mcp_client_reports_unsupported_elicitation_request() -> None:
    async def run() -> None:
        client = MCPClient(server_name="roots")
        result = await client._sdk_elicitation_callback(None, {})

        assert result.code == -32600
        assert result.message == "elicitation not supported"

    asyncio.run(run())


def test_mcp_resource_template_and_subscription_tools() -> None:
    async def run() -> None:
        manager = _ResourceManager()

        listed = await ListMcpResourceTemplatesTool(manager).execute({})
        subscribed = await SubscribeMcpResourceTool(manager).execute({
            "server": "docs",
            "uri": "docs://mini/latest",
        })
        notifications = await ListMcpResourceNotificationsTool(manager).execute({})
        unsubscribed = await UnsubscribeMcpResourceTool(manager).execute({
            "server": "docs",
            "uri": "docs://mini/latest",
        })

        assert json.loads(listed.native_tool_output)["resourceTemplates"][0]["uriTemplate"] == "docs://{package}/{version}"
        assert "Subscribed to MCP resource updates" in subscribed.content
        assert "Subscribed: docs://mini/latest" in notifications.content
        assert "Unsubscribed from MCP resource updates" in unsubscribed.content

    asyncio.run(run())


def test_default_registry_registers_mcp_resource_depth_bridges(tmp_path) -> None:
    registry = _build_tool_registry(
        ArtifactStore(storage_dir=tmp_path),
        mcp_manager=_ResourceManager(),
    )
    tool_names = set(registry.list_tools())
    summary = registry.build_capability_summary()

    assert {
        "list_mcp_resource_templates",
        "subscribe_mcp_resource",
        "unsubscribe_mcp_resource",
        "list_mcp_resource_notifications",
    } <= tool_names
    assert summary["mcp_resource_template_bridge"] is True
    assert summary["mcp_resource_subscription_bridge"] is True


def test_mcp_authentication_error_uses_structured_phase() -> None:
    phase = classify_mcp_phase(
        ServerStatus.ERROR,
        "gateway rejected request",
        MCPAuthenticationError("authorization required"),
    )

    assert phase == ("auth_required", False, True)


def test_mcp_resource_operations_follow_tool_timeout_against_real_stdio_peer(tmp_path) -> None:
    peer_script = tmp_path / "slow_resource_peer.py"
    peer_script.write_text(
        '''import json, queue, sys, threading
delay = float(sys.argv[1])
requests = queue.Queue()
eof = threading.Event()

def read_stdin():
    try:
        for line in sys.stdin:
            requests.put(line)
    finally:
        eof.set()
        requests.put(None)

threading.Thread(target=read_stdin, daemon=True).start()
while True:
    line = requests.get()
    if line is None:
        break
    req = json.loads(line)
    if "id" not in req:
        continue
    method = req["method"]
    if method == "initialize":
        result = {"protocolVersion": req["params"]["protocolVersion"], "capabilities": {"tools": {}, "resources": {}}, "serverInfo": {"name": "slow", "version": "1"}}
    elif method == "tools/list":
        result = {"tools": []}
    else:
        if eof.wait(delay):
            break
        if method == "resources/list":
            result = {"resources": [{"uri": "mem://one", "name": "One"}]}
        elif method == "resources/templates/list":
            result = {"resourceTemplates": [{"uriTemplate": "mem://{id}", "name": "Tpl"}]}
        elif method == "resources/read":
            result = {"contents": [{"uri": "mem://one", "mimeType": "text/plain", "text": "ok-resource"}]}
        else:
            result = {}
    if not eof.is_set():
        print(json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": result}), flush=True)
''',
        encoding="utf-8",
    )

    async def run() -> None:
        for request_timeout, tool_timeout, expect_error in ((0.5, 0.04, True), (0.04, 0.5, False)):
            for op in ("resources/list", "resources/templates/list", "resources/read"):
                client = MCPClient(
                    "slow",
                    command=sys.executable,
                    args=["-u", str(peer_script), "0.12"],
                    workspace_root=tmp_path,
                    request_timeout=request_timeout,
                    tool_timeout=tool_timeout,
                )
                await client.connect()
                try:
                    mgr = type("Mgr", (), {
                        "get_client": lambda _s, n, c=client: c if n == "slow" else None,
                        "iter_connected_clients": lambda _s, c=client: [("slow", c)],
                    })()
                    started = time.monotonic()
                    if op == "resources/list":
                        res = await ListMcpResourcesTool(mgr).execute({"server": "slow"})
                    elif op == "resources/templates/list":
                        res = await ListMcpResourceTemplatesTool(mgr).execute({"server": "slow"})
                    else:
                        res = await ReadMcpResourceTool(mgr).execute({"server": "slow", "uri": "mem://one"})
                    elapsed = time.monotonic() - started
                    assert res.is_error is expect_error, (op, request_timeout, tool_timeout, res.content)
                    if expect_error:
                        assert elapsed < 0.11, (op, elapsed)
                        assert "timed out" in res.content.lower(), res.content
                    else:
                        assert "mem://" in (res.native_tool_output or res.content)
                finally:
                    await client.close()

    asyncio.run(run())


def test_mcp_resource_aggregation_is_concurrent_resilient_paged_and_cancellable() -> None:
    class _SlowPagedClient(_ResourceClient):
        def __init__(self, name: str, *, delay: float = 0.15, fail: bool = False) -> None:
            super().__init__()
            self.server_name = name
            self.delay = delay
            self.fail = fail
            self.active = False

        async def _request(self, method, params=None):
            if self.fail:
                raise McpError(ErrorData(code=-32000, message=f"{self.server_name} failed"))
            await asyncio.sleep(self.delay)
            cursor = (params or {}).get("cursor")
            if method == "resources/list":
                return (
                    {"resources": [{"uri": f"{self.server_name}://p1", "name": "P1"}], "nextCursor": "p2"}
                    if cursor is None
                    else {"resources": [{"uri": f"{self.server_name}://p2", "name": "P2"}]}
                )
            if method == "resources/templates/list":
                return (
                    {"resourceTemplates": [{"uriTemplate": f"{self.server_name}://t1/{{id}}", "name": "T1"}], "nextCursor": "p2"}
                    if cursor is None
                    else {"resourceTemplates": [{"uriTemplate": f"{self.server_name}://t2/{{id}}", "name": "T2"}]}
                )
            return {}

    async def run() -> None:
        clients = {
            "a": _SlowPagedClient("a", delay=0.15),
            "b": _SlowPagedClient("b", delay=0.15, fail=True),
            "c": _SlowPagedClient("c", delay=0.15),
        }
        mgr = type("Mgr", (), {
            "get_client": lambda _s, name: clients.get(name),
            "iter_connected_clients": lambda _s: list(clients.items()),
            "get_all_tools": lambda _s: {},
        })()

        started = time.monotonic()
        resources = await ListMcpResourcesTool(mgr).execute({})
        elapsed = time.monotonic() - started
        assert not resources.is_error
        items = json.loads(resources.native_tool_output)["resources"]
        assert [(item["server"], item["uri"]) for item in items] == [
            ("a", "a://p1"), ("a", "a://p2"), ("c", "c://p1"), ("c", "c://p2"),
        ]
        # Two pages sequentially per server (2 * 0.15 = 0.30s) run concurrently across servers (< 0.48s vs serial ~0.60s).
        assert elapsed < 0.48, elapsed

        templates = await ListMcpResourceTemplatesTool(mgr).execute({})
        tpl_items = json.loads(templates.native_tool_output)["resourceTemplates"]
        assert [(item["server"], item["uriTemplate"]) for item in tpl_items] == [
            ("a", "a://t1/{id}"), ("a", "a://t2/{id}"), ("c", "c://t1/{id}"), ("c", "c://t2/{id}"),
        ]

        # Cancellation propagates cleanly without being swallowed.
        slow_clients = {"a": _SlowPagedClient("a", delay=5.0), "b": _SlowPagedClient("b", delay=5.0)}
        slow_mgr = type("Mgr", (), {
            "get_client": lambda _s, name: slow_clients.get(name),
            "iter_connected_clients": lambda _s: list(slow_clients.items()),
        })()
        task = asyncio.create_task(ListMcpResourcesTool(slow_mgr).execute({}))
        await asyncio.sleep(0.02)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
