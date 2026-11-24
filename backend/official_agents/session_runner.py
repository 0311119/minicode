"""Run official agents under the existing conversation scheduler and approvals."""
from __future__ import annotations

import asyncio
from copy import deepcopy
from datetime import UTC, datetime
import json
from pathlib import Path
import time
import uuid

from backend.agent.execution_journal import execution_journal_owner, turn_input_consumption_id, turn_user_prompt_id
from backend.agent.message import AgentEvent
from backend.agent.runtime import default_runtime
from backend.agent.turn_state import AgentTurnState
from backend.async_cleanup import to_thread_cancel_safe
from backend.llm.errors import sanitize_llm_error_message
from backend.services.official_agents_service import get_official_agents_service
from .runtime import run_official_turn
from .session_store import OfficialSessionStore


async def run_official_conversation(host, *, conversation_id, binding, prompt, metadata, run_context, cancel_event, attachments=None):
    from backend.ws.agent_runner import _project_agent_message_event

    repo = host.conversation_repo
    service = get_official_agents_service()
    store = OfficialSessionStore(repo)
    conversation = await to_thread_cancel_safe(repo.get_conversation, conversation_id)
    if conversation is None:
        raise ValueError("Conversation no longer exists")
    prepared = run_context.start_request.turn_settings if run_context.start_request else None
    if prepared:
        conversation = prepared.preview(conversation)
    cwd = conversation.execution_cwd or conversation.worktree_path or conversation.workspace_root
    if not cwd or cwd.startswith("file:") or not Path(cwd).is_dir():
        raise ValueError("Official coding agents require an available local workspace")
    config = service.get_connection_config(binding["connection_id"])
    if not config.get("enabled", True):
        raise ValueError("Official agent connection is disabled")
    spec = service.connection_launch_spec(binding["connection_id"], cwd)
    spec["permission_mode"] = conversation.permission_mode
    if binding.get("reasoning_effort") is not None:
        from .reasoning import validate_reasoning_effort
        connection = service.get_connection(binding["connection_id"])["connection"]
        spec["reasoning_effort"] = validate_reasoning_effort(connection.get("models", []),
            binding.get("model", ""), binding["reasoning_effort"])
    # Generic ACP agents without loadSession can receive an explicit context
    # handoff when reconnected. No hidden LLM adapter is involved.
    rewind = metadata.get("_retry_projection")
    previous_messages = rewind["transcript"] if rewind is not None else conversation.transcript
    spec["history"] = [{"role": m.get("role"), "content": m.get("content", ""),
                        **({"tool_calls": m["tool_calls"]} if m.get("tool_calls") else {})}
                       for m in previous_messages if m.get("role") in {"user", "assistant"}]
    native_session_id = binding.get("native_session_id", "")
    if rewind is not None or not previous_messages:
        native_session_id = ""
    native_prompt = prompt
    if not native_session_id and spec["history"]:
        history = json.dumps(spec["history"], ensure_ascii=False)
        if len(history) > 400000:
            raise ValueError("Conversation is too large to restart this official agent; start a new conversation")
        native_prompt = "Continue this conversation in the current workspace. Quoted prior conversation:\n" + history + "\n\nCurrent user message:\n" + prompt
    if attachments:
        # Native media formats differ across agents. Refuse rather than discard
        # attachments while reporting a successful text-only turn.
        raise ValueError("Official agent attachments are not yet available; reference files in the workspace instead.")
    state = AgentTurnState(now_ms=lambda: int(time.time() * 1000))
    runtime = default_runtime()
    record = runtime.start_run(conversation_id=conversation_id, session_id=host.session_id,
        task_id=str(metadata.get("_run_task_id") or ""), run_id=str(metadata.get("run_id") or "") or None)
    run_context.agent_runtime = runtime
    metadata["run_id"] = record.run_id
    metadata["conversation_id"] = conversation_id
    store_id = await to_thread_cancel_safe(repo.store_instance_id)
    journal = runtime.execution_journal(execution_journal_owner("conversation", store_id, conversation_id))
    run_context.execution_journal = journal
    assistant_id = metadata.get("assistant_message_id") or f"assistant_{uuid.uuid4().hex}"
    user_id = metadata.get("user_message_id") or f"user_{uuid.uuid4().hex}"
    timestamp = datetime.now(UTC).isoformat()
    started = time.monotonic()
    last_persist = 0.0
    sequence = 0
    status, reason, admitted = "failed", "official_agent_start_failed", False
    driver_task = watcher = None
    unregister = lambda: None
    error = ""
    terminal_delivery = False
    open_messages = {}
    completion = None
    final_conversation = None
    admitted_snapshot = None

    def assistant_message(terminal="partial"):
        snapshot = state.finalize(terminal_status=terminal)
        return {"id": assistant_id, "turn_id": record.run_id, "role": "assistant", "timestamp": timestamp,
                "content": snapshot.content, "blocks": snapshot.blocks, "tool_calls": snapshot.tool_calls,
                "usage": snapshot.usage, "terminal_status": terminal, "termination_reason": reason if terminal != "partial" else "run_in_progress",
                "duration_ms": int((time.monotonic() - started) * 1000),
                **({"failure_message": snapshot.run_failed_message, "failure_recoverable": True} if snapshot.run_failed_message else {})}

    async def persist(terminal="partial"):
        nonlocal last_persist
        async with host._conversation_projection_lock(conversation_id):
            await to_thread_cancel_safe(repo.upsert_transcript_message, conversation_id, assistant_message(terminal))
        last_persist = time.monotonic()

    async def emit(event):
        nonlocal sequence
        sequence += 1
        event.data.update(conversation_id=conversation_id, message_id=assistant_id,
                          turn_id=record.run_id, task_id=metadata.get("_run_task_id", ""))
        if event.type == "agent_message.delta":
            key = event.data.get("item_id", "agent-message")
            open_messages[key] = open_messages.get(key, "") + event.data.get("delta", "")
        elif event.type == "item.completed":
            open_messages.pop(event.data.get("item", {}).get("id"), None)
        _project_agent_message_event(state, event.type, event.data)
        if event.type == "tool_call":
            state.record_tool_call(event.data)
        elif event.type == "tool_result":
            state.record_tool_result(event.data)
        elif event.type == "tool_output_delta":
            state.record_tool_output_delta(event.data)
        elif event.type in {"thinking", "thinking_delta"}:
            state.append_thinking(event.data.get("content", ""), {"source": "model"})
        elif event.type == "agent.item":
            state.record_process_item(event.data)
        elif event.type == "agent.progress":
            state.record_progress(event.data)
        elif event.type == "done":
            state.record_done(event.data)
        elif event.type == "error":
            state.record_error(event.data)
        should_persist_immediately = event.type in {
            "item.completed", "tool_call", "tool_result", "error", "approval_request", "request_user_input",
        } or (event.type == "agent.progress" and event.data.get("provider_state") == "reconnecting")
        if admitted and not terminal_delivery and should_persist_immediately:
            await persist()
        elif admitted and not terminal_delivery and time.monotonic() - last_persist > 0.75:
            await persist()
        await host.send_event(event)

    async def approve(tool_name, args):
        request_id = "official_" + uuid.uuid4().hex
        if tool_name == "request_user_input":
            event = AgentEvent("request_user_input", {"tool_call_id": request_id,
                "questions": args.get("questions", []), "isBlocking": True})
        elif conversation.permission_mode == "bypass":
            return {"action": "approve"}
        elif conversation.permission_mode == "plan":
            return {"action": "reject", "guidance": "Plan mode allows no changes or commands."}
        else:
            event = AgentEvent.approval_request(request_id, tool_name, args, source_agent=binding["provider"])
        await emit(event)
        return await host.approval_handler(request_id)

    async def save_session(native_id):
        await to_thread_cancel_safe(store.update, conversation_id, native_session_id=native_id)

    async def stop():
        if driver_task and not driver_task.done():
            driver_task.cancel()
            await asyncio.gather(driver_task, return_exceptions=True)

    try:
        user = {"id": user_id, "role": "user", "content": prompt, "timestamp": timestamp}
        async with host._conversation_projection_lock(conversation_id):
            latest = await to_thread_cancel_safe(repo.get_conversation, conversation_id)
            if latest is None:
                raise ValueError("Conversation disappeared before admission")
            admitted_snapshot = deepcopy(rewind["context_snapshot"] if rewind is not None else latest.context_snapshot)
            history = list(admitted_snapshot.get("history") or [])
            history_start = len(history)
            history.append({"role": "user", "content": prompt, "is_user_input": True})
            admitted_snapshot["history"] = history
            admissions = dict(admitted_snapshot.get("turn_admissions") or {})
            admissions[user_id] = {"history_start": history_start, "history_end": len(history),
                "run_id": record.run_id, "assistant_message_id": assistant_id,
                "client_command_id": metadata.get("client_command_id", ""),
                "client_queue_key": metadata.get("_client_queue_key", "")}
            admitted_snapshot["turn_admissions"] = admissions
            await to_thread_cancel_safe(repo.commit_turn_admission, conversation_id, user_message=user,
                context_snapshot=admitted_snapshot, expected_revision=latest.revision,
                rewind_projection=rewind,
                **(prepared.admission_arguments() if prepared else {}))
        admitted = metadata["_turn_admitted"] = True
        journal_data = {"conversation_id": conversation_id, "user_message_id": user_id,
            "assistant_message_id": assistant_id, "client_command_id": metadata.get("client_command_id", ""),
            "client_queue_key": metadata.get("_client_queue_key", ""), "run_id": record.run_id}
        await to_thread_cancel_safe(journal.append_once_many, [
            ("user_prompt", {**journal_data, "content": prompt, "provider_content": prompt, "user_message": user},
             turn_user_prompt_id(store_id, conversation_id, user_id)),
            ("system", {**journal_data, "lifecycle": "turn_input_consumed"},
             turn_input_consumption_id(user_id, str(metadata.get("client_command_id") or ""))),
        ])
        await emit(AgentEvent.agent_run_started(record))
        run_context.publish_turn_started(record.run_id)
        for event_type in ("item.started", "item.completed"):
            await emit(AgentEvent(event_type, {"item": {"id": user_id, "type": "user_message", "message": user}}))
        await emit(AgentEvent("command.result", {"command": "user_message", "level": "success", "message": "",
            "client_command_id": metadata.get("client_command_id", ""), "data": {
                "admitted": True, "conversation_id": conversation_id, "user_message_id": user_id,
                "assistant_message_id": assistant_id, "run_id": record.run_id,
                **({"retry_from_message_id": metadata["retry_from_message_id"]} if metadata.get("retry_from_message_id") else {})}}))
        future = metadata.get("_turn_admission_future")
        if isinstance(future, asyncio.Future) and not future.done():
            future.set_result(None)
        if prepared:
            await host._publish_admitted_turn_settings(conversation_id, prepared)
        if host.ws_manager is not None:
            await host.ws_manager.publish_turn_input_admission(host, conversation_id)
        await emit(AgentEvent.session_state_changed(state="working", conversation_id=conversation_id, reason="official_agent_started"))
        if not native_session_id:
            await save_session("")
        # Registration checks the latest connection state. Keep it adjacent to
        # task creation so logout/disable cannot miss a not-yet-started driver.
        unregister = service.register_session(binding["connection_id"], stop)
        driver_task = asyncio.create_task(run_official_turn(spec, prompt=native_prompt, model=binding.get("model", ""),
            session_id=native_session_id, emit=emit, approve=approve, save_session=save_session))
        if cancel_event is not None:
            async def watch_cancel():
                await cancel_event.wait()
                await stop()
            watcher = asyncio.create_task(watch_cancel())
        result = await driver_task
        status = result.get("status", "completed")
        reason = result.get("reason") or status
        if result.get("usage"):
            state.record_done({"usage": result["usage"]})
    except asyncio.CancelledError:
        status, reason = "cancelled", "user_cancelled"
        await stop()
    except Exception as exc:
        status, reason = "failed", "official_agent_error"
        error = sanitize_llm_error_message(str(exc))
        await emit(AgentEvent.error(error, recoverable=True, error_type="official_agent"))
    finally:
        unregister()
        if watcher is not None:
            watcher.cancel()
            await asyncio.gather(watcher, return_exceptions=True)
        await stop()
        terminal_delivery = True
        for item_id, text in list(open_messages.items()):
            await emit(AgentEvent.agent_message_completed(text, item_id=item_id, source="partial", status="partial"))
        if admitted:
            from backend.services.turn_notifications import completion_notification
            message = assistant_message(status)
            queued = host.run_manager.queued_user_message_snapshot(conversation_id)
            completion = completion_notification(status=status, last_agent_message=message["content"],
                thread_source=conversation.thread_source,
                has_pending_continuation=status != "cancelled" and bool(queued) and not queued[0]["paused"])
            message["metadata"] = {"completion_notification": completion}
            message["completed_at"] = int(time.time() * 1000)
            from backend.conversations.context_delta import context_snapshot_delta
            completed_snapshot = {**admitted_snapshot, "history": [*admitted_snapshot["history"],
                {"role": "assistant", "content": message["content"]}]}
            async with host._conversation_projection_lock(conversation_id):
                final_conversation = await to_thread_cancel_safe(repo.commit_turn_projection,
                    conversation_id, assistant_message=message,
                    context_delta=context_snapshot_delta(admitted_snapshot, completed_snapshot),
                    source_user_message_ids=[user_id], source_run_id=record.run_id, return_record=False)
        terminal = await to_thread_cancel_safe(runtime.commit_terminal, record.run_id, status,
            terminal_reason=reason, error=error)
        await to_thread_cancel_safe(journal.append_terminal, status=status, reason=reason,
            extra={"run_id": record.run_id, "conversation_id": conversation_id, "message_id": assistant_id})
        await emit(AgentEvent.agent_run_completed(terminal))
        usage = state.finalize(terminal_status=status).usage
        done = AgentEvent.done(status=status, reason=reason, duration_ms=int((time.monotonic() - started) * 1000),
            **{k: v for k, v in usage.items() if k in {"input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "reasoning_output_tokens"}})
        done.data["completion_notification"] = completion
        await emit(done)
        await emit(AgentEvent.session_state_changed(state="idle", conversation_id=conversation_id, reason=reason))
        host.run_manager.mark_terminal_status(conversation_id, status)
        host.run_manager.mark_delivery_complete(conversation_id, str(metadata.get("_run_task_id") or ""))
        run_context.publish_turn_terminal({"status": status, "reason": reason, "turn_id": record.run_id})
        if final_conversation is not None:
            from backend.ws.conversation_activity import live_sessions
            summary = {"type": "conversation.summary.updated", "conversation_id": conversation_id,
                "revision": final_conversation.revision, "title": final_conversation.title,
                "summary": final_conversation.summary, "updated_at": final_conversation.updated_at,
                "has_unread_turn": final_conversation.has_unread_turn, "read_state": final_conversation.read_state}
            receipt = {"type": "thread/readState/changed", "conversation_id": conversation_id,
                "threadId": conversation_id, "readState": final_conversation.read_state, "revision": final_conversation.revision}
            for peer in live_sessions(host):
                if peer.is_connected:
                    await peer.send_payload(summary, log_context="conversation.summary.updated")
                    await peer.send_payload(receipt, log_context="thread/readState/changed")
