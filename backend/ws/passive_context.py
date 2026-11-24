"""Commit client visualization items before the associated user admission."""
from __future__ import annotations

import asyncio
from typing import Any, Callable

from backend.async_cleanup import to_thread_cancel_safe
from backend.conversations.context_delta import apply_context_snapshot_delta


def reset_passive_context_key(thread_runtime) -> None:
    thread_runtime.last_injected_passive_context_key = None
    thread_runtime.passive_context_compaction_count = None


async def inject_visualization_passive_context(*, repository, thread_runtime, context_builder,
        state, context: dict[str, Any] | None, journal, projection_lock: asyncio.Lock,
        assert_current: Callable[[], None], run_id: str, rewind: bool = False,
        response_items: list[dict[str, Any]] | tuple = ()) -> bool:
    """The existing thread claim and projection CAS own this history mutation.

    Regeneration already commits its rewind and input atomically. Its private
    candidate retains these items until that same admission commits.
    """
    assert_current()
    if not response_items and (context is None or not context["items"]):
        return False
    if thread_runtime is None:
        raise RuntimeError("Visualization context has no receiving thread runtime")
    if not rewind and thread_runtime.passive_context_compaction_count != context_builder._compaction_count:
        reset_passive_context_key(thread_runtime)
    eligible = context is not None and (rewind or context["key"] != thread_runtime.last_injected_passive_context_key)
    items = [*response_items, *(context["items"] if eligible else [])]
    if not items:
        return False
    before = context_builder.export_snapshot()
    history_revision = context_builder._history_store.revision
    committed = False
    try:
        await context_builder.inject_passive_context({"items": items}, state)
        if rewind:
            return True
        with repository.conversation_lifecycle(thread_runtime.conversation_id):
            async with projection_lock:
                assert_current()
                latest = await to_thread_cancel_safe(repository.get_projection_context, thread_runtime.conversation_id)
                if latest is None:
                    raise RuntimeError("The visualization display thread disappeared during context injection")
                delta, revision = context_builder.export_snapshot_delta(before, since_revision=history_revision)
                pending = await to_thread_cancel_safe(journal.append_lifecycle,
                    "conversation_projection_pending", {"conversation_id": thread_runtime.conversation_id,
                        "assistant_message": None, "context_delta": delta, "summary": None,
                        "expected_revision": latest[0], "run_id": run_id})
                assert_current()
                saved = await to_thread_cancel_safe(repository.commit_turn_projection,
                    thread_runtime.conversation_id, assistant_message=None, context_delta=delta,
                    expected_revision=latest[0], return_record=False, publish_attention=False)
                if saved is None:
                    raise RuntimeError("The visualization display thread disappeared during context injection")
                committed = True
                context_builder.retain_recovery_snapshot(apply_context_snapshot_delta(latest[1], delta), revision)
                await to_thread_cancel_safe(journal.append_lifecycle,
                    "conversation_projection_committed", {"conversation_id": thread_runtime.conversation_id,
                        "pending_event_id": pending.event_id, "conversation_revision": saved.revision,
                        "message_id": "", "run_id": run_id})
                assert_current()
                if eligible:
                    thread_runtime.last_injected_passive_context_key = context["key"]
                    thread_runtime.passive_context_compaction_count = context_builder._compaction_count
        return True
    except BaseException:
        if not committed:
            context_builder.load_snapshot(before)
        raise
