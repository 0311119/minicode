"""Standalone Codex JSON-RPC 2.0 app-server request dispatcher."""
from __future__ import annotations

import asyncio
import base64
import copy
from dataclasses import replace
from pathlib import Path
import shutil
import time
from typing import Any, Callable
import uuid

from backend.agent.conversation_query_guard import conversation_query_guards
from backend.agent.message import UserCommand
from backend.async_cleanup import to_thread_cancel_safe
from backend.config import load_config, load_config_layer_stack
from backend.conversations.repository import ConversationRepository
from backend.feature_flags import feature_flags_payload
from backend.hooks.discovery import discover_hook_snapshot
from backend.llm.model_registry import create_session_llm
from backend.plugins.manager import MarketplaceRegistry, PluginManager
from backend.services.plugin_settings_service import (
    get_plugin_settings,
    list_apps_runtime_snapshot,
    remove_plugin,
)
from backend.skills.loader import SkillLoader
from backend.skills.manager import SkillManager
from backend.skills.runtime_roots import RuntimeSkillRoots
from .protocol import INTERNAL_ERROR, INVALID_PARAMS, JsonRpcError, JsonRpcSession, METHOD_NOT_FOUND
from .turn_bridge import (
    ActiveTurn,
    _format_turn_input,
    build_restored_context_builder,
    build_v2_tool_item,
    resolve_thread_policy,
    run_thread_turn,
)


def _serialize_thread(summary_or_record: Any, *, include_turns: bool = False) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "id": str(summary_or_record.id),
        "title": str(getattr(summary_or_record, "title", "") or ""),
        "cwd": str(getattr(summary_or_record, "execution_cwd", "") or getattr(summary_or_record, "workspace_root", "") or ""),
        "createdAt": str(getattr(summary_or_record, "created_at", "") or ""),
        "updatedAt": str(getattr(summary_or_record, "updated_at", "") or ""),
        "archived": bool(getattr(summary_or_record, "archived", False)),
        "permissionMode": str(getattr(summary_or_record, "permission_mode", "confirm") or "confirm"),
        "modelSelection": dict(getattr(summary_or_record, "model_selection", {}) or {}),
    }
    snapshot = getattr(summary_or_record, "context_snapshot", None)
    policy = snapshot.get("app_server_policy") if isinstance(snapshot, dict) else None
    if isinstance(policy, dict):
        if policy.get("approval_policy") is not None:
            payload["approvalPolicy"] = policy["approval_policy"]
        if policy.get("sandbox_mode"):
            payload["sandbox"] = policy["sandbox_mode"]
    if include_turns and hasattr(summary_or_record, "transcript"):
        payload["turns"] = _transcript_to_turns(getattr(summary_or_record, "transcript", []))
    return payload


def _transcript_tool_calls(msg: dict[str, Any]) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    candidates: list[dict[str, Any]] = []
    raw_calls = msg.get("tool_calls")
    if isinstance(raw_calls, list):
        candidates.extend(call for call in raw_calls if isinstance(call, dict))
    blocks = msg.get("blocks")
    if isinstance(blocks, list):
        for block in blocks:
            if isinstance(block, dict) and block.get("type") == "tool_call" and isinstance(block.get("record"), dict):
                candidates.append(block["record"])
    for call in candidates:
        raw_id = call.get("id") or call.get("tool_call_id") or call.get("toolCallId") or ""
        call_id = str(raw_id).strip()
        if call_id:
            if call_id in seen_ids:
                continue
            seen_ids.add(call_id)
        calls.append(call)
    return calls


