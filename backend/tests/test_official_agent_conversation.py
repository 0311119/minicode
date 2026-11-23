from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import os
import sys

import pytest

from backend.agent.message import AgentEvent
from backend.agent.runtime import default_runtime
from backend.api import routes_official_conversations as routes
from backend.official_agents.session_store import OfficialSessionStore
from backend.services.official_agents_service import OfficialAgentsService
from backend.tests.test_ws_cold_connection import _connection
from backend.ws.manager import WebSocketManager


def test_official_binding_follows_copy_merge_and_delete_without_sharing_native_session(tmp_path):
    from backend.conversations.repository import ConversationRepository

    repo = ConversationRepository(tmp_path / "conversations")
    parent = repo.create_conversation()
    bindings = OfficialSessionStore(repo)
    bindings.bind(parent.id, connection_id="codex-account", provider="codex", label="Codex", model="gpt")
    bindings.update(parent.id, native_session_id="parent-native")
    child = repo.clone_conversation(parent.id)
    copied = bindings.get(child.id)
    assert copied["connection_id"] == "codex-account"
    assert copied["native_session_id"] == ""
    bindings.update(child.id, native_session_id="child-native")
    repo.append_transcript_message(child.id, {"id": "child-user", "role": "user", "content": "child prompt"})
    _, _, status = repo.merge_conversation_fast_forward(child.id, parent.id)
    assert status == "merged"
    assert bindings.get(parent.id)["native_session_id"] == ""
    assert bindings.get(child.id)["native_session_id"] == "child-native"
    repo.delete_conversation(child.id)
    assert bindings.get(child.id) is None
    assert bindings.get(parent.id) is not None

    another = repo.clone_conversation(parent.id)
    bindings.delete(another.id)
    bindings.bind(another.id, connection_id="different", provider="claude", label="Claude", model="")
    assert repo.merge_conversation_fast_forward(another.id, parent.id)[2] == "official_agent_mismatch"


@asynccontextmanager
async def official_session(tmp_path, monkeypatch):
    manager = WebSocketManager()
    connection = _connection(tmp_path / "owner", "official-owner")
    host, _ = await manager.connect(**connection)
    service = OfficialAgentsService(state_dir=tmp_path / "agents")
    created = await service.create({"provider": "codex", "binary_path": sys.executable})
    cid = created["connection"]["id"]
    monkeypatch.setattr("backend.official_agents.session_runner.get_official_agents_service", lambda: service)
    monkeypatch.setattr(routes, "get_official_agents_service", lambda: service)
    monkeypatch.setattr(routes._state, "ws_manager", manager)
    monkeypatch.setattr(host, "_conversation_tool_registry", lambda *args, **kwargs: host.tool_registry)
    conversation = host.conversation_repo.create_conversation()
    host.active_conversation_id = conversation.id
    binding = OfficialSessionStore(host.conversation_repo)
    binding.bind(conversation.id, connection_id=cid, provider="codex", label="Codex", model="model-fixture")
    try:
        yield host, connection["websocket"], service, cid, conversation.id
    finally:
        await service.close()
        await manager.shutdown(reason="official-runtime-test")


