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
