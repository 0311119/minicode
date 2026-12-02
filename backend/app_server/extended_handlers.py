"""Modular Codex app-server extended JSON-RPC handlers reusing native MiniCode services."""
from __future__ import annotations

from collections.abc import Mapping
import copy
from pathlib import Path
import subprocess
from typing import Any
import uuid

from backend.app_server.protocol import INVALID_PARAMS, JsonRpcError, JsonRpcSession
from backend.async_cleanup import to_thread_cancel_safe
from backend.config import get_active_provider_id, load_config
from backend.conversations.read_state import ReadStateConflict, initial_read_state


def _non_empty_str(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise JsonRpcError(INVALID_PARAMS, f"{field} must be a non-empty string")
    return value.strip()


def _parse_offset_cursor(raw_cursor: Any) -> int:
    if raw_cursor is None:
        return 0
    if not isinstance(raw_cursor, str) or not raw_cursor.strip().isascii() or not raw_cursor.strip().isdigit():
        raise JsonRpcError(INVALID_PARAMS, f"Invalid cursor: {raw_cursor!r}")
    return int(raw_cursor.strip())


def _parse_page_limit(raw_limit: Any, *, default: int = 25, maximum: int = 200) -> int:
    if raw_limit is None:
        return default
    if isinstance(raw_limit, bool) or not isinstance(raw_limit, int) or raw_limit < 1:
        raise JsonRpcError(INVALID_PARAMS, f"Invalid limit: {raw_limit!r}")
    return min(raw_limit, maximum)


def _paginate_slice(items: list[Any], *, start: int, limit: int) -> tuple[list[Any], str | None]:
    if start >= len(items):
        return [], None
    end = start + limit
    page = items[start:end]
    next_cursor = str(end) if end < len(items) else None
    return page, next_cursor


def _extract_summary_text(summary_or_record: Any) -> str:
    summary_text = str(getattr(summary_or_record, "summary", "") or "").strip()
    if summary_text:
        return summary_text
    return str(getattr(summary_or_record, "title", "") or "").strip()


def _message_searchable_text(msg: Mapping[str, Any]) -> str:
    parts: list[str] = []
    content = msg.get("content")
    if isinstance(content, str) and content:
        parts.append(content)
    elif isinstance(content, list):
        for chunk in content:
            if isinstance(chunk, Mapping) and isinstance(chunk.get("text"), str):
                parts.append(chunk["text"])
    summary = msg.get("summary")
    if isinstance(summary, str) and summary:
        parts.append(summary)
    return "\n".join(parts)


class AppServerExtendedHandlersMixin:
    """Mixin adding exact common.rs Codex app-server handlers backed by native services."""

    def _app_server_state_dir(self) -> Path:
        root = Path(self.repository.storage_root) / "app_server_state"
        root.mkdir(parents=True, exist_ok=True)
        return root

    async def handle_collaboration_mode_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """List supported collaboration mode presets grounded in active runtime config."""
        raw_cwd = params.get("cwd")
        cwd = Path(raw_cwd.strip()).expanduser() if isinstance(raw_cwd, str) and raw_cwd.strip() else self.default_workspace
        cfg = await to_thread_cancel_safe(load_config, cwd=cwd, resolve_credentials=False)
        default_model = str(params.get("model") or getattr(cfg.llm, "model", "") or "").strip() or None
        raw_effort = params.get("reasoningEffort", getattr(cfg.llm, "reasoning_effort", None))
        default_effort = str(raw_effort).strip() if isinstance(raw_effort, str) and raw_effort.strip() else None
        presets = [
            {
                "name": "Code",
                "mode": "code",
                "model": default_model,
                "reasoningEffort": default_effort,
            },
            {
                "name": "Plan",
                "mode": "plan",
                "model": default_model,
                "reasoningEffort": default_effort,
            },
            {
                "name": "Ask",
                "mode": "default",
                "model": default_model,
                "reasoningEffort": None,
            },
        ]
        requested_mode = str(params.get("mode") or "").strip().lower()
        if requested_mode:
            presets = [preset for preset in presets if str(preset["mode"]).lower() == requested_mode]
        return {"data": presets}

    async def handle_get_conversation_summary(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Return structured conversation summary metadata for conversationId / threadId / rolloutPath."""
        tid = str(params.get("conversationId") or params.get("threadId") or "").strip()
        if not tid and isinstance(params.get("rolloutPath"), str):
            raw_path = params["rolloutPath"].strip()
            if raw_path:
                tid = Path(raw_path).stem
        if not tid:
            raise JsonRpcError(INVALID_PARAMS, "conversationId or rolloutPath is required")

        summary = await to_thread_cancel_safe(self.repository.get_conversation_summary, tid)
        if summary is None:
            raise JsonRpcError(INVALID_PARAMS, f"Conversation not found: {tid}")

        selection = dict(getattr(summary, "model_selection", {}) or {})
        provider = str(selection.get("provider") or "").strip()
        if not provider:
            cfg = await to_thread_cancel_safe(load_config, cwd=self.default_workspace, resolve_credentials=False)
            settings = cfg.config_layer_stack.effective_config()
            provider = get_active_provider_id(settings) or str(getattr(cfg.llm, "provider", "") or "openai")

        cwd = str(getattr(summary, "execution_cwd", "") or getattr(summary, "workspace_root", "") or self.default_workspace)
        branch = str(getattr(summary, "git_branch", "") or "").strip()
        transcript_path = str(self.repository.transcript_path(tid))
        return {
            "summary": {
                "conversationId": str(summary.id),
                "path": transcript_path,
                "preview": _extract_summary_text(summary) or str(summary.title or ""),
                "timestamp": str(summary.created_at or ""),
                "updatedAt": str(summary.updated_at or ""),
                "modelProvider": provider,
                "cwd": cwd,
                "cliVersion": "0.1.0",
                "source": str(getattr(summary, "thread_source", "user") or "user"),
                "gitInfo": {"branch": branch, "sha": None, "originUrl": None} if branch else None,
            }
        }

    async def handle_git_diff_to_remote(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Compute unified Git diff against upstream remote tracking branch (or origin/HEAD / HEAD fallback)."""
        from backend.app_server import service as _svc

        cwd = _svc._resolve_fs_path(params.get("cwd") or ".", self.default_workspace)
        if not await self._is_git_repo(cwd):
            raise JsonRpcError(INVALID_PARAMS, f"Not a git repository: {cwd}")

        def _compute_remote_diff() -> dict[str, Any]:
            base_ref = "HEAD"
            for candidate in ("@{u}", "refs/remotes/origin/HEAD"):
                probe = subprocess.run(
                    ["git", "rev-parse", "--verify", "--quiet", candidate],
                    cwd=str(cwd),
                    capture_output=True,
                    text=True,
                )
                if probe.returncode == 0 and probe.stdout.strip():
                    base_ref = candidate
                    break
            sha_proc = subprocess.run(
                ["git", "rev-parse", base_ref],
                cwd=str(cwd),
                capture_output=True,
                text=True,
            )
            sha = sha_proc.stdout.strip() if sha_proc.returncode == 0 else ""
            diff_proc = subprocess.run(
                ["git", "diff", base_ref],
                cwd=str(cwd),
                capture_output=True,
                text=True,
            )
            if diff_proc.returncode != 0:
                raise JsonRpcError(INVALID_PARAMS, diff_proc.stderr.strip() or "git diff failed")
            return {"sha": sha, "diff": diff_proc.stdout}

        return await to_thread_cancel_safe(_compute_remote_diff)

    async def handle_thread_search(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Search conversation titles, summaries, and transcripts across stored threads."""
        search_term = str(params.get("searchTerm") or "").strip()
        if not search_term:
            raise JsonRpcError(INVALID_PARAMS, "searchTerm must be a non-empty string")
        needle = search_term.lower()
        archived_filter = params.get("archived")
        if archived_filter is not None and not isinstance(archived_filter, bool):
            raise JsonRpcError(INVALID_PARAMS, "archived must be a boolean")
        sort_dir = str(params.get("sortDirection") or "desc").strip().lower()
        if sort_dir not in {"asc", "desc"}:
            raise JsonRpcError(INVALID_PARAMS, "sortDirection must be asc or desc")
        sort_key = str(params.get("sortKey") or "updated_at").strip()
        start = _parse_offset_cursor(params.get("cursor"))
        limit = _parse_page_limit(params.get("limit"), default=20, maximum=100)

        def _scan() -> list[dict[str, Any]]:
            matches: list[dict[str, Any]] = []
            summaries = list(self.repository.list_conversations())
            for summary in summaries:
                if archived_filter is not None and bool(getattr(summary, "archived", False)) is not archived_filter:
                    continue
                title = str(getattr(summary, "title", "") or "")
                preview = str(getattr(summary, "summary", "") or "")
                snippet = ""
                matched = needle in title.lower() or needle in preview.lower()
                if not matched:
                    record = self.repository.get_conversation(summary.id)
                    if record is not None:
                        for row in getattr(record, "transcript", []):
                            if isinstance(row, Mapping):
                                txt = _message_searchable_text(row)
                                pos = txt.lower().find(needle)
                                if pos >= 0:
                                    matched = True
                                    lo = max(0, pos - 40)
                                    hi = min(len(txt), pos + len(search_term) + 80)
                                    snippet = txt[lo:hi].replace("\n", " ").strip()
                                    break
                if matched:
                    matches.append(
                        {
                            "id": str(summary.id),
                            "title": title,
                            "preview": snippet or preview or title,
                            "archived": bool(getattr(summary, "archived", False)),
                            "createdAt": str(getattr(summary, "created_at", "") or ""),
                            "updatedAt": str(getattr(summary, "updated_at", "") or ""),
                            "cwd": str(
                                getattr(summary, "execution_cwd", "") or getattr(summary, "workspace_root", "") or ""
                            ),
                        }
                    )
            reverse = sort_dir == "desc"
            key_attr = "createdAt" if sort_key in {"createdAt", "created_at"} else "updatedAt"
            matches.sort(key=lambda item: item.get(key_attr) or "", reverse=reverse)
            return matches

        all_matches = await to_thread_cancel_safe(_scan)
        page, next_cursor = _paginate_slice(all_matches, start=start, limit=limit)
        backwards_cursor = str(max(0, start - limit)) if start > 0 else None
        return {"data": page, "nextCursor": next_cursor, "backwardsCursor": backwards_cursor}

    async def handle_thread_items_read(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Read specific turn items by (threadId, turnId, itemIds)."""
        from backend.app_server import service as _svc

        tid = _non_empty_str(params.get("threadId"), "threadId")
        turn_id = _non_empty_str(params.get("turnId"), "turnId")
        raw_ids = params.get("itemIds")
        if not isinstance(raw_ids, list) or not all(isinstance(x, str) and x.strip() for x in raw_ids):
            raise JsonRpcError(INVALID_PARAMS, "itemIds must be an array of non-empty strings")
        requested_ids = {item.strip() for item in raw_ids}

        record = await to_thread_cancel_safe(self.repository.get_conversation, tid)
        if record is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        turns, entries = _svc._transcript_to_turns_with_entries(
            record.transcript,
            active_turn_ids=self._active_turn_ids_for(tid),
        )
        if turn_id not in {t["id"] for t in turns}:
            raise JsonRpcError(INVALID_PARAMS, f"Turn not found: {turn_id}")

        items = [
            {
                "turnId": entry["turnId"],
                "itemId": str(entry["item"].get("id") or ""),
                "item": entry["item"],
            }
            for entry in entries
            if entry["turnId"] == turn_id and str(entry["item"].get("id") or "") in requested_ids
        ]
        return {"data": items}

    async def handle_thread_timeline_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """List chronological timeline entries derived from stored turns and items."""
        from backend.app_server import service as _svc

        tid = _non_empty_str(params.get("threadId"), "threadId")
        start = _parse_offset_cursor(params.get("cursor"))
        limit = _parse_page_limit(params.get("limit"), default=50, maximum=200)

        record = await to_thread_cancel_safe(self.repository.get_conversation, tid)
        if record is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        _, entries = _svc._transcript_to_turns_with_entries(
            record.transcript,
            active_turn_ids=self._active_turn_ids_for(tid),
        )
        timeline = [
            {
                "id": str(entry["item"].get("id") or ""),
                "turnId": entry["turnId"],
                "type": entry["item"].get("type", "item"),
                "item": entry["item"],
            }
            for entry in entries
        ]
        page, next_cursor = _paginate_slice(timeline, start=start, limit=limit)
        rt = self._realtime_sessions.get(tid)
        return {
            "data": page,
            "nextCursor": next_cursor,
            "activeRealtimeSessionAtPageStart": rt.get("sessionId") if isinstance(rt, Mapping) else None,
        }

    async def handle_thread_read_state_update(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Update durable read/unread state for a thread using ConversationRepository."""
        tid = _non_empty_str(params.get("threadId"), "threadId")
        raw_op = params.get("operation")
        if isinstance(raw_op, Mapping):
            op_type = str(raw_op.get("type") or "").strip()
        elif isinstance(raw_op, str):
            op_type = raw_op.strip()
        else:
            op_type = ""
        if op_type in {"markRead", "mark_read", "read"}:
            has_unread = False
        elif op_type in {"markUnread", "mark_unread", "unread"}:
            has_unread = True
        else:
            raise JsonRpcError(INVALID_PARAMS, "operation must be markRead or markUnread")

        summary = await to_thread_cancel_safe(self.repository.get_conversation_summary, tid)
        if summary is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        raw_expected = params.get("expectedRevision")
        if isinstance(raw_expected, str) and raw_expected.strip():
            expected_revision = raw_expected.strip()
        else:
            current_state = getattr(summary, "read_state", None) or initial_read_state(tid, summary.has_unread_turn)
            expected_revision = str(current_state.get("revision") or f"initial:{tid}")

        try:
            updated = await to_thread_cancel_safe(
                lambda: self.repository.set_conversation_read_state(tid, has_unread, expected_revision=expected_revision)
            )
        except ReadStateConflict as exc:
            raise JsonRpcError(INVALID_PARAMS, str(exc), data={"readState": exc.read_state}) from exc
        if updated is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")

        rs = dict(updated.read_state or initial_read_state(tid, updated.has_unread_turn))
        rs["hasUnreadTurn"] = bool(updated.has_unread_turn)
        return {"readState": rs}

    @staticmethod
    def _normalize_queue_input(params: Mapping[str, Any]) -> tuple[list[dict[str, Any]], str]:
        raw_input = params.get("input")
        raw_text = params.get("text")
        if isinstance(raw_input, list) and len(raw_input) > 0:
            parts = copy.deepcopy(raw_input)
            text_val = raw_text.strip() if isinstance(raw_text, str) else ""
            if not text_val:
                text_val = " ".join(
                    str(p.get("text") or "").strip() for p in parts if isinstance(p, Mapping) and isinstance(p.get("text"), str)
                ).strip()
            return parts, text_val
        if isinstance(raw_text, str) and raw_text.strip():
            text_val = raw_text.strip()
            return [{"type": "text", "text": text_val}], text_val
        raise JsonRpcError(INVALID_PARAMS, "input must be a non-empty array")

    async def handle_thread_queue_add(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        """Add a queued follow-up submission matching common.rs thread/queue/add."""
        tid = await self._require_existing_thread(params)
        parts, text_val = self._normalize_queue_input(params)
        client_msg_id = str(params.get("clientUserMessageId") or "").strip() or f"msg_{uuid.uuid4().hex[:12]}"
        metadata = params.get("responsesapiClientMetadata")
        if metadata is not None and not isinstance(metadata, Mapping):
            raise JsonRpcError(INVALID_PARAMS, "responsesapiClientMetadata must be an object")

        entry = {
            "id": f"q_{uuid.uuid4().hex[:12]}",
            "threadId": tid,
            "clientUserMessageId": client_msg_id,
            "text": text_val,
            "input": parts,
            "responsesapiClientMetadata": copy.deepcopy(dict(metadata)) if isinstance(metadata, Mapping) else None,
            "deliveryMode": "queueOnly",
            "createdAtMs": int(__import__("time").time() * 1000),
        }
        queue = self._queued_messages.setdefault(tid, [])
        queue.append(entry)
        snapshot = copy.deepcopy(queue)
        await session.notify("thread/queue/updated", {"threadId": tid, "items": snapshot})
        return {"queuedSubmission": copy.deepcopy(entry)}

    async def handle_thread_queue_update(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        """Update an existing queued submission in place."""
        tid = await self._require_existing_thread(params)
        qid = _non_empty_str(params.get("queuedSubmissionId"), "queuedSubmissionId")
        parts, text_val = self._normalize_queue_input(params)
        metadata = params.get("responsesapiClientMetadata")
        if metadata is not None and not isinstance(metadata, Mapping):
            raise JsonRpcError(INVALID_PARAMS, "responsesapiClientMetadata must be an object")

        queue = self._queued_messages.get(tid, [])
        target = next((item for item in queue if item.get("id") == qid), None)
        if target is None:
            raise JsonRpcError(INVALID_PARAMS, f"Queued submission not found: {qid}")
        target["input"] = parts
        target["text"] = text_val
        if "responsesapiClientMetadata" in params:
            target["responsesapiClientMetadata"] = (
                copy.deepcopy(dict(metadata)) if isinstance(metadata, Mapping) else None
            )
        snapshot = copy.deepcopy(queue)
        await session.notify("thread/queue/updated", {"threadId": tid, "items": snapshot})
        return {"queuedSubmission": copy.deepcopy(target)}

    async def handle_thread_queue_delete(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        """Delete a queued submission by queuedSubmissionId."""
        tid = await self._require_existing_thread(params)
        qid = _non_empty_str(params.get("queuedSubmissionId"), "queuedSubmissionId")
        queue = self._queued_messages.get(tid, [])
        kept = [item for item in queue if item.get("id") != qid]
        deleted = len(kept) != len(queue)
        if deleted:
            if kept:
                self._queued_messages[tid] = kept
            else:
                self._queued_messages.pop(tid, None)
            await session.notify("thread/queue/updated", {"threadId": tid, "items": copy.deepcopy(kept)})
        return {"deleted": deleted}

    async def handle_thread_queue_reorder(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        """Reorder queued submissions strictly matching existing queued IDs."""
        tid = await self._require_existing_thread(params)
        raw_ids = params.get("queuedSubmissionIds")
        if not isinstance(raw_ids, list) or not all(isinstance(x, str) and x.strip() for x in raw_ids):
            raise JsonRpcError(INVALID_PARAMS, "queuedSubmissionIds must be an array of strings")
        requested_ids = [x.strip() for x in raw_ids]
        queue = self._queued_messages.get(tid, [])
        by_id = {item["id"]: item for item in queue}
        if len(requested_ids) != len(queue) or set(requested_ids) != set(by_id):
            raise JsonRpcError(INVALID_PARAMS, "queuedSubmissionIds must be an exact permutation of queued IDs")
        reordered = [by_id[qid] for qid in requested_ids]
        self._queued_messages[tid] = reordered
        await session.notify("thread/queue/updated", {"threadId": tid, "items": copy.deepcopy(reordered)})
        return {"threadId": tid, "queuedSubmissionId": reordered[0]["id"] if reordered else None}

    async def handle_thread_queue_start(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        """Pop the specified (or head) queued submission and start a turn immediately."""
        tid = await self._require_existing_thread(params)
        queue = self._queued_messages.get(tid, [])
        if not queue:
            raise JsonRpcError(INVALID_PARAMS, "Queue is empty")
        raw_qid = params.get("queuedSubmissionId")
        if raw_qid is None:
            idx = 0
        else:
            qid = _non_empty_str(raw_qid, "queuedSubmissionId")
            idx = next((i for i, item in enumerate(queue) if item.get("id") == qid), -1)
            if idx < 0:
                raise JsonRpcError(INVALID_PARAMS, f"Queued submission not found: {qid}")
        removed = queue.pop(idx)
        if not queue:
            self._queued_messages.pop(tid, None)
        try:
            turn_result = await self.handle_turn_start(
                {"threadId": tid, "input": copy.deepcopy(removed["input"])},
                session,
            )
        except Exception:
            restored = self._queued_messages.setdefault(tid, [])
            restored.insert(min(idx, len(restored)), removed)
            raise
        await session.notify("thread/queue/updated", {"threadId": tid, "items": copy.deepcopy(self._queued_messages.get(tid, []))})
        return {"turn": turn_result.get("turn", turn_result)}

    async def handle_turn_settings_update(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Update per-turn/thread model, effort, summary, and reviewer overrides."""
        tid = await self._require_existing_thread(params)
        turn_id = _non_empty_str(params.get("turnId"), "turnId")

        model = params.get("model")
        effort = params.get("effort")
        summary = params.get("summary")
        reviewer = params.get("approvalsReviewer")
        service_tier = params.get("serviceTier") if "serviceTier" in params else None

        model_patch: dict[str, Any] = {}
        if isinstance(model, str) and model.strip():
            model_patch["model"] = model.strip()
        if isinstance(effort, str) and effort.strip():
            model_patch["reasoning_effort"] = effort.strip()

        def _apply() -> None:
            if model_patch:
                existing = self.repository.get_conversation(tid)
                merged_sel = {**dict(getattr(existing, "model_selection", {}) or {}), **model_patch}
                self.repository.update_thread_overrides(tid, model_selection=merged_sel)
            turn_settings: dict[str, Any] = {"turnId": turn_id}
            if model is not None:
                turn_settings["model"] = model
            if effort is not None:
                turn_settings["effort"] = effort
            if summary is not None:
                turn_settings["summary"] = summary
            if reviewer is not None:
                turn_settings["approvalsReviewer"] = reviewer
            if "serviceTier" in params:
                turn_settings["serviceTier"] = service_tier
            self.repository.patch_context_snapshot(tid, {"turn_settings": turn_settings})

        await to_thread_cancel_safe(_apply)
        return {"status": "applied"}

    def _external_import_histories_path(self) -> Path:
        return self._app_server_state_dir() / "external_import_histories.json"

    def _read_external_import_histories(self) -> list[dict[str, Any]]:
        import json

        path = self._external_import_histories_path()
        if not path.is_file():
            return []
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []
        return [dict(item) for item in raw if isinstance(item, Mapping)] if isinstance(raw, list) else []

    def _append_external_import_history(self, entry: Mapping[str, Any]) -> None:
        import json

        path = self._external_import_histories_path()
        histories = self._read_external_import_histories()
        histories.append(dict(entry))
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(histories, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)

    async def handle_model_provider_list(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """List configured model providers and active default provider."""
        from backend.llm.model_runtime import ModelRuntime

        raw_cwd = params.get("cwd")
        cwd = Path(raw_cwd.strip()).expanduser() if isinstance(raw_cwd, str) and raw_cwd.strip() else self.default_workspace
        cfg = await to_thread_cancel_safe(load_config, cwd=cwd, resolve_credentials=False)
        settings = cfg.config_layer_stack.effective_config()
        runtime = await to_thread_cancel_safe(lambda: ModelRuntime(settings_snapshot=settings, cwd=cwd))
        active_provider = get_active_provider_id(settings) or str(getattr(cfg.llm, "provider", "") or "openai")

        providers_out: list[dict[str, Any]] = []
        for prov in runtime.get_providers():
            models = list(getattr(prov, "models", ()) or ())
            providers_out.append(
                {
                    "id": prov.id,
                    "name": str(getattr(prov, "name", "") or prov.id),
                    "modelsCount": len(models),
                    "defaultModel": models[0].id if models else None,
                    "configured": bool(runtime.has_configured_auth(prov.id) or getattr(prov, "base_url", "")),
                    "baseUrl": getattr(prov, "base_url", None) or None,
                }
            )
        return {"data": providers_out, "defaultProviderId": active_provider, "canChangeDefault": True}

    async def handle_model_provider_capabilities_read(
        self, params: dict[str, Any], _session: JsonRpcSession
    ) -> dict[str, Any]:
        """Read provider capabilities (webSearch / imageGeneration) from ModelRuntime."""
        from backend.llm.model_runtime import ModelRuntime

        raw_cwd = params.get("cwd")
        cwd = Path(raw_cwd.strip()).expanduser() if isinstance(raw_cwd, str) and raw_cwd.strip() else self.default_workspace
        cfg = await to_thread_cancel_safe(load_config, cwd=cwd, resolve_credentials=False)
        settings = cfg.config_layer_stack.effective_config()
        runtime = await to_thread_cancel_safe(lambda: ModelRuntime(settings_snapshot=settings, cwd=cwd))
        pid = str(params.get("providerId") or params.get("modelProvider") or "").strip() or (
            get_active_provider_id(settings) or str(getattr(cfg.llm, "provider", "") or "openai")
        )
        if runtime.get_provider(pid) is None and pid not in {"openai", "anthropic", "custom", "gcp"}:
            raise JsonRpcError(INVALID_PARAMS, f"Unknown model provider: {pid}")
        payload = runtime.provider_payload(pid) if runtime.get_provider(pid) is not None else {}
        modalities = payload.get("input_modalities") or []
        return {
            "providerId": pid,
            "imageGeneration": any("image" in str(m).lower() for m in modalities),
            "webSearch": bool(payload.get("supports_hosted_web_search") or payload.get("supports_search_tool")),
        }

    async def handle_model_provider_config_write(
        self, params: dict[str, Any], _session: JsonRpcSession
    ) -> dict[str, Any]:
        """Persist whitelisted model provider settings via _apply_config_writes safety checks."""
        from backend.llm.model_runtime import ModelRuntime

        raw_cwd = params.get("cwd")
        cwd = Path(raw_cwd.strip()).expanduser().resolve() if isinstance(raw_cwd, str) and raw_cwd.strip() else self.default_workspace
        raw_settings = params.get("settings")
        if not isinstance(raw_settings, Mapping) or not raw_settings:
            raise JsonRpcError(INVALID_PARAMS, "settings must be a non-empty object")

        cfg = await to_thread_cancel_safe(load_config, cwd=cwd, resolve_credentials=False)
        settings_map = cfg.config_layer_stack.effective_config()
        runtime = await to_thread_cancel_safe(lambda: ModelRuntime(settings_snapshot=settings_map, cwd=cwd))
        pid = str(params.get("providerId") or raw_settings.get("providerId") or "").strip() or (
            get_active_provider_id(settings_map) or str(getattr(cfg.llm, "provider", "") or "openai")
        )
        if runtime.get_provider(pid) is None and pid not in {"openai", "anthropic", "custom", "gcp"}:
            raise JsonRpcError(INVALID_PARAMS, f"Unknown model provider: {pid}")

        allowed_fields = {
            "model": "model",
            "baseUrl": "base_url",
            "base_url": "base_url",
            "reasoningEffort": "reasoning_effort",
            "reasoning_effort": "reasoning_effort",
        }
        edits: list[dict[str, Any]] = []
        prefix = f"llm.{pid}" if pid in {"openai", "anthropic", "custom", "gcp"} else f"llm.providers.{pid}"
        for key, target_key in allowed_fields.items():
            if key in raw_settings and raw_settings[key] is not None:
                val = raw_settings[key]
                if not isinstance(val, str):
                    raise JsonRpcError(INVALID_PARAMS, f"settings.{key} must be a string")
                edits.append({"keyPath": f"{prefix}.{target_key}", "value": val.strip(), "mergeStrategy": "upsert"})
        if raw_settings.get("setDefault") is True:
            edits.append({"keyPath": "llm.provider", "value": pid, "mergeStrategy": "upsert"})
        if not edits:
            raise JsonRpcError(INVALID_PARAMS, "No supported provider settings fields provided")

        write_res = await self._apply_config_writes(
            edits,
            file_path=params.get("filePath"),
            expected_version=params.get("expectedVersion"),
            reload_user_config=bool(params.get("reloadUserConfig", True)),
            cwd=cwd,
        )
        refreshed = await to_thread_cancel_safe(load_config, cwd=cwd, resolve_credentials=False)
        refreshed_rt = await to_thread_cancel_safe(
            lambda: ModelRuntime(settings_snapshot=refreshed.config_layer_stack.effective_config(), cwd=cwd)
        )
        prov = refreshed_rt.get_provider(pid)
        models = list(getattr(prov, "models", ()) or ()) if prov is not None else []
        return {
            "provider": {
                "id": pid,
                "name": str(getattr(prov, "name", "") or pid) if prov is not None else pid,
                "modelsCount": len(models),
                "defaultModel": models[0].id if models else None,
                "configured": bool(
                    (prov is not None and (refreshed_rt.has_configured_auth(pid) or getattr(prov, "base_url", "")))
                ),
                "baseUrl": getattr(prov, "base_url", None) if prov is not None else None,
            },
            "filePath": write_res["filePath"],
            "version": write_res["version"],
        }

    def _external_import_service(self) -> Any:
        from backend.services.external_agent_import import ExternalAgentImportService

        return ExternalAgentImportService(
            repository=self.repository,
            state_dir=self._app_server_state_dir() / "external_agent_import",
        )

    async def handle_external_agent_config_detect(
        self, params: dict[str, Any], _session: JsonRpcSession
    ) -> dict[str, Any]:
        """Detect external agent configs (Claude/Cursor/Codex) using ExternalAgentImportService."""
        include_home = params.get("includeHome", True)
        if not isinstance(include_home, bool):
            raise JsonRpcError(INVALID_PARAMS, "includeHome must be a boolean")
        raw_cwds = params.get("cwds")
        workspace_roots: list[str] | None = None
        if raw_cwds is not None:
            if not isinstance(raw_cwds, list) or not all(isinstance(x, str) and x.strip() for x in raw_cwds):
                raise JsonRpcError(INVALID_PARAMS, "cwds must be an array of paths")
            workspace_roots = [str(Path(x.strip()).expanduser().resolve()) for x in raw_cwds]
        max_age = params.get("maxSessionAgeDays", 30)
        max_sessions = params.get("maxSessions", 50)
        if isinstance(max_age, bool) or not isinstance(max_age, int) or max_age < 1:
            raise JsonRpcError(INVALID_PARAMS, "maxSessionAgeDays must be a positive integer")
        if isinstance(max_sessions, bool) or not isinstance(max_sessions, int) or max_sessions < 1:
            raise JsonRpcError(INVALID_PARAMS, "maxSessions must be a positive integer")
        source = params.get("source")
        provider_ids = [source.strip()] if isinstance(source, str) and source.strip() else None

        svc = self._external_import_service()
        detected = await to_thread_cancel_safe(
            lambda: svc.detect(
                workspace_roots=workspace_roots,
                provider_ids=provider_ids,
                include_home=include_home,
                max_session_age_days=max_age,
                max_sessions=max_sessions,
            )
        )
        return {
            "detectionId": detected.get("detectionId") or detected.get("detection_id"),
            "items": list(detected.get("items") or []),
            "connectors": list(detected.get("connectors") or []),
        }

    async def handle_external_agent_config_import(
        self, params: dict[str, Any], _session: JsonRpcSession
    ) -> dict[str, Any]:
        """Import detected external agent migration items or record structured migration batch."""
        import time

        detection_id = str(params.get("detectionId") or "").strip()
        raw_item_ids = params.get("itemIds")
        migration_items = params.get("migrationItems")

        if detection_id and isinstance(raw_item_ids, list) and raw_item_ids:
            svc = self._external_import_service()
            res = await to_thread_cancel_safe(
                lambda: svc.import_items(
                    detection_id,
                    [str(x) for x in raw_item_ids],
                    workspace_root=str(self.default_workspace),
                )
            )
            import_id = str(res.get("importId") or res.get("import_id") or f"imp_{uuid.uuid4().hex[:12]}")
            self._append_external_import_history(
                {
                    "importId": import_id,
                    "providerId": str(params.get("providerId") or params.get("source") or "external"),
                    "itemTypeResults": list(res.get("results") or []),
                    "recordedAtMs": int(time.time() * 1000),
                }
            )
            return {"importId": import_id}

        if not isinstance(migration_items, list) or not migration_items:
            raise JsonRpcError(INVALID_PARAMS, "migrationItems or (detectionId + itemIds) is required")
        import_id = f"imp_{uuid.uuid4().hex[:12]}"
        provider_id = str(params.get("providerId") or params.get("source") or "external").strip() or "external"
        await to_thread_cancel_safe(
            self._append_external_import_history,
            {
                "importId": import_id,
                "providerId": provider_id,
                "itemTypeResults": [
                    {
                        "itemType": str(item.get("itemType") or "config") if isinstance(item, Mapping) else "config",
                        "importedCount": 1,
                    }
                    for item in migration_items
                ],
                "recordedAtMs": int(time.time() * 1000),
            },
        )
        return {"importId": import_id}

    async def handle_external_agent_config_import_read_histories(
        self, _params: dict[str, Any], _session: JsonRpcSession
    ) -> dict[str, Any]:
        """Read external agent import histories and connector state."""
        svc = self._external_import_service()
        state = await to_thread_cancel_safe(svc.state)
        histories = await to_thread_cancel_safe(self._read_external_import_histories)
        return {
            "data": histories,
            "connectors": list(state.get("connectors") or []) if isinstance(state, Mapping) else [],
        }

    async def handle_external_agent_config_import_record_history(
        self, params: dict[str, Any], _session: JsonRpcSession
    ) -> dict[str, Any]:
        """Persist a completed external agent import history record."""
        import time

        provider_id = _non_empty_str(params.get("providerId"), "providerId")
        raw_results = params.get("itemTypeResults")
        if not isinstance(raw_results, list):
            raise JsonRpcError(INVALID_PARAMS, "itemTypeResults must be an array")
        import_id = f"imp_{uuid.uuid4().hex[:12]}"
        entry = {
            "importId": import_id,
            "providerId": provider_id,
            "itemTypeResults": copy.deepcopy(raw_results),
            "recordedAtMs": int(time.time() * 1000),
        }
        await to_thread_cancel_safe(self._append_external_import_history, entry)
        return {"importId": import_id}

    async def handle_plugin_search(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Search installed plugins and marketplace catalogs with cursor/limit pagination."""
        from backend.config import load_config_layer_stack
        from backend.plugins.manager import MarketplaceRegistry, PluginManager

        search_term = str(params.get("searchTerm") or "").strip().lower()
        scope = str(params.get("scope") or "all").strip().lower()
        if scope not in {"all", "installed", "marketplace"}:
            raise JsonRpcError(INVALID_PARAMS, f"Unsupported plugin search scope: {scope}")
        start = _parse_offset_cursor(params.get("cursor"))
        limit = _parse_page_limit(params.get("limit"), default=25, maximum=100)

        def _collect() -> list[dict[str, Any]]:
            results: list[dict[str, Any]] = []
            seen: set[str] = set()
            if scope in {"all", "installed"}:
                snap = PluginManager(workspace_root=self.default_workspace).snapshot(force_refresh=False)
                enabled_set = set(snap.enabled_plugins)
                for p in snap.plugins:
                    pid = str(p.get("id") or p.get("name") or "")
                    hay = f"{pid} {p.get('name', '')} {p.get('description', '')}".lower()
                    if search_term and search_term not in hay:
                        continue
                    if pid and pid not in seen:
                        seen.add(pid)
                        results.append(
                            {
                                "id": pid,
                                "name": str(p.get("name") or pid),
                                "description": str(p.get("description") or ""),
                                "installed": True,
                                "enabled": pid in enabled_set,
                                "source": str(p.get("source") or "local"),
                            }
                        )
            if scope in {"all", "marketplace"}:
                stack = load_config_layer_stack(cwd=self.default_workspace)
                markets = MarketplaceRegistry(
                    config_stack=stack,
                    workspace_root=self.default_workspace,
                    include_bundled=True,
                ).list()
                for m in markets:
                    mname = str(m.get("name") or m.get("id") or "")
                    for p in m.get("plugins") or []:
                        if not isinstance(p, Mapping):
                            continue
                        pid = str(p.get("id") or f"{p.get('name', '')}@{mname}")
                        hay = f"{pid} {p.get('name', '')} {p.get('description', '')} {mname}".lower()
                        if search_term and search_term not in hay:
                            continue
                        if pid and pid not in seen:
                            seen.add(pid)
                            results.append(
                                {
                                    "id": pid,
                                    "name": str(p.get("name") or pid),
                                    "description": str(p.get("description") or ""),
                                    "installed": bool(p.get("installed", False)),
                                    "marketplace": mname,
                                }
                            )
            return results

        all_items = await to_thread_cancel_safe(_collect)
        page, next_cursor = _paginate_slice(all_items, start=start, limit=limit)
        return {"data": page, "nextCursor": next_cursor}

    async def handle_plugin_reconcile(self, _params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Reconcile materialized local plugins and marketplace descriptors safely."""
        from backend.config import load_config_layer_stack
        from backend.plugins.manager import MarketplaceRegistry, PluginManager

        def _reconcile() -> tuple[dict[str, Any], dict[str, Any]]:
            pm = PluginManager(workspace_root=self.default_workspace).reconcile()
            stack = load_config_layer_stack(cwd=self.default_workspace)
            mk = MarketplaceRegistry(
                config_stack=stack,
                workspace_root=self.default_workspace,
                include_bundled=True,
            ).reconcile()
            return pm, mk

        pm_res, mk_res = await to_thread_cancel_safe(_reconcile)
        if callable(self._on_plugin_changed):
            try:
                maybe_coro = self._on_plugin_changed()
                if __import__("inspect").isawaitable(maybe_coro):
                    await maybe_coro
            except Exception:
                pass
        failed_ids = [str(err.get("id") or "") for err in (pm_res.get("errors") or []) if isinstance(err, Mapping)]
        if isinstance(mk_res, Mapping) and isinstance(mk_res.get("failed"), list):
            failed_ids.extend(str(x) for x in mk_res["failed"])
        return {
            "changedPlugins": list(mk_res.get("changed", [])) if isinstance(mk_res, Mapping) else [],
            "failedRemotePluginIds": failed_ids,
            "failedMaterializationRemotePluginIds": [],
        }

    async def handle_environment_status(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Return readiness status for 'local' or registered execution environments."""
        eid = _non_empty_str(params.get("environmentId"), "environmentId")
        if eid == "local":
            return {"status": "ready", "error": None}
        entry = self._environments.get(eid)
        if entry is None:
            return {"status": "notFound", "error": f"Environment not found: {eid}"}
        return {"status": str(entry.get("status") or "configured"), "error": entry.get("error")}

    async def handle_environment_info(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Return shell and cwd info for 'local' or a registered execution environment."""
        import os

        eid = _non_empty_str(params.get("environmentId"), "environmentId")
        if eid == "local":
            shell_path = os.environ.get("SHELL") or os.environ.get("COMSPEC") or "/bin/sh"
            return {
                "shell": {"path": shell_path, "name": Path(shell_path).name},
                "cwd": str(self.default_workspace),
            }
        entry = self._environments.get(eid)
        if entry is None:
            raise JsonRpcError(INVALID_PARAMS, f"Environment not found: {eid}")
        return {
            "shell": {"path": "/bin/sh", "name": "sh"},
            "cwd": entry.get("execServerUrl"),
        }

    async def handle_environment_add(self, params: dict[str, Any], _session: JsonRpcSession) -> dict[str, Any]:
        """Validate and register an execution environment descriptor without exposing auth secrets."""
        from urllib.parse import urlsplit

        eid = _non_empty_str(params.get("environmentId"), "environmentId")
        if eid == "local":
            raise JsonRpcError(INVALID_PARAMS, "Cannot overwrite built-in local environment")
        raw_url = _non_empty_str(params.get("execServerUrl"), "execServerUrl")
        if any(ord(ch) < 32 or ch.isspace() for ch in raw_url):
            raise JsonRpcError(INVALID_PARAMS, "execServerUrl contains invalid control or whitespace characters")
        parsed = urlsplit(raw_url)
        if parsed.scheme.lower() not in {"http", "https", "ws", "wss"} or not parsed.netloc:
            raise JsonRpcError(INVALID_PARAMS, "execServerUrl must be a valid http(s) or ws(s) URL")

        connect_timeout_ms = params.get("connectTimeoutMs")
        if connect_timeout_ms is not None and (
            isinstance(connect_timeout_ms, bool) or not isinstance(connect_timeout_ms, int) or connect_timeout_ms < 1
        ):
            raise JsonRpcError(INVALID_PARAMS, "connectTimeoutMs must be a positive integer")

        self._environments[eid] = {
            "environmentId": eid,
            "execServerUrl": raw_url,
            "connectTimeoutMs": connect_timeout_ms,
            "hasAuth": bool(params.get("authBearerToken")),
            "status": "configured",
            "error": None,
        }
        return {"environmentId": eid, "required": None}

    async def handle_windows_sandbox_readiness(
        self, _params: dict[str, Any], _session: JsonRpcSession
    ) -> dict[str, Any]:
        """Report Windows sandbox readiness status across platforms."""
        import os
        import sys

        if sys.platform != "win32":
            return {"status": "unsupported"}
        writable = os.access(self.default_workspace, os.W_OK)
        return {"status": "ready" if writable else "setupRequired"}