@pytest.mark.asyncio
async def test_real_scheduler_admits_persists_resumes_and_keeps_api_adapter_unused(tmp_path, monkeypatch):
    async with official_session(tmp_path, monkeypatch) as (host, socket, service, cid, conversation_id):
        native_ids = []
        async def driver(spec, *, prompt, session_id, model, emit, approve, save_session):
            native_ids.append(session_id)
            assert model == "model-fixture"
            await save_session("native-persistent-thread")
            await emit(AgentEvent.agent_message_started(item_id="answer"))
            await emit(AgentEvent.agent_message_delta("native reply", item_id="answer"))
            await emit(AgentEvent.agent_message_completed("native reply", item_id="answer"))
            return {"status": "completed", "usage": {"input_tokens": 8, "output_tokens": 3}}
        monkeypatch.setattr("backend.official_agents.session_runner.run_official_turn", driver)
        for number in range(2):
            await host.start_agent_run(f"message {number}", conversation_id=conversation_id,
                metadata={"assistant_message_id": f"answer-{number}", "user_message_id": f"input-{number}"})
            task = host.run_manager.run_tasks[conversation_id]
            await asyncio.wait_for(asyncio.shield(task), 10)
            # The scheduler completion callback owns releasing the run map.
            async with asyncio.timeout(5):
                while conversation_id in host.run_manager.run_tasks:
                    await asyncio.sleep(.01)
        assert native_ids == ["", "native-persistent-thread"]
        fresh = type(host.conversation_repo)(host.conversation_repo.storage_root)
        messages = fresh.get_conversation(conversation_id).transcript
        assert [m["role"] for m in messages] == ["user", "assistant", "user", "assistant"]
        assert messages[-1]["content"] == "native reply"
        assert messages[-1]["terminal_status"] == "completed"
        assert messages[-1]["usage"]["output_tokens"] == 3
        assert default_runtime().latest_main_run(conversation_id).status == "completed"
        assert OfficialSessionStore(fresh).get(conversation_id)["native_session_id"] == "native-persistent-thread"
        assert len([e for e in socket.sent if e.get("type") == "done"]) == 2


@pytest.mark.asyncio
async def test_stop_finishes_native_borrower_and_persists_one_cancelled_terminal(tmp_path, monkeypatch):
    async with official_session(tmp_path, monkeypatch) as (host, socket, service, cid, conversation_id):
        ready, released = asyncio.Event(), asyncio.Event()
        async def driver(spec, **kwargs):
            try:
                await kwargs["emit"](AgentEvent.agent_message_started(item_id="a"))
                await kwargs["emit"](AgentEvent.agent_message_delta("partial", item_id="a"))
                ready.set()
                await asyncio.Event().wait()
            finally:
                released.set()
        monkeypatch.setattr("backend.official_agents.session_runner.run_official_turn", driver)
        await host.start_agent_run("stop me", conversation_id=conversation_id, metadata={"assistant_message_id": "cancel-answer"})
        await asyncio.wait_for(ready.wait(), 5)
        task = host.run_manager.run_tasks[conversation_id]
        await host.run_manager.cancel(conversation_id=conversation_id, reason="user_cancelled")
        await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
        assert released.is_set()
        latest = host.conversation_repo.get_conversation(conversation_id).transcript[-1]
        assert latest["terminal_status"] == "cancelled"
        assert latest["content"] == "partial"
        assert default_runtime().latest_main_run(conversation_id).status == "cancelled"
        assert len([e for e in socket.sent if e.get("type") == "done"]) == 1


@pytest.mark.asyncio
async def test_official_model_binding_is_store_scoped_and_rejects_active_model_changes(tmp_path, monkeypatch):
    async with official_session(tmp_path, monkeypatch) as (host, socket, service, cid, conversation_id):
        service._snapshots[cid] = {"models": [{"id": "model-fixture", "name": "Model"}, {"id": "next", "name": "Next"}]}
        result = await routes.set_official_conversation_model(conversation_id, routes.OfficialConversationModel(model="next"), session_id=host.session_id)
        assert result["binding"]["model"] == "next"
        from backend.agent.conversation_query_guard import conversation_query_guards
        from fastapi import HTTPException
        registry = conversation_query_guards()
        claim = registry.try_start(conversation_id, owner_id="test")
        try:
            with pytest.raises(HTTPException) as error:
                await routes.set_official_conversation_model(conversation_id, routes.OfficialConversationModel(model="model-fixture"), session_id=host.session_id)
            assert error.value.status_code == 409
        finally:
            registry.end(claim)
        other = type(host.conversation_repo)(tmp_path / "other-store")
        assert OfficialSessionStore(other).get(conversation_id) is None
