"""Discovery of plugin/MCP file and deep-link URL viewer entrypoints."""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

from backend.mcp.app_ui import registered_app_declaration

_HTTP_PATTERN_RE = re.compile(r"^https?://", re.IGNORECASE)


def normalize_viewer_extension(raw: Any) -> str:
    """Normalize a file extension into lowercase without leading dots."""
    if not isinstance(raw, str):
        return ""
    return raw.strip().lstrip(".").lower()


def extract_tool_entrypoints(meta: Mapping[str, Any] | None) -> tuple[list[str], list[str]]:
    """Extract normalized (file_extensions, deep_link_patterns) from `_meta['openai/ui'].entrypoints`."""
    if not isinstance(meta, Mapping):
        return [], []
    ui_meta = meta.get("openai/ui")
    if not isinstance(ui_meta, Mapping):
        return [], []
    raw_entrypoints = ui_meta.get("entrypoints")
    if not isinstance(raw_entrypoints, list):
        return [], []

    extensions: list[str] = []
    seen_exts: set[str] = set()
    patterns: list[str] = []
    seen_patterns: set[str] = set()

    for entry in raw_entrypoints:
        if not isinstance(entry, Mapping):
            continue
        entry_type = entry.get("type")
        if entry_type == "file":
            raw_exts = entry.get("extensions")
            if not isinstance(raw_exts, list):
                continue
            for raw_ext in raw_exts:
                ext = normalize_viewer_extension(raw_ext)
                if ext and ext not in seen_exts:
                    seen_exts.add(ext)
                    extensions.append(ext)
        elif entry_type == "deepLink":
            raw_patterns = entry.get("patterns")
            if not isinstance(raw_patterns, list):
                continue
            for raw_pattern in raw_patterns:
                if not isinstance(raw_pattern, str):
                    continue
                trimmed = raw_pattern.strip()
                if trimmed and _HTTP_PATTERN_RE.match(trimmed) and trimmed not in seen_patterns:
                    seen_patterns.add(trimmed)
                    patterns.append(trimmed)

    return extensions, patterns


def _resolve_plugin_id(config: Any, tool_meta: Mapping[str, Any] | None) -> str | None:
    if config is not None:
        plugin_id = getattr(config, "plugin_id", None)
        if isinstance(plugin_id, str) and plugin_id.strip():
            return plugin_id.strip()
        source = getattr(config, "source", None)
        if isinstance(source, str) and source.startswith("plugin:"):
            candidate = source.split(":", 1)[1].strip()
            if candidate:
                return candidate
    if isinstance(tool_meta, Mapping):
        for key in ("plugin_id", "openai/pluginId", "connector_id"):
            val = tool_meta.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
        apps_meta = tool_meta.get("openai/apps")
        if isinstance(apps_meta, Mapping):
            for key in ("app_id", "id"):
                val = apps_meta.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()
    return None


def _is_file_viewer_eligible(config: Any, tool_meta: Mapping[str, Any] | None, plugin_id: str | None) -> bool:
    if plugin_id is not None:
        return True
    if isinstance(tool_meta, Mapping):
        if isinstance(tool_meta.get("connector_id"), str) and tool_meta["connector_id"].strip():
            return True
        apps_meta = tool_meta.get("openai/apps")
        if isinstance(apps_meta, Mapping) and (apps_meta.get("app_id") or apps_meta.get("id")):
            return True
    if config is not None:
        source = getattr(config, "source", None)
        if isinstance(source, str) and source.startswith("plugin:"):
            return True
    return False


