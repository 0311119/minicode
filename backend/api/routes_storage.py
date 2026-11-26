"""Storage review uses the existing conversation deletion lifecycle."""
import os
from pathlib import Path
import stat

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from backend.services.storage_settings_service import app_disk_usage, measure_cleanup_bytes, review_storage
from backend.workspace import trust
from . import _state

router = APIRouter()


class StorageMeasureRequest(BaseModel):
    session_id: str = Field(..., min_length=1)
    conversation_ids: list[str] = Field(default_factory=list)
    agent_ids: list[str] | None = None


def _is_symlink_or_reparse(path: Path) -> bool:
    try:
        metadata = path.lstat()
    except OSError:
        return False
    return stat.S_ISLNK(metadata.st_mode) or (
        os.name == "nt" and bool(metadata.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    )


def _resolve_storage_workspace_root(workspace_root: str | None) -> Path | None:
    raw = str(workspace_root or "").strip()
    if not raw:
        return None
    raw_path = Path(raw).expanduser()
    if _is_symlink_or_reparse(raw_path):
        raise HTTPException(403, "Project folder is not trusted.")
    candidate = raw_path.resolve()
    if not candidate.is_dir():
        raise HTTPException(404, "Workspace folder does not exist.")
    if not trust.is_workspace_trusted(candidate):
        raise HTTPException(403, "Project folder is not trusted.")
    return candidate


@router.get("/api/settings/storage")
async def get_storage_usage(
    response: Response,
    workspace_root: str | None = Query(default=None),
):
    response.headers["Cache-Control"] = "no-store"
    target_workspace = await run_in_threadpool(_resolve_storage_workspace_root, workspace_root)
    return await run_in_threadpool(app_disk_usage, workspace_root=target_workspace)


@router.get("/api/settings/storage/review")
async def get_storage_review(response: Response, session_id: str = Query(..., min_length=1),
                             days: int = Query(90), archived_only: bool = Query(True)):
    response.headers["Cache-Control"] = "no-store"
    if days not in {30, 90, 180, 365}:
        raise HTTPException(422, "Use 30, 90, 180, or 365 days.")
    session = _state.ws_manager.get_session(session_id)
    if session is None:
        raise HTTPException(404, "Session is not connected.")
    return await run_in_threadpool(review_storage, session.conversation_repo, days=days, archived_only=archived_only)


@router.post("/api/settings/storage/measure")
async def post_storage_cleanup_measure(response: Response, body: StorageMeasureRequest):
    response.headers["Cache-Control"] = "no-store"
    session = _state.ws_manager.get_session(body.session_id)
    if session is None:
        raise HTTPException(404, "Session is not connected.")
    try:
        return await run_in_threadpool(
            measure_cleanup_bytes,
            session.conversation_repo,
            body.conversation_ids,
            agent_ids=body.agent_ids,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
