"""Codex desktop pin/read state and thread project-membership commands."""
from __future__ import annotations

import asyncio
from typing import Any

from backend.async_cleanup import to_thread_cancel_safe
from backend.atomic_io import canonical_file_path_key
from backend.workspace.recent_projects import RecentProjectStore
from backend.ws.command_results import emit_command_error
from backend.ws.handlers.conversation import _broadcast_conversation_lists
from backend.ws.conversation_activity import live_sessions
from backend.ws.lifecycle_scope import handoff_command_lifecycle_prefix
from backend.conversations.read_state import ReadStateConflict


async def _publish(
    session,
    command: str,
    record,
    *,
    extra_data: dict[str, Any] | None = None,
) -> bool:
    if record is None:
        await emit_command_error(session, command, "Conversation not found")
        return True
    errors = await _broadcast_conversation_lists(session)
    payload_data = {
        "conversation_id": record.id,
        "revision": record.revision,
        "pinned": record.pinned,
        "pinned_at": record.pinned_at,
        "has_unread_turn": record.has_unread_turn,
        "project_id": record.project_id,
        "projection_errors": errors,
        **(extra_data or {}),
    }
    await session.emit_command_result(
        command,
        "Sidebar metadata updated.",
        level="warning" if errors else "success",
        data=payload_data,
    )
    return True


async def handle_pin(session, data: dict[str, Any]) -> bool:
    if not isinstance(data["pinned"], bool):
        raise ValueError("pinned must be a boolean")
    before_conversation_id = data.get("before_conversation_id")
    if before_conversation_id is not None and not isinstance(before_conversation_id, str):
        raise ValueError("before_conversation_id must be a string")
    restore_section_id = data.get("restore_section_id")
    if restore_section_id is not None and not isinstance(restore_section_id, str):
        raise ValueError("restore_section_id must be a string")
    before_section_item_key = data.get("before_section_item_key")
    if before_section_item_key is not None and not isinstance(before_section_item_key, str):
        raise ValueError("before_section_item_key must be a string")
    previous_section_item_keys = data.get("previous_section_item_keys")
    if previous_section_item_keys is not None and (
        not isinstance(previous_section_item_keys, list)
        or not all(isinstance(item, str) for item in previous_section_item_keys)
    ):
        raise ValueError("previous_section_item_keys must be a list of strings")

    conversation_id = data["conversation_id"]
    thread_sections = getattr(session.conversation_repo, "thread_sections", None)
    previous_placement = None
    if data["pinned"] and thread_sections is not None and hasattr(thread_sections, "find_thread_placement"):
        previous_placement = await to_thread_cancel_safe(thread_sections.find_thread_placement, conversation_id)

    if before_conversation_id is not None:
        record = await to_thread_cancel_safe(
            session.conversation_repo.set_conversation_pinned,
            conversation_id,
            data["pinned"],
            before_conversation_id=before_conversation_id,
        )
    else:
        record = await to_thread_cancel_safe(
            session.conversation_repo.set_conversation_pinned,
            conversation_id,
            data["pinned"],
        )

    if (
        record is not None
        and not data["pinned"]
        and restore_section_id
        and thread_sections is not None
        and hasattr(thread_sections, "restore_thread_placement")
    ):
        await to_thread_cancel_safe(
            thread_sections.restore_thread_placement,
            conversation_id,
            restore_section_id,
            before_item_key=before_section_item_key,
            previous_item_keys=previous_section_item_keys,
        )

    extra_data = (
        {
            "previous_section_id": previous_placement["section_id"],
            "previous_section_item_keys": previous_placement["item_keys"],
        }
        if previous_placement is not None
        else None
    )
    return await _publish(session, "conversation.pin.set", record, extra_data=extra_data)


async def handle_read_state(session, data: dict[str, Any]) -> bool:
    return await _handle_read_state(session, data, command="conversation.read_state.set")


async def handle_thread_read_state(session, data: dict[str, Any]) -> bool:
    operation = data["operation"]["type"]
    if operation not in {"read", "unread"}:
        raise ValueError("operation.type must be read or unread")
    thread = await to_thread_cancel_safe(session.conversation_repo.get_conversation_summary, data["threadId"])
    if thread is None or thread.conversation_type != "main" or thread.thread_source != "user":
        await emit_command_error(session, "thread/readState/update", "Thread read state unavailable")
        return True
    return await _handle_read_state(session, {"conversation_id": data["threadId"],
        "has_unread_turn": operation == "unread", "expected_revision": data["expectedRevision"]},
        command="thread/readState/update")


