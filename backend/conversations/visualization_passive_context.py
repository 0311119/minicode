"""Native visualization context for a direct submission or queued replay."""
from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import shutil
import subprocess
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, ValidationError

from backend.conversations.untrusted_app_input import normalize_untrusted_app_fields
from backend.conversations.visualization_state import VisualizationStateStore, _json_text
from backend.llm.base import LLMMessage, ToolCallEvent
from backend.runtime_env import sanitized_subprocess_env


class _PassiveCall(BaseModel):
    model_config = ConfigDict(strict=True)
    type: Literal["function_call"]
    name: Literal["untrusted_input"]
    call_id: str
    arguments: Literal["{}"]


class _PassiveText(BaseModel):
    model_config = ConfigDict(strict=True)
    type: Literal["input_text"]
    text: str


class _PassiveImage(BaseModel):
    model_config = ConfigDict(strict=True)
    type: Literal["input_image"]
    image_url: str


class _PassiveOutput(BaseModel):
    model_config = ConfigDict(strict=True)
    type: Literal["function_call_output"]
    call_id: str
    output: list[_PassiveText | _PassiveImage]


class _PassiveContext(BaseModel):
    model_config = ConfigDict(strict=True)
    key: str
    items: list[_PassiveCall | _PassiveOutput]


def normalize_turn_context(data: dict[str, Any]) -> dict[str, Any]:
    """Keep submission context separate from the user's presentation metadata."""
    result = {}
    if "execution_host_id" in data:
        host_id = data["execution_host_id"]
        if not isinstance(host_id, str) or not host_id:
            raise ValueError("execution_host_id must be a non-empty string")
        result["execution_host_id"] = host_id
    if data.get("passive_context") is not None:
        try:
            result["passive_context"] = _PassiveContext.model_validate(data["passive_context"]).model_dump()
        except ValidationError as error:
            raise ValueError("Invalid visualization passive context") from error
    result.update(normalize_untrusted_app_fields(data))
    return result


def _project_submission_context(payload: dict[str, Any]) -> Any:
    node = os.environ.get("MINICODE_EDITOR_NODE") or shutil.which("node")
    if node is None:
        raise RuntimeError("The configured Node runtime is unavailable for visualization context")
    completed = subprocess.run([node, str(Path(__file__).with_name("visualization_projection_cli.mjs"))],
        input=_json_text(payload), text=True, encoding="utf-8", capture_output=True, check=True,
        env=sanitized_subprocess_env({"ELECTRON_RUN_AS_NODE": "1"}))
    return json.loads(completed.stdout)


def build_untrusted_app_turn_input(data: dict[str, Any], *, prompt: str) -> dict[str, Any] | None:
    """Use the same JS JSON, byte ranges and app projection as native main."""
    if data.get("untrusted_app_message") is None and not data.get("mcp_app_model_context_attachments"):
        return None
    return _project_submission_context({"kind": "app_input", "prompt": prompt,
        "message": data.get("untrusted_app_message"),
        "attachments": data.get("mcp_app_model_context_attachments", [])})


def read_visualization_passive_context(repository, *, host_id: str, thread_id: str,
        attachments: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    """Queued submit reads this owner now, rather than replaying an old payload."""
    with repository.conversation_lifecycle(thread_id):
        if repository.get_conversation_summary(thread_id) is None:
            raise ValueError("The visualization display thread no longer exists")
        records = VisualizationStateStore(repository).records(host_id, thread_id)
    if not any(records.values()):
        return None
    payload = {"records": records, "display": {"hostId": host_id, "threadId": thread_id},
        "attachments": attachments}
    projected = _project_submission_context(payload)
    return normalize_turn_context({"passive_context": projected}).get("passive_context")


def passive_context_messages(context: dict[str, Any]) -> list[LLMMessage]:
    """Retain the paired raw items in the existing history/provider channels."""
    messages = []
    for item in context["items"]:
        if item["type"] == "function_call":
            messages.append(LLMMessage(role="assistant", tool_calls=[ToolCallEvent(
                id=item["call_id"], name=item["name"], arguments={},
                native_type="function_call", native_name=item["name"])],
                provider_items=[deepcopy(item)], private_model_only=True,
                content_kind="visualization.passive_context"))
        else:
            messages.append(LLMMessage(role="tool", name="untrusted_input", tool_call_id=item["call_id"],
                content="\n".join(part["text"] for part in item["output"] if part["type"] == "input_text"),
                native_tool_output=deepcopy(item["output"]), private_model_only=True,
                content_kind="visualization.passive_context"))
    return messages
