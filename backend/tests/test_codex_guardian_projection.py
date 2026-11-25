from backend.agent.message import AgentEvent
from backend.ws.stream_state import apply_stream_event, create_stream_state, get_stream_content_blocks
from backend.ws.events import SERVER_EVENT_TYPES
from backend.conversations.public_projection import project_public_transcript_message


def assessment(status="in_progress"):
    return {"id": "review", "target_item_id": "exec", "turn_id": "turn", "started_at_ms": 1000,
        "status": status, "action": {"type": "command", "source": "unified_exec", "command": "pwd", "cwd": "/workspace"}}


def test_guardian_live_snapshot_keeps_terminal_assessment_and_original_warning():
    assert {"guardian_assessment", "guardian_warning"} <= SERVER_EVENT_TYPES
    streams = {"conversation": create_stream_state("conversation", "answer", "turn")}
    event = AgentEvent.guardian_assessment(assessment(), conversation_id="conversation", message_id="answer")
    apply_stream_event(streams, "conversation", event.type, event.data)
    final = AgentEvent.guardian_assessment({**assessment("denied"), "completed_at_ms": 2000,
        "risk_level": "high", "rationale": "Original restriction"}, conversation_id="conversation", message_id="answer")
    apply_stream_event(streams, "conversation", final.type, final.data)
    apply_stream_event(streams, "conversation", event.type, event.data)
    warning = AgentEvent.guardian_warning("Repeated denials", conversation_id="conversation", message_id="answer", turn_id="turn", interruption=True)
    apply_stream_event(streams, "conversation", warning.type, warning.data)
    apply_stream_event(streams, "conversation", warning.type, warning.data)
    blocks = get_stream_content_blocks(streams["conversation"])
    assert len(blocks) == 2
    assert blocks[0] == {"type": "guardian_assessment", "review": {**assessment("denied"), "completed_at_ms": 2000,
        "risk_level": "high", "rationale": "Original restriction"}}
    assert blocks[1] == {"type": "guardian_warning", "message": "Repeated denials", "turnId": "turn", "interruption": True}
    cold = project_public_transcript_message({"id": "answer", "role": "assistant", "content": "", "blocks": blocks})
    assert cold["blocks"] == blocks


def test_guardian_snapshot_does_not_write_to_newer_turn_or_reopen_terminal_stream():
    streams = {"conversation": create_stream_state("conversation", "answer", "turn")}
    apply_stream_event(streams, "conversation", "guardian_assessment", {**assessment(), "message_id": "old-answer"})
    apply_stream_event(streams, "conversation", "guardian_assessment", {**assessment(), "message_id": "answer", "turn_id": "old-turn"})
    assert not get_stream_content_blocks(streams["conversation"])
    apply_stream_event(streams, "conversation", "done", {"message_id": "answer", "turn_id": "turn", "status": "completed"})
    apply_stream_event(streams, "conversation", "guardian_assessment", {**assessment(), "message_id": "answer"})
    assert not get_stream_content_blocks(streams["conversation"])


def test_agent_turn_state_persists_guardian_blocks_across_partial_terminal_and_interrupted_reload(tmp_path):
    from backend.agent.turn_state import AgentTurnState
    from backend.conversations.repository import ConversationRepository

    repo = ConversationRepository(tmp_path / "conversations")
    conv = repo.create_conversation(workspace_root=str(tmp_path))
    turn = AgentTurnState(now_ms=lambda: 5000)
    turn.record_tool_call({"id": "exec", "name": "run_command", "args": {"command": "pwd"}})
    turn.record_guardian_assessment(assessment("in_progress"))

    partial = turn.finalize(terminal_status="partial")
    partial_reviews = [b for b in partial.blocks if b.get("type") == "guardian_assessment"]
    assert partial_reviews and partial_reviews[0]["review"]["status"] == "in_progress"

    turn.record_guardian_warning({"message": "Automatic approval review denied (risk: high): Original restriction", "turn_id": "turn"})
    turn.record_guardian_warning({"message": "Repeated denials", "turn_id": "turn", "interruption": True})
    turn.record_guardian_warning({"message": "Repeated denials", "turn_id": "turn", "interruption": True})
    turn.record_guardian_assessment({
        **assessment("denied"),
        "completed_at_ms": 2000,
        "risk_level": "high",
        "user_authorization": "low",
        "rationale": "Original restriction",
    })
    # Late in_progress must never overwrite a settled terminal decision.
    turn.record_guardian_assessment(assessment("in_progress"))
    turn.record_tool_result({"id": "exec", "is_error": True, "summary": "blocked by guardian"})
    final = turn.finalize(terminal_status="completed")

    repo.commit_turn_projection(
        conv.id,
        assistant_message={
            "id": "answer-1",
            "turn_id": "turn",
            "role": "assistant",
            "content": final.content,
            "blocks": final.blocks,
            "tool_calls": final.tool_calls,
            "terminal_status": "completed",
        },
        context_snapshot={},
    )
    reloaded = ConversationRepository(tmp_path / "conversations").get_conversation_view(conv.id)
    assert reloaded is not None
    blocks = reloaded["transcript"][-1]["blocks"]
    assessments = [b for b in blocks if b.get("type") == "guardian_assessment"]
    warnings = [b for b in blocks if b.get("type") == "guardian_warning"]
    assert len(assessments) == 1
    assert assessments[0]["review"]["status"] == "denied"
    assert assessments[0]["review"]["risk_level"] == "high"
    assert assessments[0]["review"]["rationale"] == "Original restriction"
    assert len(warnings) == 2 and warnings[1]["interruption"] is True

    # In-flight review interrupted on Stop/abort finalizes cleanly to "aborted" in cold history.
    interrupted = AgentTurnState(now_ms=lambda: 6000)
    interrupted.record_guardian_assessment(assessment("in_progress"))
    aborted = interrupted.finalize(terminal_status="cancelled")
    assert aborted.blocks == [{
        "type": "guardian_assessment",
        "review": {**assessment("aborted"), "completed_at_ms": 6000},
    }]
