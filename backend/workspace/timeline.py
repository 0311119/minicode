from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import logging
from pathlib import Path
import re
import threading
from typing import Any
import uuid

from fastapi import HTTPException

from backend.atomic_io import atomic_write_bytes

logger = logging.getLogger(__name__)

MAX_SNAPSHOT_BYTES = 512 * 1024
MAX_SNAPSHOTS_PER_FILE = 30
_SNAPSHOT_ID_RE = re.compile(r"^[0-9]{10,16}_[0-9a-fA-F]{8,16}$")
_TIMELINE_LOCK = threading.Lock()


def validate_snapshot_id(snapshot_id: str) -> str:
    candidate = snapshot_id.strip()
    if not _SNAPSHOT_ID_RE.match(candidate):
        raise HTTPException(status_code=422, detail="无效的时间线快照 ID。")
    return candidate


def _timeline_bucket_dir(
    workspace_root: Path,
    relative_path: str,
    base_dir: Path | None = None,
) -> Path:
    if base_dir is None:
        from backend.config import DATA_ROOT

        base = DATA_ROOT / "file_timeline"
    else:
        base = base_dir
    ws_key = hashlib.sha256(str(workspace_root.resolve()).encode("utf-8")).hexdigest()[:24]
    normalized_rel = relative_path.replace("\\", "/").lstrip("./")
    file_key = hashlib.sha256(normalized_rel.encode("utf-8")).hexdigest()[:24]
    return base / ws_key / file_key


def _read_index(index_path: Path) -> list[dict[str, Any]]:
    if not index_path.is_file():
        return []
    try:
        data = json.loads(index_path.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return [item for item in data if isinstance(item, dict) and isinstance(item.get("id"), str)]
    except Exception:
        return []
    return []


def record_file_snapshot(
    workspace_root: Path,
    relative_path: str,
    content: str,
    *,
    source: str = "save",
    base_dir: Path | None = None,
) -> dict[str, Any] | None:
    try:
        raw_bytes = content.encode("utf-8")
        if len(raw_bytes) > MAX_SNAPSHOT_BYTES:
            return None
        sha256 = hashlib.sha256(raw_bytes).hexdigest()
        bucket = _timeline_bucket_dir(workspace_root, relative_path, base_dir=base_dir)
        index_path = bucket / "index.json"

        with _TIMELINE_LOCK:
            bucket.mkdir(parents=True, exist_ok=True)
            entries = _read_index(index_path)
            if entries and entries[0].get("sha256") == sha256:
                return entries[0]

            ts_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
            snapshot_id = f"{ts_ms}_{uuid.uuid4().hex[:8]}"
            atomic_write_bytes(bucket / f"{snapshot_id}.txt", raw_bytes)

            entry = {
                "id": snapshot_id,
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "size_bytes": len(raw_bytes),
                "sha256": sha256,
                "source": source,
            }
            entries.insert(0, entry)
            stale = entries[MAX_SNAPSHOTS_PER_FILE:]
            entries = entries[:MAX_SNAPSHOTS_PER_FILE]
            for old in stale:
                old_id = old.get("id")
                if isinstance(old_id, str) and _SNAPSHOT_ID_RE.match(old_id):
                    (bucket / f"{old_id}.txt").unlink(missing_ok=True)

            atomic_write_bytes(index_path, json.dumps(entries, ensure_ascii=False).encode("utf-8"))
            return entry
    except Exception as exc:
        logger.debug("Failed to record timeline snapshot for %s: %s", relative_path, exc)
        return None


def list_file_snapshots(
    workspace_root: Path,
    relative_path: str,
    *,
    base_dir: Path | None = None,
) -> list[dict[str, Any]]:
    bucket = _timeline_bucket_dir(workspace_root, relative_path, base_dir=base_dir)
    index_path = bucket / "index.json"
    with _TIMELINE_LOCK:
        return _read_index(index_path)


def read_file_snapshot(
    workspace_root: Path,
    relative_path: str,
    snapshot_id: str,
    *,
    base_dir: Path | None = None,
) -> dict[str, Any] | None:
    safe_id = validate_snapshot_id(snapshot_id)
    bucket = _timeline_bucket_dir(workspace_root, relative_path, base_dir=base_dir)
    with _TIMELINE_LOCK:
        entries = _read_index(bucket / "index.json")
        entry = next((item for item in entries if item.get("id") == safe_id), None)
        if entry is None:
            return None
        snapshot_file = bucket / f"{safe_id}.txt"
        if not snapshot_file.is_file():
            return None
        content = snapshot_file.read_text(encoding="utf-8", errors="replace")
        return {**entry, "content": content}