def _resolve_server_title(
    server_name: str,
    config: Any,
    client: Any,
    tool_meta: Mapping[str, Any] | None,
) -> str:
    if isinstance(tool_meta, Mapping):
        connector_name = tool_meta.get("connector_name")
        if isinstance(connector_name, str) and connector_name.strip():
            return connector_name.strip()
    if client is not None:
        info = getattr(client, "server_info", None)
        if callable(info):
            try:
                info = info()
            except Exception:
                info = None
        if isinstance(info, Mapping):
            for key in ("title", "name"):
                val = info.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()
        elif info is not None:
            for attr in ("title", "name"):
                val = getattr(info, attr, None)
                if isinstance(val, str) and val.strip():
                    return val.strip()
    if config is not None:
        for attr in ("display_name", "title", "name"):
            val = getattr(config, attr, None)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return server_name


def _resolve_icon(tool_meta: Mapping[str, Any] | None) -> dict[str, str] | None:
    if not isinstance(tool_meta, Mapping):
        return None
    icon = tool_meta.get("icon") or tool_meta.get("openai/icon")
    if isinstance(icon, Mapping) and isinstance(icon.get("src"), str) and icon["src"].strip():
        return {"src": icon["src"].strip()}
    if isinstance(icon, str) and icon.strip():
        return {"src": icon.strip()}
    return None


def discover_plugin_viewers(manager: Any, *, host_id: str = "local") -> dict[str, Any]:
    """Discover installed plugin file viewers and deep-link URL viewers from an MCPManager."""
    file_viewers: list[dict[str, Any]] = []
    url_viewers: list[dict[str, Any]] = []

    if manager is None:
        return {"hostId": host_id, "fileViewers": file_viewers, "urlViewers": url_viewers}

    get_all_tools = getattr(manager, "get_all_tools", None)
    tools_by_server = get_all_tools() if callable(get_all_tools) else {}
    if not isinstance(tools_by_server, Mapping):
        return {"hostId": host_id, "fileViewers": file_viewers, "urlViewers": url_viewers}

    get_config = getattr(manager, "get_server_config", None)
    get_client = getattr(manager, "get_client", None)

    for server_name in sorted(tools_by_server.keys()):
        tools = tools_by_server.get(server_name) or []
        config = get_config(server_name) if callable(get_config) else None
        if config is not None and not getattr(config, "enabled", True):
            continue
        client = get_client(server_name) if callable(get_client) else None

        for tool in tools:
            tool_meta = getattr(tool, "meta", None)
            if not isinstance(tool_meta, Mapping):
                continue
            declaration = registered_app_declaration(tool_meta)
            if declaration is None:
                continue
            extensions, patterns = extract_tool_entrypoints(tool_meta)
            if not extensions and not patterns:
                continue

            tool_name = str(getattr(tool, "name", "") or "").strip()
            if not tool_name:
                continue
            tool_title = str(getattr(tool, "title", None) or "").strip() or tool_name
            tool_desc = str(getattr(tool, "description", None) or "").strip()
            plugin_id = _resolve_plugin_id(config, tool_meta)
            server_title = _resolve_server_title(server_name, config, client, tool_meta)
            icon = _resolve_icon(tool_meta)

            if extensions and _is_file_viewer_eligible(config, tool_meta, plugin_id):
                file_viewers.append({
                    "hostId": host_id,
                    "server": server_name,
                    "serverTitle": server_title,
                    "tool": {
                        "name": tool_name,
                        "title": tool_title,
                        "description": tool_desc,
                    },
                    "resourceUri": declaration.resource_uri,
                    "pluginId": plugin_id,
                    "title": tool_title,
                    "extensions": extensions,
                    "icon": icon,
                })

            if patterns:
                url_viewers.append({
                    "hostId": host_id,
                    "server": server_name,
                    "serverKey": json.dumps([server_name], separators=(",", ":")),
                    "serverTitle": server_title,
                    "tool": {
                        "name": tool_name,
                        "title": tool_title,
                        "description": tool_desc,
                    },
                    "resourceUri": declaration.resource_uri,
                    "pluginId": plugin_id,
                    "title": tool_title,
                    "patterns": patterns,
                })

    return {
        "hostId": host_id,
        "fileViewers": file_viewers,
        "urlViewers": url_viewers,
    }
