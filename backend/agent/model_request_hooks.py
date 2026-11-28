"""Own observation hooks for each provider sampling attempt."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from backend.agent.loop_hook_projection import hook_feedback_events
from backend.hooks.models import HookEvent

logger = logging.getLogger(__name__)


class ModelRequestHooks:
    def __init__(self, manager: Any, *, cancel_event: asyncio.Event | None, emit_event: Any | None = None) -> None:
        self.manager = manager if manager and (
            manager.has_hooks(HookEvent.PRE_MODEL_REQUEST) or manager.has_hooks(HookEvent.POST_MODEL_REQUEST)
        ) else None
        self.cancel_event = cancel_event
        self.emit_event = emit_event
        self.pending = False
        self.defer_tool_dispatch = bool(self.manager and self.manager.has_synchronous_post_model_request())

    @classmethod
    def for_turn(cls, context_builder: Any, tool_context: Any) -> "ModelRequestHooks":
        manager = getattr(context_builder, "hook_manager", None)
        if manager is not None and tool_context.metadata.get("internal_session_source") == "memory_consolidation":
            manager = manager.for_memory_consolidation()
        return cls(manager, cancel_event=tool_context.cancel_event,
                   emit_event=getattr(tool_context, "emit_event", None))

    async def begin(self) -> list[Any]:
        if self.manager is None:
            return []
        self.pending = True
        result = await self.manager.run_pre_model_request()
        return hook_feedback_events((result,), default_event_name="PreModelRequest")

    async def _emit_feedback(self, result: Any) -> None:
        if not callable(self.emit_event):
            return
        for event in hook_feedback_events((result,), default_event_name="PostModelRequest"):
            try:
                await self.emit_event(event.type, dict(event.data))
            except Exception as exc:
                logger.debug("Late PostModelRequest feedback emit failed: %s", exc)

    def _schedule(
        self, status: str, error: str | None, usage: Any | None, *, detached: bool = False,
    ) -> tuple[asyncio.Task[Any], dict[str, bool]] | None:
        if not self.pending:
            return None
        self.pending = False
        token_usage = None if usage is None else {
            "input_tokens": usage.input_tokens,
            "cached_input_tokens": usage.cache_read_input_tokens,
            "cache_write_input_tokens": usage.cache_creation_input_tokens,
            "output_tokens": usage.output_tokens,
            "reasoning_output_tokens": usage.reasoning_output_tokens,
            "total_tokens": usage.total_tokens,
        }
        handoff = {"detached": detached, "claimed": False}
        on_complete = None
        if self.defer_tool_dispatch and callable(self.emit_event):
            async def _on_complete(result: Any) -> None:
                if handoff["detached"] and not handoff["claimed"]:
                    handoff["claimed"] = True
                    await self._emit_feedback(result)
            on_complete = _on_complete
        task = self.manager.schedule_post_model_request(
            status=status, error=error, token_usage=token_usage, on_complete=on_complete,
        )
        if task is None:
            return None
        return task, handoff

    def _detach_after_cancel(self, task: asyncio.Task[Any], handoff: dict[str, bool]) -> None:
        handoff["detached"] = True
        if task.done() and not task.cancelled() and not handoff["claimed"] and callable(self.emit_event):
            handoff["claimed"] = True
            try:
                result = task.result()
            except Exception:
                return
            delivery = asyncio.create_task(self._emit_feedback(result), name="hook:post_model_request_feedback")
            self.manager._track_async_task(delivery, HookEvent.POST_MODEL_REQUEST)

    async def finish(self, status: str, *, error: str | None = None, usage: Any | None = None,
                     wait: bool = True) -> list[Any]:
        scheduled = self._schedule(status, error, usage, detached=not self.defer_tool_dispatch or not wait)
        if scheduled is None or not self.defer_tool_dispatch or not wait:
            return []
        task, handoff = scheduled
        cancel_waiter = asyncio.create_task(self.cancel_event.wait()) if self.cancel_event is not None else None
        try:
            await asyncio.wait({task, cancel_waiter} if cancel_waiter is not None else {task},
                               return_when=asyncio.FIRST_COMPLETED)
            if self.cancel_event is not None and self.cancel_event.is_set():
                self._detach_after_cancel(task, handoff)
                raise asyncio.CancelledError
            if task.done() and not task.cancelled() and not handoff["claimed"]:
                handoff["claimed"] = True
                try:
                    result = task.result()
                except Exception:
                    return []
                return hook_feedback_events((result,), default_event_name="PostModelRequest")
            return []
        except asyncio.CancelledError:
            self._detach_after_cancel(task, handoff)
            raise
        finally:
            if cancel_waiter is not None:
                cancel_waiter.cancel()
                await asyncio.gather(cancel_waiter, return_exceptions=True)

    async def settle(self, status: str, *, error: str | None = None, usage: Any | None = None,
                     reported: bool = True, tool_stream: Any | None = None, wait: bool = True) -> list[Any]:
        """Finish the observer for this attempt and release any tool dispatch it deferred."""
        events = await self.finish(status, error=error, usage=usage if reported else None, wait=wait)
        if tool_stream is not None:
            tool_stream.release_deferred()
        return events

    async def settle_exception(self, exc: BaseException, *, completed: bool, usage: Any | None = None,
                               reported: bool = True) -> list[Any]:
        cancelled = isinstance(exc, asyncio.CancelledError)
        return await self.finish("completed" if completed else "cancelled" if cancelled else "failed",
                                 error=None if completed or cancelled else str(exc),
                                 usage=usage if reported else None, wait=not cancelled)

    def abandon(self, *, completed: bool, usage: Any | None, reported: bool = True) -> None:
        # A consumer can close the generator without resuming its exception
        # handler. The session still owns the request observer.
        self._schedule("completed" if completed else "cancelled", None, usage if reported else None, detached=True)
