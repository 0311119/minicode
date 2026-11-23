"""Settings and lifecycle actions for host-local managed worktrees."""
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict

from backend.api import _state
from backend.services.worktree_settings_service import (
    WorktreePreferences, default_worktree_root, get_worktree_preferences,
    list_managed_worktrees, remove_managed_worktree, update_worktree_preferences,
    WorktreeCreationPreference, WorktreeRepository,
    list_worktree_repository_preferences, update_worktree_repository_preference,
)


router = APIRouter()


@router.get("/api/settings/worktrees")
def get_worktree_settings(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return {**get_worktree_preferences().model_dump(), "default_worktree_root": str(default_worktree_root())}


@router.put("/api/settings/worktrees")
def put_worktree_settings(request: WorktreePreferences, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    if "repository_preferences" in request.model_fields_set:
        raise HTTPException(400, "Use the repository preference endpoint to update repository rules")
    try:
        preferences = update_worktree_preferences(request)
    except OSError as error:
        raise HTTPException(500, f"无法保存 Worktree 偏好：{error}") from error
    return {**preferences.model_dump(), "default_worktree_root": str(default_worktree_root())}


class WorktreeRepositoryPreferenceRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    repository: WorktreeRepository
    preference: WorktreeCreationPreference | None
    cwd: str | None = None


@router.get("/api/settings/worktrees/repositories")
def get_worktree_repositories(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return {"repositories": list_worktree_repository_preferences()}


@router.put("/api/settings/worktrees/repositories")
def put_worktree_repository(request: WorktreeRepositoryPreferenceRequest, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    try:
        update_worktree_repository_preference(request.repository, request.preference, cwd=request.cwd)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    except OSError as error:
        raise HTTPException(500, f"无法保存 Worktree 仓库偏好：{error}") from error
    return {"repositories": list_worktree_repository_preferences()}


@router.get("/api/settings/worktrees/managed")
def get_managed_worktrees(response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return {"worktrees": list_managed_worktrees(ws_manager=_state.ws_manager)}


class WorktreeRemovalRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    path: str


@router.post("/api/settings/worktrees/remove")
def remove_worktree(request: WorktreeRemovalRequest) -> dict:
    try:
        return remove_managed_worktree(request.path, ws_manager=_state.ws_manager)
    except OSError as error:
        raise HTTPException(500, f"无法移除 Worktree：{error}") from error
