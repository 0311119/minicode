"""SDK terminal events retain their meaning through RPC and persisted history."""
from copy import deepcopy
import asyncio

import pytest

from backend.agent.message import AgentEvent
from backend.app_server.service import AppServerService
from backend.app_server.turn_bridge import ActiveTurn, run_thread_turn
from backend.config import AppConfig, LLMSettings
from backend.conversations.repository import ConversationRepository
from backend.tools.registry import ToolRegistry


@pytest.mark.asyncio
@pytest.mark.parametrize("recoverable,done_status,expected_status,error", [
    (True, "completed", "completed", None),
    (False, "completed", "failed", "provider detail"),
    (True, "failed", "failed", "provider detail"),
    (False, "failed", "failed", "provider detail"),
    (True, "partial", "failed", "provider detail"),
    (False, "partial", "failed", "provider detail"),
    (True, "cancelled", "interrupted", None),
    (False, "cancelled", "interrupted", None),
    (True, "task_cancel", "interrupted", None),
    (False, "task_cancel", "interrupted", None),
    (True, "cancel_event", "interrupted", None),
])
async def test_sdk_error_outcomes_match_live_and_reloaded_rpc(
    tmp_path, monkeypatch, recoverable, done_status, expected_status, error,
):
    class SDK:
        closed = False

        async def query(self, prompt, **kwargs):
            yield AgentEvent.error("provider detail", recoverable=recoverable)
            yield AgentEvent.agent_message_delta("Preserved answer", item_id="reply")
            if done_status == "task_cancel":
                raise asyncio.CancelledError()
            if done_status == "cancel_event":
                active.cancel_event.set()
                return
            yield AgentEvent.done(status=done_status, reason="api_error" if done_status == "failed" else "")

        async def aclose(self):
            self.closed = True

    class RPC:
        def __init__(self):
            self.events = []

        async def notify(self, method, params):
            self.events.append((method, deepcopy(params)))

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    repository = ConversationRepository(base_dir=tmp_path / "repository")
    service = AppServerService(repository=repository, default_workspace=workspace, llm_factory=lambda _: object())
    rpc, sdk = RPC(), SDK()
    config = AppConfig(llm=LLMSettings(api_key=""))
    monkeypatch.setattr("backend.config.load_config", lambda **_: config)
    monkeypatch.setattr("backend.sdk.create_session", lambda **_: sdk)
    monkeypatch.setattr("backend.services.tool_registry_factory.build_tool_registry", lambda *_, **__: ToolRegistry())
    tid = (await service.handle_thread_start({"cwd": str(workspace)}, rpc))["thread"]["id"]
    active = ActiveTurn(tid, "turn-outcome", asyncio.Event())
    await run_thread_turn(session=rpc, service=service, thread_id=tid, turn_id="turn-outcome",
        params={"input": [{"type": "text", "text": "Check outcome"}]},
        active_turn=active)
    notifications = [params for method, params in rpc.events if method == "error"]
    assert len(notifications) == 1
    assert notifications[0]["willRetry"] is recoverable
    assert notifications[0]["error"]["message"] == "provider detail"
    finished = [params["turn"] for method, params in rpc.events if method == "turn/completed"]
    assert len(finished) == 1
    assert sdk.closed
    restored = (await service.handle_thread_read({"threadId": tid, "includeTurns": True}, rpc))["thread"]["turns"]
    for turn in (finished[0], restored[0]):
        assert turn["status"] == expected_status
        assert (turn.get("error") or {}).get("message") == error
    saved = repository.get_conversation(tid).transcript[-1]
    assert saved["content"] == "Preserved answer"
    assert saved["terminal_status"] == expected_status
    assert saved.get("failure_message") == error