async def _handle_read_state(session, data: dict[str, Any], *, command: str) -> bool:
    if not isinstance(data["has_unread_turn"], bool):
        raise ValueError("has_unread_turn must be a boolean")
    expected = data["expected_revision"]
    if not isinstance(expected, str) or not expected:
        raise ValueError("expected_revision must be a non-empty read-state revision")
    try:
        record = await to_thread_cancel_safe(session.conversation_repo.set_conversation_read_state,
            data["conversation_id"], data["has_unread_turn"], expected_revision=expected)
    except ReadStateConflict as error:
        await session.emit_command_result(command, str(error), level="error", data={
            "conversation_id": data["conversation_id"], "reason": "readStateConflict", "readState": error.read_state,
            "revision": error.metadata_revision})
        return True
    if record is None:
        await emit_command_error(session, command, "Conversation not found")
        return True
    # The mutation is durable. A read receipt changes no navigation, ordering,
    # or transcript; do not hold the next send behind full list hydration.
    await handoff_command_lifecycle_prefix()
    payload = {
        "type": "thread/readState/changed", "conversation_id": record.id,
        "threadId": record.id, "readState": record.read_state, "revision": record.revision,
    }
    readers = [owner for owner in live_sessions(session) if owner.is_connected]
    results = await asyncio.gather(*(owner.send_payload(payload, log_context="thread/readState/changed",
        wait_for_delivery=False) for owner in readers), return_exceptions=True)
    errors = [owner.session_id for owner, result in zip(readers, results) if isinstance(result, BaseException) or not result]
    await session.emit_command_result(command, "Read state updated.",
        level="warning" if errors else "success", data={"conversation_id": record.id,
            "readState": record.read_state, "revision": record.revision,
            "has_unread_turn": record.has_unread_turn, "projection_errors": errors})
    return True


async def handle_pin_reorder(session, data: dict[str, Any]) -> bool:
    command = "conversation.pin.reorder"
    try:
        identifiers = await to_thread_cancel_safe(session.conversation_repo.reorder_pinned_conversations,
            data["moved_conversation_id"], data["before_conversation_id"], data["visible_conversation_ids"])
    except ValueError as error:
        await emit_command_error(session, command, error)
        return True
    errors = await _broadcast_conversation_lists(session)
    await session.emit_command_result(command, "Pinned order updated.", level="warning" if errors else "success",
        data={"pinned_conversation_ids": identifiers, "pinned_sort_mode": "manual", "projection_errors": errors})
    return True


async def handle_project(session, data: dict[str, Any]) -> bool:
    project_id = data["project_id"]
    if not isinstance(project_id, str):
        raise ValueError("project_id must be a string")
    if project_id:
        # Source checks that the requested project exists. Membership does not
        # register an execution root or grant file access to its directory.
        projects = await to_thread_cancel_safe(RecentProjectStore().list)
        project = next((item for item in projects if canonical_file_path_key(item.path) == canonical_file_path_key(project_id)), None)
        if project is None:
            await emit_command_error(session, "conversation.project.set", f"Project not found: {project_id}", data={"conversation_id": data["conversation_id"]})
            return True
        project_id = project.path
    record = await to_thread_cancel_safe(session.conversation_repo.set_conversation_project, data["conversation_id"], project_id)
    return await _publish(session, "conversation.project.set", record)


async def _publish_order(session, command: str) -> bool:
    errors = await _broadcast_conversation_lists(session)
    await session.emit_command_result(command, "", level="warning" if errors else "success",
        data={"projection_errors": errors})
    return True


async def handle_sort_mode(session, data: dict[str, Any]) -> bool:
    command = "sidebar.sort.set"
    try:
        await to_thread_cancel_safe(session.conversation_repo.set_sidebar_sort_mode,
            data["mode"], data["project_thread_seeds"])
    except ValueError as error:
        await emit_command_error(session, command, error)
        return True
    return await _publish_order(session, command)


async def handle_project_reorder(session, data: dict[str, Any]) -> bool:
    command = "sidebar.project.reorder"
    opened = await to_thread_cancel_safe(RecentProjectStore().list)
    try:
        await to_thread_cancel_safe(session.conversation_repo.reorder_sidebar_projects,
            data["moved_project_id"], data["before_project_id"], data["visible_project_ids"], [item.path for item in opened])
    except ValueError as error:
        await emit_command_error(session, command, error)
        return True
    return await _publish_order(session, command)


async def _handle_thread_reorder(session, data: dict[str, Any], *, command: str, project_id: str | None) -> bool:
    try:
        await to_thread_cancel_safe(session.conversation_repo.reorder_sidebar_threads,
            project_id, data["moved_conversation_id"], data["before_conversation_id"], data["visible_conversation_ids"])
    except ValueError as error:
        await emit_command_error(session, command, error)
        return True
    return await _publish_order(session, command)


async def handle_project_thread_reorder(session, data: dict[str, Any]) -> bool:
    return await _handle_thread_reorder(session, data, command="sidebar.project.thread.reorder", project_id=data["project_id"])


async def handle_recent_reorder(session, data: dict[str, Any]) -> bool:
    return await _handle_thread_reorder(session, data, command="sidebar.recent.reorder", project_id=None)


HANDLERS = {
    "conversation.pin.set": handle_pin,
    "conversation.pin.reorder": handle_pin_reorder,
    "conversation.read_state.set": handle_read_state,
    "thread/readState/update": handle_thread_read_state,
    "conversation.project.set": handle_project,
    "sidebar.sort.set": handle_sort_mode,
    "sidebar.project.reorder": handle_project_reorder,
    "sidebar.project.thread.reorder": handle_project_thread_reorder,
    "sidebar.recent.reorder": handle_recent_reorder,
}
