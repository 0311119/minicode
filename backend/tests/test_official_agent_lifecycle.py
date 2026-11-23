"""Official turns use the real scheduler, receipts and cross-window approvals.

Only the external native process is substituted; session, dispatcher, outbox,
conversation persistence and control ownership are the production objects.
"""
from __future__ import annotations

import asyncio
import threading

import pytest

from backend.agent.message import AgentEvent, UserCommand
from backend.official_agents.session_store import OfficialSessionStore
from backend.tests.test_official_agent_conversation import official_session
from backend.tests.test_ws_cold_connection import _connection


async def finish_run(host, conversation_id):
    task = host.run_manager.run_tasks.get(conversation_id)
    if task is not None:
        await asyncio.wait_for(asyncio.shield(task), 10)
    async with asyncio.timeout(5):
        while conversation_id in host.run_manager.run_tasks:
            await asyncio.sleep(.01)
    for peer in host.ws_manager.iter_sessions():
        await peer.event_outbox.drain_delivery()
        await peer.event_outbox.drain_persistence()


async def follower_for(host, tmp_path, conversation_id):
    connection = _connection(tmp_path / "follower", "official-follower")
    follower, _ = await host.ws_manager.connect(**connection)
    follower.active_conversation_id = conversation_id
    return follower, connection["websocket"]


@pytest.mark.asyncio
async def test_background_completion_broadcasts_unread_and_survives_reopen(tmp_path, monkeypatch):
    async with official_session(tmp_path, monkeypatch) as (host, socket, _, _, conversation_id):
        follower, follower_socket = await follower_for(host, tmp_path, conversation_id)
        ready, release = asyncio.Event(), asyncio.Event()

        async def driver(spec, *, emit, **kwargs):
            ready.set()
            await release.wait()
            await emit(AgentEvent.agent_message_started(item_id="official-answer"))
            await emit(AgentEvent.agent_message_completed("Background answer", item_id="official-answer"))
            return {"status": "completed"}

        monkeypatch.setattr("backend.official_agents.session_runner.run_official_turn", driver)
        await host.start_agent_run("Background question", conversation_id=conversation_id,
            metadata={"user_message_id": "background-input", "assistant_message_id": "background-answer"})
        await asyncio.wait_for(ready.wait(), 5)
        other = host.conversation_repo.create_conversation()
        host.active_conversation_id = follower.active_conversation_id = other.id
        release.set()
        await finish_run(host, conversation_id)

        fresh = type(host.conversation_repo)(host.conversation_repo.storage_root)
        record = fresh.get_conversation(conversation_id)
        message = record.transcript[-1]
        assert message["content"] == "Background answer"
        assert message["completed_at"] > 0
        assert message["metadata"]["completion_notification"]["should_mark_unread"] is True
        assert record.has_unread_turn is True
        assert record.read_state["firstUnread"] == {"type": "turn", "turnId": message["turn_id"]}
        for target in (socket, follower_socket):
            summaries = [event for event in target.sent if event.get("type") == "conversation.summary.updated"
                and event.get("conversation_id") == conversation_id]
            receipts = [event for event in target.sent if event.get("type") == "thread/readState/changed"
                and event.get("conversation_id") == conversation_id]
            assert summaries[-1]["title"] == "Background question"
            assert summaries[-1]["has_unread_turn"] is True
            assert receipts[-1]["readState"] == record.read_state
        assert len([event for event in socket.sent if event.get("type") == "done"
            and event.get("conversation_id") == conversation_id]) == 1


@pytest.mark.asyncio
async def test_failed_official_turn_restores_the_actual_failure_after_reopen(tmp_path, monkeypatch):
    async with official_session(tmp_path, monkeypatch) as (host, socket, _, _, conversation_id):
        async def driver(spec, **kwargs):
            raise RuntimeError("Native account has expired; sign in again")

        monkeypatch.setattr("backend.official_agents.session_runner.run_official_turn", driver)
        await host.start_agent_run("Check account", conversation_id=conversation_id)
        await finish_run(host, conversation_id)
        fresh = type(host.conversation_repo)(host.conversation_repo.storage_root)
        message = fresh.get_conversation(conversation_id).transcript[-1]
        assert message["terminal_status"] == "failed"
        visible_error = next(event["message"] for event in socket.sent
            if event.get("type") == "error" and event.get("conversation_id") == conversation_id)
        assert visible_error
        assert message["failure_message"] == visible_error
        assert message["failure_recoverable"] is True


