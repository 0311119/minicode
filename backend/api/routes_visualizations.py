"""Ordinary HTML visualization reads and display-thread state."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from backend.async_cleanup import to_thread_cancel_safe
from backend.conversations.repository import ConversationLifecycleBusyError
from backend.conversations.visualization_state import VisualizationStateStore, is_absolute_visualization_path
from backend.environments.errors import ExecutorError
from backend.services.visualization_service import InvalidVisualizationRequest, read_visualization

from . import _state


router = APIRouter(prefix="/api/visualizations")


class VisualizationOwner(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    thread_id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")


class VisualizationRead(VisualizationOwner):
    path: str = Field(min_length=1)
    turn_id: str | None = Field(default=None, min_length=1)
    environment_id: str | None = Field(default=None, min_length=1)


class VisualizationIdentity(VisualizationOwner):
    # Display host identity is supplied by the receiving renderer's host
    # context. It partitions UI state and grants no filesystem authority.
    host_id: str = Field(default="local", min_length=1)
    path: str = Field(min_length=1)


class VisualizationSave(VisualizationIdentity):
    state: Any


def _session_lifetime(session_id: str):
    session = _state.ws_manager.get_session(session_id)
    if session is None or not session.is_connected:
        raise HTTPException(404, "The original visualization session is not connected")
    generation = session.connection_generation
    repository = session.conversation_repo

    def assert_current():
        if (_state.ws_manager.get_session(session_id) is not session or not session.is_connected
                or session.connection_generation != generation or session.conversation_repo is not repository):
            raise HTTPException(409, "The original visualization session is no longer current")

    return session, assert_current


@router.post("/read")
async def read(request: VisualizationRead, response: Response, session_id: str = Query(..., min_length=1)):
    session, assert_current = _session_lifetime(session_id)
    response.headers["Cache-Control"] = "no-store"
    try:
        result = await read_visualization(session, **request.model_dump(), assert_current=assert_current)
        assert_current()
        return result
    except ConversationLifecycleBusyError as error:
        raise HTTPException(409, str(error)) from error
    except InvalidVisualizationRequest as error:
        raise HTTPException(422, str(error)) from error
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    except (OSError, ExecutorError) as error:
        raise HTTPException(502, str(error)) from error


async def _state_operation(request: VisualizationOwner, session_id: str, operation):
    session, assert_current = _session_lifetime(session_id)
    repository = session.conversation_repo

    def apply():
        with repository.conversation_lifecycle_shared(request.thread_id):
            assert_current()
            if repository.get_conversation_summary(request.thread_id) is None:
                raise HTTPException(404, "The display visualization thread does not exist")
            result = operation(VisualizationStateStore(repository))
            assert_current()
            return result

    try:
        return await to_thread_cancel_safe(apply)
    except ConversationLifecycleBusyError as error:
        raise HTTPException(409, str(error)) from error


def _absolute_identity(request: VisualizationIdentity) -> None:
    if not is_absolute_visualization_path(request.path):
        raise HTTPException(422, "The visualization state identity requires an absolute path")


@router.post("/state/load")
async def load_state(request: VisualizationIdentity, response: Response, session_id: str = Query(..., min_length=1)):
    _absolute_identity(request)
    response.headers["Cache-Control"] = "no-store"
    return await _state_operation(request, session_id, lambda store: {
        "state": store.load(request.host_id, request.thread_id, request.path)})


@router.post("/state/save")
async def save_state(request: VisualizationSave, response: Response, session_id: str = Query(..., min_length=1)):
    _absolute_identity(request)
    response.headers["Cache-Control"] = "no-store"
    return await _state_operation(request, session_id, lambda store: store.save(
        request.host_id, request.thread_id, request.path, request.state))


@router.post("/state/interaction")
async def save_interaction(request: VisualizationSave, response: Response, session_id: str = Query(..., min_length=1)):
    _absolute_identity(request)
    response.headers["Cache-Control"] = "no-store"
    return await _state_operation(request, session_id, lambda store: store.save(
        request.host_id, request.thread_id, request.path, request.state, interaction=True))


class VisualizationStateOwner(VisualizationOwner):
    host_id: str = Field(default="local", min_length=1)


@router.post("/state/records")
async def state_records(request: VisualizationStateOwner, response: Response, session_id: str = Query(..., min_length=1)):
    response.headers["Cache-Control"] = "no-store"
    return await _state_operation(request, session_id, lambda store: store.records(request.host_id, request.thread_id))
