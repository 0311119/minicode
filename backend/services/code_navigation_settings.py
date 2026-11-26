"""User- and host-scoped Code Navigation settings synced to editor LSP lifecycle."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.agent.markdown_scopes import get_minicode_config_home_dir
from backend.atomic_io import atomic_write_text, canonical_file_path_key, file_mutation_locks
from backend.lsp.editor import editor_language_servers
from backend.workspace.recent_projects import RecentProject, RecentProjectPersistenceError, RecentProjectStore


CODE_NAVIGATION_PREFERENCES_FILE = get_minicode_config_home_dir() / "code-navigation-preferences.json"
RECENT_PROJECTS_STORE_PATH: Path | None = None

CodeNavigationLanguageId = Literal["python", "yaml", "c", "cpp"]
CodeNavigationServerId = Literal["pyright", "yaml-language-server", "clangd"]

SUPPORTED_CODE_NAVIGATION_LANGUAGES: tuple[tuple[CodeNavigationLanguageId, str, CodeNavigationServerId, str], ...] = (
    ("python", "Python", "pyright", "Pyright"),
    ("yaml", "YAML", "yaml-language-server", "YAML Language Server"),
    ("c", "C", "clangd", "clangd"),
    ("cpp", "C++", "clangd", "clangd"),
)

SERVER_LANGUAGES: dict[CodeNavigationServerId, set[str]] = {
    "pyright": {"python"},
    "yaml-language-server": {"yaml"},
    "clangd": {"c", "cpp"},
}


class HostCodeNavigationPreferences(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    enabled: bool = True
    disabled_projects: list[str] = Field(default_factory=list)
    disabled_languages: list[str] = Field(default_factory=list)


class CodeNavigationStoreModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    hosts: dict[str, HostCodeNavigationPreferences] = Field(default_factory=dict)


class CodeNavigationProjectToggle(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    key: str = Field(min_length=1)
    enabled: bool


class CodeNavigationLanguageToggle(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    id: CodeNavigationLanguageId
    enabled: bool


class CodeNavigationUpdateRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    host_id: str = "local"
    workspace_root: str = ""
    enabled: bool | None = None
    project: CodeNavigationProjectToggle | None = None
    language: CodeNavigationLanguageToggle | None = None

    @model_validator(mode="after")
    def require_mutation(self) -> "CodeNavigationUpdateRequest":
        if self.enabled is None and self.project is None and self.language is None:
            raise ValueError("At least one setting update field must be provided.")
        return self


def _normalize_host_id(host_id: str | None) -> str:
    cleaned = str(host_id or "").strip()
    return cleaned or "local"


def _is_remote_uri(raw: str) -> bool:
    return "://" in raw or raw.startswith("file:")


def _normalize_project_key(raw: str | Path) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    if _is_remote_uri(text):
        return text.rstrip("/")
    try:
        return str(Path(text).expanduser().resolve())
    except OSError:
        return text


def _path_identity(raw: str | Path) -> str:
    text = _normalize_project_key(raw)
    if not text:
        return ""
    if _is_remote_uri(text):
        return text.rstrip("/")
    return canonical_file_path_key(text)


def _path_covers(parent_raw: str | Path, child_raw: str | Path) -> bool:
    parent_norm = _normalize_project_key(parent_raw)
    child_norm = _normalize_project_key(child_raw)
    if not parent_norm or not child_norm:
        return False
    if _is_remote_uri(parent_norm) or _is_remote_uri(child_norm):
        return child_norm == parent_norm or child_norm.startswith(parent_norm + "/")
    try:
        cand = Path(os.path.normcase(str(Path(child_norm).resolve())))
        root = Path(os.path.normcase(str(Path(parent_norm).resolve())))
        return cand == root or cand.is_relative_to(root)
    except (OSError, ValueError):
        return _path_identity(parent_norm) == _path_identity(child_norm)


def _read_store() -> CodeNavigationStoreModel:
    try:
        contents = CODE_NAVIGATION_PREFERENCES_FILE.read_text(encoding="utf-8")
    except FileNotFoundError:
        return CodeNavigationStoreModel()
    data = json.loads(contents)
    return CodeNavigationStoreModel.model_validate(data)


def _write_store(store: CodeNavigationStoreModel) -> None:
    CODE_NAVIGATION_PREFERENCES_FILE.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(
        CODE_NAVIGATION_PREFERENCES_FILE,
        json.dumps(store.model_dump(), ensure_ascii=False, indent=2) + "\n",
    )


def _saved_projects_safe() -> list[RecentProject]:
    try:
        return RecentProjectStore(RECENT_PROJECTS_STORE_PATH).list()
    except RecentProjectPersistenceError:
        return []


def _disabled_project_identities(
    host_prefs: HostCodeNavigationPreferences,
    saved_projects: list[RecentProject],
) -> tuple[set[str], list[str]]:
    identities: set[str] = set()
    roots: list[str] = []
    by_identity: dict[str, RecentProject] = {}
    for project in saved_projects:
        for folder in (project.path, *project.workspace_roots):
            ident = _path_identity(folder)
            if ident:
                by_identity[ident] = project
    for raw in host_prefs.disabled_projects:
        ident = _path_identity(raw)
        if not ident:
            continue
        identities.add(ident)
        roots.append(raw)
        project = by_identity.get(ident)
        if project is not None:
            for folder in project.workspace_roots:
                folder_ident = _path_identity(folder)
                if folder_ident:
                    identities.add(folder_ident)
                roots.append(folder)
    return identities, list(dict.fromkeys(roots))


def check_code_navigation_enabled(
    workspace_root: str | Path,
    language: str,
    *,
    host_id: str = "local",
) -> tuple[bool, str | None]:
    resolved_host = _normalize_host_id(host_id)
    with file_mutation_locks([CODE_NAVIGATION_PREFERENCES_FILE]):
        store = _read_store()
    host_prefs = store.hosts.get(resolved_host) or HostCodeNavigationPreferences()
    if not host_prefs.enabled:
        return False, "global_disabled"
    if str(language or "").strip().lower() in set(host_prefs.disabled_languages):
        return False, "language_disabled"
    root_text = _normalize_project_key(workspace_root)
    if root_text:
        saved_projects = _saved_projects_safe() if resolved_host == "local" else []
        identities, roots = _disabled_project_identities(host_prefs, saved_projects)
        if _path_identity(root_text) in identities or any(_path_covers(disabled_root, root_text) for disabled_root in roots):
            return False, "project_disabled"
    return True, None


def _build_projects_snapshot(
    host_id: str,
    workspace_root: str,
    host_prefs: HostCodeNavigationPreferences,
) -> list[dict[str, Any]]:
    disabled_idents = {_path_identity(item) for item in host_prefs.disabled_projects if _path_identity(item)}
    projects: list[dict[str, Any]] = []
    seen_idents: set[str] = set()
    current_ident = _path_identity(workspace_root)

    if host_id == "local":
        for item in _saved_projects_safe():
            key = _normalize_project_key(item.path)
            ident = _path_identity(key)
            if not ident or ident in seen_idents:
                continue
            all_idents = {ident, *(_path_identity(folder) for folder in item.workspace_roots if _path_identity(folder))}
            seen_idents.update(all_idents)
            label = item.name.strip() or Path(key).name or key
            is_disabled = bool(all_idents & disabled_idents)
            projects.append({
                "key": key,
                "label": label,
                "path": item.execution_root,
                "enabled": not is_disabled,
                "is_current": bool(current_ident and current_ident in all_idents),
                "saved": True,
            })

    current_key = _normalize_project_key(workspace_root)
    if current_key and current_ident and current_ident not in seen_idents:
        seen_idents.add(current_ident)
        projects.insert(0, {
            "key": current_key,
            "label": (current_key.rsplit("/", 1)[-1] if _is_remote_uri(current_key) else Path(current_key).name) or current_key,
            "path": current_key,
            "enabled": current_ident not in disabled_idents,
            "is_current": True,
            "saved": False,
        })

    # Retain any disabled project paths that are no longer in recent projects (Codex B02U parity)
    for raw in host_prefs.disabled_projects:
        key = _normalize_project_key(raw)
        ident = _path_identity(key)
        if not key or not ident or ident in seen_idents:
            continue
        seen_idents.add(ident)
        projects.append({
            "key": key,
            "label": (key.rsplit("/", 1)[-1] if _is_remote_uri(key) else Path(key).name) or key,
            "path": key,
            "enabled": False,
            "is_current": False,
            "saved": False,
        })

    return projects


def get_code_navigation_snapshot(*, workspace_root: str = "", host_id: str = "local") -> dict[str, Any]:
    resolved_host = _normalize_host_id(host_id)
    with file_mutation_locks([CODE_NAVIGATION_PREFERENCES_FILE]):
        store = _read_store()
    host_prefs = store.hosts.get(resolved_host) or HostCodeNavigationPreferences()
    disabled_languages = set(host_prefs.disabled_languages)
    languages = [
        {
            "id": lang_id,
            "label": label,
            "server_id": server_id,
            "server_name": server_name,
            "enabled": lang_id not in disabled_languages,
        }
        for lang_id, label, server_id, server_name in SUPPORTED_CODE_NAVIGATION_LANGUAGES
    ]
    servers = editor_language_servers.installed_servers_inventory() if resolved_host == "local" else []
    return {
        "host_id": resolved_host,
        "enabled": host_prefs.enabled,
        "projects": _build_projects_snapshot(resolved_host, workspace_root, host_prefs),
        "languages": languages,
        "servers": servers,
    }


async def update_code_navigation_settings(request: CodeNavigationUpdateRequest) -> dict[str, Any]:
    resolved_host = _normalize_host_id(request.host_id)
    project_roots_to_stop: list[str] = []
    languages_to_stop: set[str] | None = None
    stop_all = False

    with file_mutation_locks([CODE_NAVIGATION_PREFERENCES_FILE]):
        store = _read_store()
        host_prefs = store.hosts.get(resolved_host)
        updated = host_prefs.model_copy(deep=True) if host_prefs is not None else HostCodeNavigationPreferences()

        if request.enabled is not None:
            updated.enabled = request.enabled
            if not request.enabled:
                stop_all = True

        if request.project is not None:
            norm_key = _normalize_project_key(request.project.key)
            if not norm_key:
                raise ValueError("Project key cannot be empty.")
            target_ident = _path_identity(norm_key)
            related_idents = {target_ident}
            saved_project: RecentProject | None = None
            if resolved_host == "local":
                for candidate in _saved_projects_safe():
                    candidate_idents = {_path_identity(candidate.path), *(_path_identity(folder) for folder in candidate.workspace_roots)}
                    if target_ident in candidate_idents:
                        saved_project = candidate
                        related_idents.update(ident for ident in candidate_idents if ident)
                        break
            filtered = [entry for entry in updated.disabled_projects if _path_identity(entry) not in related_idents]
            if not request.project.enabled:
                filtered.append(norm_key)
                project_roots_to_stop.append(norm_key)
                if saved_project is not None:
                    project_roots_to_stop.extend(saved_project.workspace_roots)
            updated.disabled_projects = filtered

        if request.language is not None:
            lang_id = request.language.id
            filtered_langs = [entry for entry in updated.disabled_languages if entry != lang_id]
            if not request.language.enabled:
                filtered_langs.append(lang_id)
                languages_to_stop = {lang_id} if languages_to_stop is None else (*languages_to_stop, lang_id)
                languages_to_stop = set(languages_to_stop)
            updated.disabled_languages = filtered_langs

        store.hosts[resolved_host] = updated
        _write_store(store)

    if resolved_host == "local":
        if stop_all:
            await editor_language_servers.stop_matching()
        else:
            for root in list(dict.fromkeys(project_roots_to_stop)):
                await editor_language_servers.stop_matching(workspace_root=root)
            if languages_to_stop:
                await editor_language_servers.stop_matching(languages=languages_to_stop)

    return get_code_navigation_snapshot(workspace_root=request.workspace_root, host_id=resolved_host)


async def stop_installed_language_server(
    server_id: CodeNavigationServerId,
    *,
    workspace_root: str = "",
    host_id: str = "local",
) -> dict[str, Any]:
    resolved_host = _normalize_host_id(host_id)
    if resolved_host == "local":
        await editor_language_servers.stop_matching(languages=SERVER_LANGUAGES[server_id])
    return get_code_navigation_snapshot(workspace_root=workspace_root, host_id=resolved_host)