@pytest.mark.asyncio
async def test_retry_dispatch_rewinds_transcript_and_uses_a_new_native_session(tmp_path, monkeypatch):
    async with official_session(tmp_path, monkeypatch) as (host, socket, _, _, conversation_id):
        calls = []

        async def driver(spec, *, prompt, session_id, emit, save_session, **kwargs):
            calls.append({"spec": spec, "prompt": prompt, "session_id": session_id})
            await save_session(f"native-session-{len(calls)}")
            await emit(AgentEvent.agent_message_completed(f"Answer {len(calls)}", item_id="answer"))
            return {"status": "completed"}

        monkeypatch.setattr("backend.official_agents.session_runner.run_official_turn", driver)
        for number in (1, 2):
            await host.start_agent_run(f"Question {number}", conversation_id=conversation_id,
                metadata={"user_message_id": f"input-{number}", "assistant_message_id": f"answer-{number}"})
            await finish_run(host, conversation_id)
        command = UserCommand("user_message", {"client_command_id": "official-retry",
            "conversation_id": conversation_id, "retry_from_message_id": "input-2",
            "content": "Revised question", "user_message_id": "retry-input", "assistant_message_id": "retry-answer"})
        await asyncio.create_task(host.command_dispatcher._dispatch_client_command(command, host.connection_generation))
        await finish_run(host, conversation_id)

        assert len(calls) == 3
        assert calls[1]["session_id"] == "native-session-1"
        assert calls[2]["session_id"] == ""
        retained_context = str(calls[2]["spec"].get("history", [])) + calls[2]["prompt"]
        assert "Question 1" in retained_context and "Answer 1" in retained_context
        assert "Question 2" not in retained_context and "Answer 2" not in retained_context
        assert "Revised question" in calls[2]["prompt"]
        fresh = type(host.conversation_repo)(host.conversation_repo.storage_root)
        messages = fresh.get_conversation(conversation_id).transcript
        assert [message["id"] for message in messages] == ["input-1", "answer-1", "retry-input", "retry-answer"]
        assert OfficialSessionStore(fresh).get(conversation_id)["native_session_id"] == "native-session-3"
        receipt = next(event for event in socket.sent if event.get("type") == "command.result"
            and event.get("client_command_id") == "official-retry" and event.get("data", {}).get("admitted"))
        assert receipt["data"]["retry_from_message_id"] == "input-2"


@pytest.mark.asyncio
async def test_follower_approval_resolves_only_the_original_official_run(tmp_path, monkeypatch):
    async with official_session(tmp_path, monkeypatch) as (host, socket, _, _, conversation_id):
        follower, follower_socket = await follower_for(host, tmp_path, conversation_id)
        responses = []

        async def driver(spec, *, approve, emit, **kwargs):
            responses.append(await approve("shell", {"command": "printf approval-fixture"}))
            await emit(AgentEvent.agent_message_completed("Approved", item_id="answer"))
            return {"status": "completed"}

        monkeypatch.setattr("backend.official_agents.session_runner.run_official_turn", driver)
        await host.start_agent_run("Approval question", conversation_id=conversation_id,
            metadata={"assistant_message_id": "approval-answer"})
        async with asyncio.timeout(5):
            while not host.turn_wait_state.pending_approvals:
                await asyncio.sleep(.01)
        request_id = next(iter(host.turn_wait_state.pending_approvals))
        pending = host.turn_wait_state.pending_approval_payloads[request_id]
        assert pending["conversation_id"] == conversation_id
        assert pending["message_id"] == "approval-answer"
        await follower.reemit_pending_state(conversation_id)
        other = host.conversation_repo.create_conversation()
        host.active_conversation_id = other.id
        command = UserCommand("control_response", {"client_command_id": "follower-official-approval",
            "request_id": request_id, "conversation_id": conversation_id,
            "turn_id": pending["turn_id"], "message_id": "approval-answer",
            "response": {"subtype": "success", "response": {"action": "approve"}}})
        await follower.command_dispatcher._dispatch_client_command(command, follower.connection_generation)
        await finish_run(host, conversation_id)

        assert responses[0]["action"] == "approve"
        assert responses[0]["conversation_id"] == conversation_id
        assert responses[0]["turn_id"] == pending["turn_id"]
        assert host.active_conversation_id == other.id
        assert not host.turn_wait_state.pending_approvals
        assert not follower.turn_wait_state.pending_approvals
        assert any(event.get("type") == "control_request" for event in follower_socket.sent)
        assert any(event.get("client_command_id") == "follower-official-approval"
            and event.get("level") == "success" for event in follower_socket.sent)
        assert not any(event.get("client_command_id") == "follower-official-approval" for event in socket.sent)
        assert host.conversation_repo.get_conversation(conversation_id).transcript[-1]["content"] == "Approved"


@pytest.mark.asyncio
async def test_disable_during_session_preparation_never_starts_driver(tmp_path, monkeypatch):
 async with official_session(tmp_path, monkeypatch) as (host,socket,service,cid,conversation_id):
  reached=threading.Event(); released=threading.Event(); started=[]
  original=OfficialSessionStore.update
  def paused(self, conversation, **changes):
   if changes.get('native_session_id')=='':
    reached.set(); released.wait(5)
   return original(self,conversation,**changes)
  monkeypatch.setattr(OfficialSessionStore,'update',paused)
  async def driver(spec,**kwargs):
   started.append(service.get_connection_config(cid)['enabled'])
   await kwargs['emit'](AgentEvent.agent_message_completed('native started',item_id='answer'))
   return {'status':'completed'}
  monkeypatch.setattr('backend.official_agents.session_runner.run_official_turn',driver)
  await host.start_agent_run('race fixture',conversation_id=conversation_id)
  async with asyncio.timeout(5):
   while not reached.is_set():await asyncio.sleep(.01)
  await service.update(cid,{'enabled':False})
  released.set()
  await finish_run(host,conversation_id)
  assert started == []