def _transcript_to_turns(transcript: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ordered_turns: list[dict[str, Any]] = []
    turns_by_id: dict[str, dict[str, Any]] = {}
    current_turn: dict[str, Any] | None = None

    def _get_or_create_turn(explicit_tid: str, *, start_new: bool) -> dict[str, Any]:
        nonlocal current_turn
        if explicit_tid:
            existing = turns_by_id.get(explicit_tid)
            if existing is not None:
                current_turn = existing
                return existing
            turn = {"id": explicit_tid, "status": "completed", "items": [], "error": None}
            turns_by_id[explicit_tid] = turn
            ordered_turns.append(turn)
            current_turn = turn
            return turn
        if start_new or current_turn is None:
            tid = f"turn-{len(ordered_turns)}"
            while tid in turns_by_id:
                tid = f"turn-{len(ordered_turns)}-{uuid.uuid4().hex[:4]}"
            turn = {"id": tid, "status": "completed", "items": [], "error": None}
            turns_by_id[tid] = turn
            ordered_turns.append(turn)
            current_turn = turn
            return turn
        return current_turn

    for index, msg in enumerate(transcript or ()):
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("role") or "").strip().lower()
        explicit_tid = str(msg.get("turn_id") or "").strip()
        msg_id = str(msg.get("id") or f"item-{index}")
        turn = _get_or_create_turn(explicit_tid, start_new=(role == "user"))

        if role == "user":
            content_parts: list[dict[str, Any]] = []
            raw_content = msg.get("content")
            if isinstance(raw_content, list):
                for part in raw_content:
                    if isinstance(part, dict):
                        content_parts.append(dict(part))
                    elif isinstance(part, str) and part:
                        content_parts.append({"type": "text", "text": part})
            elif raw_content is not None and str(raw_content):
                content_parts.append({"type": "text", "text": str(raw_content)})
            for attachment in msg.get("attachments") or ():
                if isinstance(attachment, dict):
                    kind = str(attachment.get("type") or "")
                    if kind in {"image", "localImage"}:
                        content_parts.append(dict(attachment))
            if not content_parts:
                content_parts.append({"type": "text", "text": ""})
            turn["items"].append({
                "id": msg_id,
                "type": "userMessage",
                "content": content_parts,
            })
            continue

        if role == "assistant":
            terminal = str(msg.get("terminal_status") or "").strip().lower()
            if terminal in {"interrupted", "cancelled"}:
                turn["status"] = "interrupted"
            elif terminal == "failed":
                turn["status"] = "failed"

            reasoning_emitted = False
            blocks = msg.get("blocks")
            if isinstance(blocks, list):
                for b_idx, block in enumerate(blocks):
                    if not isinstance(block, dict):
                        continue
                    btype = str(block.get("type") or "")
                    bsource = str(block.get("source") or "").strip().lower()
                    if btype == "thinking" or (btype == "process" and bsource in {"thinking", "reasoning"}):
                        rtext = str(block.get("content") or "")
                        if rtext:
                            turn["items"].append({
                                "id": str(block.get("item_id") or block.get("id") or f"{msg_id}_reason_{b_idx}"),
                                "type": "reasoning",
                                "summary": [],
                                "content": [rtext],
                            })
                            reasoning_emitted = True
            if not reasoning_emitted and msg.get("thinking"):
                turn["items"].append({
                    "id": f"{msg_id}_reason_0",
                    "type": "reasoning",
                    "summary": [],
                    "content": [str(msg["thinking"])],
                })

            for t_idx, call in enumerate(_transcript_tool_calls(msg)):
                call_id = str(call.get("id") or call.get("tool_call_id") or call.get("toolCallId") or f"{msg_id}_tool_{t_idx}")
                tool_name = str(call.get("name") or call.get("tool_name") or call.get("toolName") or "run_command")
                args = call.get("args") if isinstance(call.get("args"), dict) else (
                    call.get("arguments") if isinstance(call.get("arguments"), dict) else {}
                )
                raw_status = str(call.get("status") or "").strip().lower()
                is_error = bool(call.get("isError") or call.get("is_error")) or raw_status in {"failed", "error"}
                v2_status = "failed" if is_error else ("inProgress" if raw_status in {"pending", "running", "in_progress"} else "completed")
                output = str(
                    call.get("summary")
                    or call.get("output")
                    or call.get("content")
                    or call.get("result")
                    or call.get("contentPreview")
                    or ""
                )
                exit_code = call.get("exitCode", call.get("exit_code"))
                turn["items"].append(
                    build_v2_tool_item(
                        call_id,
                        tool_name,
                        args,
                        status=v2_status,
                        output=output,
                        is_error=is_error,
                        exit_code=exit_code if isinstance(exit_code, int) else None,
                    )
                )

            text = str(msg.get("content") or "")
            if text:
                turn["items"].append({
                    "id": msg_id,
                    "type": "agentMessage",
                    "text": text,
                })
            continue

        if role == "system":
            blocks = msg.get("blocks")
            if isinstance(blocks, list) and any(
                isinstance(b, dict) and b.get("itemKind") == "context_compaction"
                for b in blocks
            ):
                turn["items"].append({
                    "id": msg_id,
                    "type": "contextCompaction",
                })

    return ordered_turns


