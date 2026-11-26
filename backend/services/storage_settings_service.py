"""Local disk usage and reviewable, complete conversation trees."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from contextlib import nullcontext
import errno
import hashlib
import json
import os
from pathlib import Path
import stat
from typing import Any

from backend.agent.runtime import SWARM_DIR, default_runtime_if_initialized
from backend.agent.swarm_store import FileSwarmStore
from backend.agent.checkpoint import validate_storage_id
from backend.config import DATA_ROOT
from backend.atomic_io import file_mutation_locks
from backend.conversations.compression import (
    compressed_history_path, is_history_path, is_history_temporary, plain_history_path,
)
from backend.services.file_disk_usage import file_disk_bytes


def storage_records() -> FileSwarmStore:
    runtime = default_runtime_if_initialized()
    return FileSwarmStore(runtime.swarm_store_path.parent if runtime is not None else SWARM_DIR)


def disk_usage(root: Path = DATA_ROOT, *, repository=None, worktree_paths=(), visualization_paths=(),
        records: FileSwarmStore | None = None, workspace_root: str | Path | None = None) -> dict[str, Any]:
    sizes = dict.fromkeys(("chats", "archived", "subagents", "unclassified", "worktrees", "visualizations", "other"), 0)
    conversations = repository.list_conversations(include_attached=True) if repository is not None else []
    conversations_by_id = {conversation.id: conversation for conversation in conversations}
    journal_categories = {}
    if records is not None:
        for conversation in conversations:
            scope = records.conversation_agent_ids(conversation.id)
            journal_categories.update((identity, "archived" if conversation.archived else "chats") for identity in scope["run_ids"])
            journal_categories.update((identity, "subagents") for identity in scope["subagent_ids"])
    for entry in sorted(root.iterdir()):
        if _is_link(entry):
            continue
        if entry.name == "conversations" and entry.is_dir():
            history_seen: set[Path] = set()
            for file in entry.iterdir():
                if file.name == ".visualization-state":
                    if not _is_link(file):
                        sizes["other"] += _disk_bytes(file)
                    continue
                if is_history_temporary(file):
                    continue
                logical = plain_history_path(file) if is_history_path(file) else file
                if is_history_path(logical):
                    if logical in history_seen:
                        continue
                    history_seen.add(logical)
                    owner = conversations_by_id.get(logical.name.partition(".")[0])
                    category = "archived" if owner is not None and owner.archived else "chats" if owner is not None else "unclassified"
                    # Publication uses this same existing file lock. Resolve
                    # representations after acquiring it: scandir may have
                    # observed plain just before a .zst publication completed.
                    with file_mutation_locks([logical]):
                        sizes[category] += sum(_disk_bytes(actual) for actual in (logical, compressed_history_path(logical))
                            if actual.exists() and not _is_link(actual))
                    continue
                if _is_link(file):
                    continue
                owner = conversations_by_id.get(file.name.partition(".")[0])
                category = "archived" if owner is not None and owner.archived else "chats" if owner is not None else "unclassified"
                sizes[category] += _disk_bytes(file)
        elif entry.name == "sidechains" and entry.is_dir():
            for journal in entry.iterdir():
                if not _is_link(journal):
                    sizes[journal_categories.get(journal.name, "other")] += _disk_bytes(journal)
        else:
            category = entry.name if entry.name in {"worktrees", "visualizations"} else "other"
            sizes[category] += _disk_bytes(entry)
    root_bytes = sum(sizes.values())
    for path in worktree_paths:
        worktree = Path(path)
        if not worktree.is_relative_to(root) and not _is_link(worktree):
            sizes["worktrees"] += _disk_bytes(worktree)
    seen = []
    for visualization in sorted(set(map(Path, visualization_paths)), key=lambda path: len(path.parts)):
        if visualization.is_relative_to(root) or any(visualization.is_relative_to(parent) for parent in seen):
            continue
        if not _is_link(visualization):
            sizes["visualizations"] += _disk_bytes(visualization)
            seen.append(visualization)
    resolved_workspace: str | None = None
    workspace_bytes: int | None = None
    if workspace_root is not None and str(workspace_root).strip():
        raw_workspace = Path(workspace_root).expanduser()
        if not _is_link(raw_workspace):
            candidate_workspace = raw_workspace.resolve()
            if candidate_workspace.is_dir():
                resolved_workspace = str(candidate_workspace)
                workspace_bytes = _disk_bytes(candidate_workspace)
    categories = [{"name": name, "bytes": size} for name, size in sizes.items()]
    payload: dict[str, Any] = {
        "path": str(root),
        "root_bytes": root_bytes,
        "total_bytes": sum(item["bytes"] for item in categories),
        "workspace_root": resolved_workspace,
        "categories": categories,
    }
    if workspace_bytes is not None:
        payload["workspace_bytes"] = workspace_bytes
    return payload


def app_disk_usage(workspace_root: str | Path | None = None) -> dict[str, Any]:
    from backend.conversations.repository import ConversationRepository
    from backend.services.worktree_settings_service import list_managed_worktrees
    from backend.workspace.state import get_explicit_active_workspace_root
    repository = ConversationRepository()
    from backend.config_helpers import STATE_ROOT
    from backend.workspace.executor_paths import ExecutorPath

    target_workspace: Path | None = None
    if workspace_root is not None and str(workspace_root).strip():
        raw_candidate = Path(workspace_root).expanduser()
        if not _is_link(raw_candidate):
            candidate = raw_candidate.resolve()
            if candidate.is_dir():
                target_workspace = candidate
    else:
        active = get_explicit_active_workspace_root()
        if active is not None and active.is_dir():
            target_workspace = active

    visualization_paths = [STATE_ROOT / "visualizations"]
    visualization_paths.extend(Path(ExecutorPath.parse(conversation.visualization_directory_uri).native)
        for conversation in repository.list_conversations(include_attached=True) if conversation.visualization_directory_uri)
    with storage_records() as records:
        return disk_usage(root=DATA_ROOT, repository=repository, records=records,
            worktree_paths=[record["path"] for record in list_managed_worktrees(repository=repository)],
            visualization_paths=visualization_paths,
            workspace_root=target_workspace)


def _disk_bytes(path: Path) -> int:
    if _is_link(path):
        return 0
    if path.is_file():
        try:
            return file_disk_bytes(path)
        except (FileNotFoundError, PermissionError):
            return 0
    size = 0
    def walk_error(error):
        if error.errno not in {errno.ENOENT, errno.EACCES, errno.EPERM}:
            raise error

    for current, directories, files in os.walk(path, followlinks=False, onerror=walk_error):
        directories[:] = [name for name in directories if not _is_link(Path(current, name))]
        for name in files:
            file = Path(current, name)
            if not _is_link(file):
                try:
                    size += file_disk_bytes(file)
                except (FileNotFoundError, PermissionError):
                    continue
    return size


def _is_link(path: Path) -> bool:
    try:
        metadata = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(metadata.st_mode) or (os.name == "nt" and bool(metadata.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT))


def _tree_activity(repo, store: FileSwarmStore) -> dict[str, dict[str, Any]]:
    runs = {run["run_id"]: run for run in store.list_agent_runs()}
    children = {child["subagent_id"]: child for child in store.list_subagents()}
    results = {}
    fields = ("status", "started_at", "accepted_at", "completed_at", "last_progress_at", "iteration", "tool_count", "checkpoint_id", "mailbox_epoch")
    for conversation in repo.list_conversations():
        if conversation.thread_source in {"unknown", "cloud_threads.create", "subagent"}:
            continue
        scope = store.conversation_agent_ids(conversation.id)
        if any(run_id not in runs for run_id in scope["run_ids"]) or any(child_id not in children for child_id in scope["subagent_ids"]):
            continue  # The durable inventory changed between reads; this is not a complete reviewable tree.
        run_records = [runs[run_id] for run_id in scope["run_ids"]]
        child_records = [children[child_id] for child_id in scope["subagent_ids"]]
        activity = [*run_records, *child_records]
        activity_times = [max(record.get(field) or 0 for field in ("started_at", "accepted_at", "completed_at", "last_progress_at")) for record in activity]
        if any(updated <= 0 for updated in activity_times):
            continue
        last_updated = max([datetime.fromisoformat(conversation.updated_at).timestamp() * 1000,
                            *activity_times])
        def snapshot_record(record, identity):
            return {"id": record[identity], **{field: record.get(field) for field in fields},
                    "record_hash": hashlib.sha256(json.dumps(record, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()}
        snapshot = {"revision": conversation.revision, "updated_at": conversation.updated_at,
                    "archived": conversation.archived,
                    "runs": [snapshot_record(run, "run_id") for run in sorted(run_records, key=lambda item: item["run_id"])],
                    "subagents": [snapshot_record(child, "subagent_id") for child in sorted(child_records, key=lambda item: item["subagent_id"])]}
        results[conversation.id] = {"id": conversation.id, "title": conversation.title,
            "updated_at": datetime.fromtimestamp(last_updated / 1000, UTC).isoformat(),
            "archived": conversation.archived, "subagent_count": len(child_records),
            "running": any(record["status"] in {"pending", "running"} or record.get("cleanup_pending") for record in activity),
            "agent_ids": [*scope["run_ids"], *scope["subagent_ids"]],
            "snapshot": snapshot}
    return results


def _conversation_files_bytes(repo, conversation_id: str) -> int:
    safe_id = validate_storage_id(conversation_id, field_name="conversation_id")
    # Use the same conversation filename ownership as disk_usage. Count both
    # physical history representations under their publication lock, never the
    # decompressed content or a share of the global SQLite file.
    paths = {plain_history_path(path) if is_history_path(path) else path
             for path in repo.storage_root.glob(f"{safe_id}.*")
             if path.is_file() and not is_history_temporary(path) and not _is_link(path)}
    size = 0
    for path in paths:
        if is_history_path(path):
            with file_mutation_locks([path]):
                size += sum(file_disk_bytes(actual) for actual in (path, compressed_history_path(path))
                            if actual.exists() and not _is_link(actual))
        else:
            size += file_disk_bytes(path)
    return size


def _agent_journals_bytes(store: FileSwarmStore, agent_ids: set[str]) -> int:
    journal_root = store.root.parent / "sidechains"
    size = 0
    for agent_id in agent_ids:
        journal = journal_root / validate_storage_id(agent_id, field_name="agent_id")
        if journal.exists() and not _is_link(journal):
            size += _disk_bytes(journal)
    return size


def _tree_storage_bytes(repo, tree: dict[str, Any], store: FileSwarmStore) -> int:
    return _conversation_files_bytes(repo, tree["id"]) + _agent_journals_bytes(store, set(tree["agent_ids"]))


def measure_cleanup_bytes(
    repo,
    conversation_ids: list[str],
    *,
    agent_ids: list[str] | None = None,
    store: FileSwarmStore | None = None,
) -> dict[str, Any]:
    unique_cids = list(dict.fromkeys(validate_storage_id(cid, field_name="conversation_id") for cid in conversation_ids))
    resolved_agents = {validate_storage_id(aid, field_name="agent_id") for aid in (agent_ids or ())}
    with nullcontext(store) if store is not None else storage_records() as records:
        for cid in unique_cids:
            scope = records.conversation_agent_ids(cid)
            resolved_agents.update(validate_storage_id(aid, field_name="agent_id") for aid in (*scope["run_ids"], *scope["subagent_ids"]))
        total_bytes = sum(_conversation_files_bytes(repo, cid) for cid in unique_cids) + _agent_journals_bytes(records, resolved_agents)
    return {
        "bytes": total_bytes,
        "conversation_ids": unique_cids,
        "agent_ids": sorted(resolved_agents),
    }


def review_storage(repo, *, days: int, archived_only: bool, store: FileSwarmStore | None = None, now: datetime | None = None) -> dict[str, Any]:
    cutoff = (now or datetime.now(UTC)) - timedelta(days=days)
    with nullcontext(store) if store is not None else storage_records() as records:
        trees = _tree_activity(repo, records)
        inventory = [{**{key: value for key, value in tree.items() if key not in {"agent_ids", "running"}},
                      "bytes": _tree_storage_bytes(repo, tree, records)} for tree in trees.values() if not tree["running"]]
    inventory.sort(key=lambda tree: (tree["updated_at"], tree["id"]))
    candidates = [tree for tree in inventory if (not archived_only or tree["archived"])
                  and datetime.fromisoformat(tree["updated_at"]) < cutoff]
    return {"cutoff": cutoff.isoformat(), "days": days, "archived_only": archived_only, "chats": candidates, "inventory": inventory}


def storage_review_changed(repo, conversation_id: str, snapshot: dict[str, Any], *, store: FileSwarmStore | None = None) -> bool:
    with nullcontext(store) if store is not None else storage_records() as records:
        tree = _tree_activity(repo, records).get(conversation_id)
    return tree is None or tree["running"] or tree["snapshot"] != snapshot
