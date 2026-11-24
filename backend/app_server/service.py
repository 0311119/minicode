"""Standalone Codex JSON-RPC 2.0 app-server request dispatcher."""
from __future__ import annotations

import asyncio
import base64
from pathlib import Path
import shutil
from typing import Any, Callable
import uuid

from backend.async_cleanup import to_thread_cancel_safe
from backend.config import load_config, load_config_layer_stack
from backend.conversations.repository import ConversationRepository
from backend.feature_flags import feature_flags_payload
from backend.hooks.discovery import discover_hook_snapshot
from backend.plugins.manager import MarketplaceRegistry, PluginManager
from backend.services.plugin_settings_service import (
    get_plugin_settings,
    list_apps_runtime_snapshot,
    remove_plugin,
)
from backend.skills.loader import SkillLoader
from backend.skills.manager import SkillManager
from backend.skills.runtime_roots import RuntimeSkillRoots
from .protocol import INVALID_PARAMS, JsonRpcError, JsonRpcSession, METHOD_NOT_FOUND
from .turn_bridge import ActiveTurn, run_thread_turn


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
    if include_turns and hasattr(summary_or_record, "transcript"):
        payload["turns"] = _transcript_to_turns(getattr(summary_or_record, "transcript", []))
    return payload


def _transcript_to_turns(transcript: list[dict[str, Any]]) -> list[dict[str, Any]]:
    turns: list[dict[str, Any]] = []
    for index, msg in enumerate(transcript or ()):
        if not isinstance(msg, dict):
            continue
        turns.append({
            "id": str(msg.get("turn_id") or msg.get("id") or f"turn-{index}"),
            "role": str(msg.get("role") or ""),
            "content": str(msg.get("content") or ""),
            "items": [{
                "id": str(msg.get("id") or f"item-{index}"),
                "type": "userMessage" if msg.get("role") == "user" else "agentMessage",
                "text": str(msg.get("content") or ""),
            }],
        })
    return turns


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
        mode = str(params.get("approvalPolicy") or params.get("permissionMode") or "confirm")
        if mode == "never":
            mode = "bypass"
        elif mode == "on-request":
            mode = "confirm"
        record = await to_thread_cancel_safe(
            self.repository.create_conversation,
            title=str(params.get("title") or "New thread"),
            workspace_root=cwd,
            execution_cwd=cwd,
            permission_mode=mode,
            model_selection={"model": str(params["model"])} if params.get("model") else None,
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
        tid = str(params.get("threadId") or "").strip()
        record = await to_thread_cancel_safe(self.repository.get_conversation, tid)
        if record is None:
            raise JsonRpcError(INVALID_PARAMS, f"Thread not found: {tid}")
        await session.notify("thread/compacted", {"threadId": tid, "turnId": f"compact_{uuid.uuid4().hex[:8]}"})
        return {}

    async def handle_turn_start(self, params: dict[str, Any], session: JsonRpcSession) -> dict[str, Any]:
        tid = str(params.get("threadId") or "").strip()
        if not tid:
            raise JsonRpcError(INVALID_PARAMS, "threadId is required")
        turn_id = f"turn_{uuid.uuid4().hex[:12]}"
        cancel_event = asyncio.Event()
        active = ActiveTurn(thread_id=tid, turn_id=turn_id, cancel_event=cancel_event)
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
        raw_input = params.get("input") or []
        active.steer_queue.append(str(raw_input))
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