def _resolve_fs_path(raw: str, default_root: Path) -> Path:
    text = str(raw or "").strip()
    if not text:
        raise JsonRpcError(INVALID_PARAMS, "Missing path parameter")
    path = Path(text).expanduser()
    if not path.is_absolute():
        path = default_root / path
    return path.resolve()


class AppServerService:
    """Implements Codex app-server v2 JSON-RPC methods over MiniCode's native backend."""

    def __init__(
        self,
        *,
        repository: ConversationRepository | None = None,
        mcp_manager: Any | None = None,
        runtime_skill_roots: RuntimeSkillRoots | None = None,
        default_workspace: Path | None = None,
        llm_factory: Callable[[Any], Any] | None = None,
    ) -> None:
        self.repository = repository or ConversationRepository()
        self.mcp_manager = mcp_manager
        self.runtime_skill_roots = runtime_skill_roots
        self.default_workspace = (default_workspace or Path.cwd()).resolve()
        self.llm_factory = llm_factory
        self._active_turns: dict[tuple[str, str], ActiveTurn] = {}
        self._loaded_threads: set[str] = set()
        self._extra_skill_roots: list[str] = []
        self._owns_skill_roots = False

    def bind(self, session: JsonRpcSession) -> None:
        """Register all JSON-RPC 2.0 request and notification handlers onto a session."""
        handlers = {
            "initialize": self.handle_initialize,
            "model/list": self.handle_model_list,
            "experimentalFeature/list": self.handle_experimental_feature_list,
            "permissionProfile/list": self.handle_permission_profile_list,
            "hooks/list": self.handle_hooks_list,
            "config/read": self.handle_config_read,
            "thread/start": self.handle_thread_start,
            "thread/resume": self.handle_thread_resume,
            "thread/fork": self.handle_thread_fork,
            "thread/list": self.handle_thread_list,
            "thread/read": self.handle_thread_read,
            "thread/turns/list": self.handle_thread_turns_list,
            "thread/items/list": self.handle_thread_items_list,
            "thread/name/set": self.handle_thread_name_set,
            "thread/archive": self.handle_thread_archive,
            "thread/unarchive": self.handle_thread_unarchive,
            "thread/delete": self.handle_thread_delete,
            "thread/unsubscribe": self.handle_thread_unsubscribe,
            "thread/loaded/list": self.handle_thread_loaded_list,
            "thread/compact/start": self.handle_thread_compact_start,
            "turn/start": self.handle_turn_start,
            "turn/steer": self.handle_turn_steer,
            "turn/interrupt": self.handle_turn_interrupt,
            "plugin/list": self.handle_plugin_list,
            "plugin/installed": self.handle_plugin_installed,
            "plugin/read": self.handle_plugin_read,
            "plugin/install": self.handle_plugin_install,
            "plugin/uninstall": self.handle_plugin_uninstall,
            "plugin/skill/read": self.handle_plugin_skill_read,
            "app/list": self.handle_app_list,
            "app/installed": self.handle_app_installed,
            "app/read": self.handle_app_read,
            "skills/list": self.handle_skills_list,
            "skills/extraRoots/set": self.handle_skills_extra_roots_set,
            "mcpServerStatus/list": self.handle_mcp_status_list,
            "config/mcpServer/reload": self.handle_mcp_reload,
            "mcpServer/resource/read": self.handle_mcp_resource_read,
            "mcpServer/tool/call": self.handle_mcp_tool_call,
            "fs/readFile": self.handle_fs_read_file,
            "fs/writeFile": self.handle_fs_write_file,
            "fs/getMetadata": self.handle_fs_get_metadata,
            "fs/readDirectory": self.handle_fs_read_directory,
            "fs/createDirectory": self.handle_fs_create_directory,
            "fs/remove": self.handle_fs_remove,
        }
        for method, handler in handlers.items():
            session.register_request(method, handler)

    async def shutdown(self) -> None:
        """Cancel any active turn tasks owned by this service session."""
        for active in list(self._active_turns.values()):
            active.cancel_event.set()
            if active.task is not None and not active.task.done():
                active.task.cancel()
        tasks = [a.task for a in self._active_turns.values() if a.task is not None]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._active_turns.clear()
        if self._owns_skill_roots and self.runtime_skill_roots is not None:
            await self.runtime_skill_roots.aclose()

    async def handle_initialize(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        del params
        return {
            "userAgent": "minicode-app-server/0.1.0",
            "capabilities": {"experimentalApi": True},
        }

    async def handle_model_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        cwd = Path(params.get("cwd") or self.default_workspace)
        cfg = await to_thread_cancel_safe(load_config, cwd=cwd)
        current_model = str(getattr(cfg.llm, "model", "") or "")
        provider = str(getattr(cfg.llm, "provider", "") or "openai")
        items: list[dict[str, Any]] = []
        if current_model:
            items.append({"id": current_model, "model": current_model, "provider": provider, "isDefault": True})
        return {"data": items, "nextCursor": None}

    async def handle_experimental_feature_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        cwd = Path(params.get("cwd") or self.default_workspace)
        stack = await to_thread_cancel_safe(load_config_layer_stack, cwd=cwd)
        payload = feature_flags_payload(stack.effective_config(), managed_requirements=stack.requirements.feature_requirements)
        features = [
            {"name": name, "enabled": bool(enabled), "stage": "experimental"}
            for name, enabled in sorted(payload.items())
        ]
        return {"data": features, "nextCursor": None}

    async def handle_permission_profile_list(self, _params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        profiles = [
            {"id": "plan", "mode": "plan", "label": "Read-only plan mode"},
            {"id": "confirm", "mode": "confirm", "label": "Workspace write with approval"},
            {"id": "auto_edit", "mode": "auto_edit", "label": "Auto-approve edits"},
            {"id": "bypass", "mode": "bypass", "label": "Full access without confirmation"},
        ]
        return {"profiles": profiles}

    async def handle_hooks_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        cwd = Path(params.get("cwd") or self.default_workspace)
        stack = await to_thread_cancel_safe(load_config_layer_stack, cwd=cwd)
        snap = await to_thread_cancel_safe(
            discover_hook_snapshot,
            config_stack=stack,
            workspace_root=cwd,
            workspace_trusted=True,
        )
        return {
            "hooks": [
                {"event": getattr(entry, "event", ""), "matcher": getattr(entry, "matcher", ""), "source": getattr(entry, "source", "")}
                for entry in getattr(snap, "executable_entries", ())
            ]
        }

    async def handle_config_read(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        cwd = Path(params.get("cwd") or self.default_workspace)
        stack = await to_thread_cancel_safe(load_config_layer_stack, cwd=cwd)
        return {"config": dict(stack.effective_config())}

    async def handle_thread_start(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        cwd = str(params.get("cwd") or self.default_workspace)
        try:
            mode, approval_policy, sandbox_mode = resolve_thread_policy(params)
        except ValueError as exc:
            raise JsonRpcError(INVALID_PARAMS, str(exc)) from exc
        model_selection: dict[str, str] = {}
        if params.get("model"):
            model_selection["model"] = str(params["model"]).strip()
        if params.get("provider"):
            model_selection["provider"] = str(params["provider"]).strip()
        record = await to_thread_cancel_safe(
            self.repository.create_conversation,
            title=str(params.get("title") or "New thread"),
            workspace_root=cwd,
            execution_cwd=cwd,
            permission_mode=mode,
            model_selection=model_selection or None,
            context_snapshot={
                "app_server_policy": {
                    "approval_policy": approval_policy,
                    "sandbox_mode": sandbox_mode,
                }
            },
        )
        self._loaded_threads.add(record.id)
        thread = _serialize_thread(record, include_turns=True)
        await session.notify("thread/started", {"thread": thread})
        return {"thread": thread}

    async def handle_thread_resume(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        if not tid:
            raise JsonRpcError(INVALID_PARAMS, "threadId is required")
        record = await to_thread_cancel_safe(self.repository.get_conversation_for_resume, tid)
        if record is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        model_updates: dict[str, str] = {}
        if params.get("model"):
            model_updates["model"] = str(params["model"]).strip()
        if params.get("provider"):
            model_updates["provider"] = str(params["provider"]).strip()
        if model_updates:
            merged_selection = {**(dict(record.model_selection or {})), **model_updates}
            updated = await to_thread_cancel_safe(self.repository.update_model_selection, tid, merged_selection)
            if updated is not None:
                record = updated
        self._loaded_threads.add(record.id)
        return {"thread": _serialize_thread(record, include_turns=True)}

    async def handle_thread_fork(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        if not tid:
            raise JsonRpcError(INVALID_PARAMS, "threadId is required")
        cloned = await to_thread_cancel_safe(self.repository.clone_conversation, tid, branch_kind="fork")
        if cloned is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        self._loaded_threads.add(cloned.id)
        thread = _serialize_thread(cloned, include_turns=True)
        await session.notify("thread/started", {"thread": thread})
        return {"thread": thread}

    async def handle_thread_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        archived_filter = params.get("archived")
        rows = await to_thread_cancel_safe(self.repository.list_conversations)
        data = [
            _serialize_thread(row)
            for row in rows
            if archived_filter is None or bool(row.archived) is bool(archived_filter)
        ]
        return {"data": data, "nextCursor": None}

    async def handle_thread_read(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        record = await to_thread_cancel_safe(self.repository.get_conversation, tid)
        if record is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        return {"thread": _serialize_thread(record, include_turns=bool(params.get("includeTurns", False)))}

    async def handle_thread_turns_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        record = await to_thread_cancel_safe(self.repository.get_conversation, tid)
        if record is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        return {"data": _transcript_to_turns(record.transcript), "nextCursor": None}

    async def handle_thread_items_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        record = await to_thread_cancel_safe(self.repository.get_conversation, tid)
        if record is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        items = [item for turn in _transcript_to_turns(record.transcript) for item in turn.get("items", [])]
        return {"data": items, "nextCursor": None}

    async def handle_thread_name_set(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        name = str(params.get("name") or "").strip()
        updated = await to_thread_cancel_safe(self.repository.rename_conversation, tid, name)
        if updated is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        await session.notify("thread/name/updated", {"threadId": tid, "threadName": name})
        return {"thread": _serialize_thread(updated)}

    async def handle_thread_archive(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        updated = await to_thread_cancel_safe(self.repository.set_archived, tid, True)
        if updated is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        await session.notify("thread/archived", {"threadId": tid})
        return {}

    async def handle_thread_unarchive(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        updated = await to_thread_cancel_safe(self.repository.set_archived, tid, False)
        if updated is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        await session.notify("thread/unarchived", {"threadId": tid})
        return {}

    async def handle_thread_delete(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        deleted = await to_thread_cancel_safe(self.repository.delete_conversation, tid)
        if not deleted:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        self._loaded_threads.discard(tid)
        await session.notify("thread/deleted", {"threadId": tid})
        return {}

    async def handle_thread_unsubscribe(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        self._loaded_threads.discard(tid)
        return {"status": "unsubscribed"}

    async def handle_thread_loaded_list(self, _params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        return {"data": sorted(self._loaded_threads), "nextCursor": None}

    async def handle_thread_compact_start(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        from backend.agent.context import CompactionNoopError

        tid = str(params.get("threadId") or "").strip()
        if not tid:
            raise JsonRpcError(INVALID_PARAMS, "threadId is required")
        if any(k_tid == tid for k_tid, _ in self._active_turns):
            raise JsonRpcError(INVALID_PARAMS, f"Thread has an active turn: {tid}")
        guards = conversation_query_guards()
        claim = guards.try_start(tid, owner_id=f"app-server:compact:{uuid.uuid4().hex}")
        if claim is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread is busy: {tid}")
        try:
            record = await to_thread_cancel_safe(self.repository.get_conversation, tid)
            if record is None:
                raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
            cwd = Path(params.get("cwd") or record.execution_cwd or record.workspace_root or self.default_workspace)
            config = await to_thread_cancel_safe(load_config, cwd=cwd)
            selection = dict(getattr(record, "model_selection", None) or {})
            selected_model = str(params.get("model") or selection.get("model") or "").strip()
            selected_provider = str(params.get("provider") or selection.get("provider") or "").strip()
            if selected_model or selected_provider:
                llm_updates: dict[str, Any] = {}
                if selected_model:
                    llm_updates["model"] = selected_model
                if selected_provider:
                    llm_updates["provider"] = selected_provider
                config = replace(config, llm=replace(config.llm, **llm_updates))
            llm_adapter = self.llm_factory(config) if callable(self.llm_factory) else None
            if llm_adapter is None:
                llm_adapter = await to_thread_cancel_safe(create_session_llm, config)
            context_builder = build_restored_context_builder(
                record,
                llm=llm_adapter,
                workspace_root=cwd,
                config=config,
            )
            if context_builder.history_length == 0:
                raise JsonRpcError(INVALID_PARAMS, f"Thread has no history to compact: {tid}")
            focus = str(params.get("focus") or "").strip()
            try:
                summary = await context_builder.compact(focus=focus, manual=True)
            except CompactionNoopError as exc:
                raise JsonRpcError(INVALID_PARAMS, str(exc) or "Nothing to compact") from exc
            except JsonRpcError:
                raise
            except Exception as exc:
                raise JsonRpcError(INTERNAL_ERROR, f"Context compaction failed: {exc}") from exc

            saved_snapshot = context_builder.export_snapshot()
            old_snap = getattr(record, "context_snapshot", None)
            if isinstance(old_snap, dict) and "app_server_policy" in old_snap:
                saved_snapshot["app_server_policy"] = copy.deepcopy(old_snap["app_server_policy"])
            summary_text = str(summary or "").strip()
            compact_turn_id = f"compact_{uuid.uuid4().hex[:8]}"
            now_ms = int(time.time() * 1000)
            compaction_item = {
                "id": compact_turn_id,
                "source": "manual",
                "status": "completed",
                "started_at": now_ms,
                "finished_at": now_ms,
            }
            committed = await to_thread_cancel_safe(
                self.repository.commit_compaction,
                tid,
                context_snapshot=saved_snapshot,
                state="compacted",
                summary=summary_text,
                expected_revision=record.revision,
                compaction_item=compaction_item,
                operation_turn_id=compact_turn_id,
            )
            if committed is None:
                raise JsonRpcError(INVALID_PARAMS, f"Thread disappeared during compaction: {tid}")
            await session.notify("thread/compacted", {"threadId": tid, "turnId": compact_turn_id})
            return {"turnId": compact_turn_id, "summary": summary_text}
        finally:
            guards.end(claim)

    async def handle_turn_start(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        if not tid:
            raise JsonRpcError(INVALID_PARAMS, "threadId is required")
        record = await to_thread_cancel_safe(self.repository.get_conversation, tid)
        if record is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        try:
            _format_turn_input(params.get("input"))
            resolve_thread_policy(params, existing_record=record)
        except ValueError as exc:
            raise JsonRpcError(INVALID_PARAMS, str(exc)) from exc
        if any(k_tid == tid for k_tid, _ in self._active_turns):
            raise JsonRpcError(INVALID_PARAMS, f"Thread already has an active turn: {tid}")

        turn_id = f"turn_{uuid.uuid4().hex[:12]}"
        cancel_event = asyncio.Event()
        active = ActiveTurn(thread_id=tid, turn_id=turn_id, cancel_event=cancel_event)
        active.turn_input_queue.begin_turn(turn_id)
        key = (tid, turn_id)
        self._active_turns[key] = active

        async def _runner() -> None:
            try:
                await run_thread_turn(
                    session=session,
                    service=self,
                    thread_id=tid,
                    turn_id=turn_id,
                    params=params,
                    active_turn=active,
                )
            finally:
                self._active_turns.pop(key, None)

        active.task = asyncio.create_task(_runner())
        return {"turn": {"id": turn_id, "status": "inProgress", "items": []}}

    async def handle_turn_steer(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        turn_id = str(params.get("expectedTurnId") or params.get("turnId") or "").strip()
        active = self._active_turns.get((tid, turn_id))
        if active is None:
            raise JsonRpcError(INVALID_PARAMS, f"Active turn not found: {tid}/{turn_id}")
        if not active.accepting_steer or active.cancel_event.is_set() or active.turn_input_queue.sealed:
            raise JsonRpcError(INVALID_PARAMS, f"Turn can no longer accept steer: {tid}/{turn_id}")
        try:
            steer_text, steer_attachments = _format_turn_input(params.get("input"))
        except ValueError as exc:
            raise JsonRpcError(INVALID_PARAMS, str(exc)) from exc
        if not steer_text.strip() and not steer_attachments:
            raise JsonRpcError(INVALID_PARAMS, "Steer input cannot be empty")
        cmd = UserCommand(
            type="user_message",
            data={
                "content": steer_text,
                "attachments": steer_attachments,
                "user_message_id": f"usr_{uuid.uuid4().hex}",
            },
        )
        enqueued = active.turn_input_queue.enqueue_command(cmd, expected_turn_id=turn_id)
        if enqueued is None:
            raise JsonRpcError(INVALID_PARAMS, f"Turn rejected steer: {tid}/{turn_id}")
        active.steer_queue.append(steer_text)
        return {"turnId": turn_id}

    async def handle_turn_interrupt(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        turn_id = str(params.get("turnId") or "").strip()
        targets = [
            active
            for (k_tid, k_turn), active in list(self._active_turns.items())
            if k_tid == tid and (not turn_id or k_turn == turn_id)
        ]
        for active in targets:
            active.cancel_event.set()
            if active.task is not None and not active.task.done():
                active.task.cancel()
        return {}

    async def handle_plugin_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        cwd = Path(params.get("cwds", [self.default_workspace])[0] if isinstance(params.get("cwds"), list) and params.get("cwds") else self.default_workspace)
        stack = await to_thread_cancel_safe(load_config_layer_stack, cwd=cwd)
        markets = await to_thread_cancel_safe(lambda: MarketplaceRegistry(config_stack=stack, workspace_root=cwd, include_bundled=True).list())
        return {"marketplaces": markets}

    async def handle_plugin_installed(self, _params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        snapshot = await to_thread_cancel_safe(get_plugin_settings)
        return {"plugins": list(snapshot.get("plugins") or [])}

    async def handle_plugin_read(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        pid = str(params.get("pluginId") or params.get("name") or "").strip()
        manager = PluginManager(workspace_root=self.default_workspace)
        plugin = await to_thread_cancel_safe(manager.resolve, pid, require_enabled=False)
        if plugin is None:
            raise JsonRpcError(INVALID_PARAMS, f"Plugin not found: {pid}")
        return {"plugin": dict(plugin)}

    async def handle_plugin_install(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        marketplace = str(params.get("marketplace") or "openai-api-curated").strip()
        plugin_name = str(params.get("pluginName") or params.get("name") or "").strip()
        if not plugin_name:
            raise JsonRpcError(INVALID_PARAMS, "pluginName is required")
        manager = PluginManager(workspace_root=self.default_workspace)
        result = await manager.install_marketplace_plugin(marketplace, plugin_name)
        return {"result": result}

    async def handle_plugin_uninstall(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        pid = str(params.get("pluginId") or "").strip()
        if not pid:
            raise JsonRpcError(INVALID_PARAMS, "pluginId is required")
        return await remove_plugin(pid)

    async def handle_plugin_skill_read(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        skill_path = _resolve_fs_path(str(params.get("path") or ""), self.default_workspace)
        if not skill_path.is_file():
            raise JsonRpcError(INVALID_PARAMS, f"Skill file not found: {skill_path}")
        content = await to_thread_cancel_safe(skill_path.read_text, encoding="utf-8")
        return {"path": str(skill_path), "content": content}

    async def handle_app_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        cwd = Path(params.get("cwd") or self.default_workspace)
        stack = await to_thread_cancel_safe(load_config_layer_stack, cwd=cwd)
        snap = await to_thread_cancel_safe(
            list_apps_runtime_snapshot,
            config_stack=stack,
            mcp_manager=self.mcp_manager,
            workspace_root=cwd,
        )
        return {"data": snap["apps"], "nextCursor": None, **snap}

    async def handle_app_installed(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        data = await self.handle_app_list(params, session)
        return {"apps": [app for app in data["apps"] if app.get("enabled")], "installedIds": data["installed_ids"]}

    async def handle_app_read(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        app_id = str(params.get("id") or params.get("appId") or "").strip()
        data = await self.handle_app_list(params, session)
        match = next((app for app in data["apps"] if app["id"] == app_id), None)
        if match is None:
            raise JsonRpcError(INVALID_PARAMS, f"App connector not found: {app_id}")
        return {"app": match}

    async def handle_skills_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        cwds = params.get("cwds")
        cwd = Path(cwds[0]) if isinstance(cwds, list) and cwds else self.default_workspace
        loader = SkillLoader(cwd)
        mgr = SkillManager(loader)
        await to_thread_cancel_safe(mgr.discover)
        skills = [
            {
                "name": meta.name,
                "description": meta.short_description or meta.description,
                "path": str(meta.source_path),
                "scope": meta.source_level,
            }
            for meta in mgr.list_metas()
        ]
        return {"data": [{"cwd": str(cwd), "skills": skills, "errors": []}]}

    async def handle_skills_extra_roots_set(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        roots = [str(item) for item in (params.get("roots") or []) if str(item).strip()]
        self._extra_skill_roots = roots
        if self.runtime_skill_roots is None:
            self.runtime_skill_roots = RuntimeSkillRoots(
                lambda: session.notify("skills/changed", {"roots": self._extra_skill_roots})
            )
            self._owns_skill_roots = True
        await self.runtime_skill_roots.set_extra_roots(roots)
        await session.notify("skills/changed", {"roots": roots})
        return {"roots": roots}

    async def handle_mcp_status_list(self, _params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        if self.mcp_manager is None:
            return {"data": [], "nextCursor": None}
        status_map = await to_thread_cancel_safe(self.mcp_manager.get_status_snapshot) if hasattr(self.mcp_manager, "get_status_snapshot") else {}
        return {"data": status_map if isinstance(status_map, list) else [{"servers": status_map}], "nextCursor": None}

    async def handle_mcp_reload(self, _params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        if self.mcp_manager is not None and hasattr(self.mcp_manager, "reload_config"):
            await self.mcp_manager.reload_config()
        return {}

    async def handle_mcp_resource_read(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        if self.mcp_manager is None:
            raise JsonRpcError(METHOD_NOT_FOUND, "MCP manager is not configured")
        server = str(params.get("server") or "").strip()
        uri = str(params.get("uri") or "").strip()
        client = self.mcp_manager.get_client(server) if hasattr(self.mcp_manager, "get_client") else None
        if client is None:
            raise JsonRpcError(INVALID_PARAMS, f"MCP server is not connected: {server}")
        return {"contents": await client.read_resource(uri)}

    async def handle_mcp_tool_call(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        if self.mcp_manager is None:
            raise JsonRpcError(METHOD_NOT_FOUND, "MCP manager is not configured")
        server = str(params.get("server") or "").strip()
        tool = str(params.get("tool") or "").strip()
        client = self.mcp_manager.get_client(server) if hasattr(self.mcp_manager, "get_client") else None
        if client is None:
            raise JsonRpcError(INVALID_PARAMS, f"MCP server is not connected: {server}")
        return await client.call_tool(tool, dict(params.get("arguments") or {}))

    async def handle_fs_read_file(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        path = _resolve_fs_path(str(params.get("path") or ""), self.default_workspace)
        raw = await to_thread_cancel_safe(path.read_bytes)
        return {"dataBase64": base64.b64encode(raw).decode("ascii")}

    async def handle_fs_write_file(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        path = _resolve_fs_path(str(params.get("path") or ""), self.default_workspace)
        raw_b64 = params.get("dataBase64")
        if raw_b64 is None:
            raise JsonRpcError(INVALID_PARAMS, "dataBase64 is required")
        data = base64.b64decode(str(raw_b64))
        path.parent.mkdir(parents=True, exist_ok=True)
        await to_thread_cancel_safe(path.write_bytes, data)
        return {}

    async def handle_fs_get_metadata(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        path = _resolve_fs_path(str(params.get("path") or ""), self.default_workspace)
        st = await to_thread_cancel_safe(path.stat)
        return {
            "isDirectory": path.is_dir(),
            "isFile": path.is_file(),
            "createdAtMs": int(st.st_ctime * 1000),
            "modifiedAtMs": int(st.st_mtime * 1000),
        }

    async def handle_fs_read_directory(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        path = _resolve_fs_path(str(params.get("path") or ""), self.default_workspace)
        entries = await to_thread_cancel_safe(lambda: [
            {"fileName": item.name, "isDirectory": item.is_dir(), "isFile": item.is_file()}
            for item in sorted(path.iterdir(), key=lambda p: p.name)
        ])
        return {"entries": entries}

    async def handle_fs_create_directory(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        path = _resolve_fs_path(str(params.get("path") or ""), self.default_workspace)
        recursive = bool(params.get("recursive", True))
        await to_thread_cancel_safe(path.mkdir, parents=recursive, exist_ok=True)
        return {}

    async def handle_fs_remove(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        path = _resolve_fs_path(str(params.get("path") or ""), self.default_workspace)
        recursive = bool(params.get("recursive", False))
        force = bool(params.get("force", False))
        if not path.exists():
            if force:
                return {}
            raise JsonRpcError(INVALID_PARAMS, f"Path does not exist: {path}")
        if path.is_dir():
            if recursive:
                await to_thread_cancel_safe(shutil.rmtree, path)
            else:
                await to_thread_cancel_safe(path.rmdir)
        else:
            await to_thread_cancel_safe(path.unlink)
        return {}
