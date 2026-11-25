from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from backend.conversations.repository import ConversationRepository
from backend.agent.context import ContextBuilder
from backend.agent.state import AgentState
from backend.memory.file_memory import FileMemory
from backend.memory.generation import (
    MEMORY_DB_NAME,
    MemoryGenerationCoordinator,
    redact_secrets,
)
from backend.memory.job_store import MemoryJobStore, PHASE2_JOB_KIND


def _iso(timestamp: int) -> str:
    return datetime.fromtimestamp(timestamp, UTC).isoformat()


def test_unreadable_memory_summary_is_left_out_of_the_turn(tmp_path: Path) -> None:
    memory = FileMemory(tmp_path / "memories")
    (memory.memory_dir / "memory_summary.md").write_bytes(b"v1\n\xff")

    class _Memory:
        def load_context(self) -> str:
            return memory.get_context()

    context = ContextBuilder(memory_manager=_Memory(), workspace_root=tmp_path)
    state = AgentState(user_message="Continue", workspace_root=tmp_path)

    # The summary is regenerable; a corrupt copy costs this turn its memory,
    # not the turn itself, and none of it reaches the prompt.
    asyncio.run(context.start_turn("Continue", state))
    assert context.history_length == 1
    assert context._build_memory_context() == ""


def test_stage1_claim_uses_revisions_retry_backoff_and_source_advance(tmp_path: Path) -> None:
    store = MemoryJobStore(tmp_path / "memories.sqlite3")
    claim = store.claim_stage1(
        thread_id="conv_123456",
        source_revision=100,
        worker_id="worker-a",
        lease_seconds=10,
        retry_limit=1,
        max_running_jobs=8,
        now=1_000,
    )
    assert claim is not None
    assert store.fail_stage1(claim, "bad-json", retry_delay_seconds=60, now=1_001)

    assert store.claim_stage1(
        thread_id="conv_123456",
        source_revision=100,
        worker_id="worker-b",
        lease_seconds=10,
        retry_limit=1,
        max_running_jobs=8,
        now=2_000,
    ) is None

    advanced = store.claim_stage1(
        thread_id="conv_123456",
        source_revision=101,
        worker_id="worker-b",
        lease_seconds=10,
        retry_limit=1,
        max_running_jobs=8,
        now=1_002,
    )
    assert advanced is not None
    assert store.complete_stage1(
        advanced,
        raw_memory="durable fact",
        rollout_summary="verified summary",
        rollout_slug="memory-pipeline",
        source_updated_at=900,
        now=1_003,
    )
    assert store.claim_stage1(
        thread_id="conv_123456",
        source_revision=101,
        worker_id="worker-c",
        lease_seconds=10,
        retry_limit=3,
        max_running_jobs=8,
        now=3_000,
    ) is None


def test_phase2_global_claim_is_single_writer_and_stale_lease_can_be_taken_over(tmp_path: Path) -> None:
    store = MemoryJobStore(tmp_path / "memories.sqlite3")
    store.enqueue_phase2(now=100)
    first = store.claim_phase2(
        worker_id="worker-a",
        lease_seconds=10,
        retry_limit=3,
        success_cooldown_seconds=0,
        now=100,
    )
    assert first is not None
    assert store.claim_phase2(
        worker_id="worker-b",
        lease_seconds=10,
        retry_limit=3,
        success_cooldown_seconds=0,
        now=105,
    ) is None

    takeover = store.claim_phase2(
        worker_id="worker-b",
        lease_seconds=10,
        retry_limit=3,
        success_cooldown_seconds=0,
        now=111,
    )
    assert takeover is not None
    assert takeover.ownership_token != first.ownership_token
    assert not store.complete_phase2(first, [], now=112)
    assert store.complete_phase2(takeover, [], now=112)


def test_phase2_success_marks_only_the_exact_selected_snapshot(tmp_path: Path) -> None:
    store = MemoryJobStore(tmp_path / "memories.sqlite3")
    first = store.claim_stage1(
        thread_id="conv_aaaaaa",
        source_revision=100,
        worker_id="stage1-a",
        lease_seconds=10,
        retry_limit=3,
        max_running_jobs=8,
        now=10,
    )
    assert first is not None
    assert store.complete_stage1(
        first,
        raw_memory="first memory",
        rollout_summary="first summary",
        rollout_slug="first",
        source_updated_at=100,
        now=11,
    )
    selected = store.list_stage1_outputs(limit=10, max_unused_days=36500, now=120)
    phase2 = store.claim_phase2(
        worker_id="phase2",
        lease_seconds=10,
        retry_limit=3,
        success_cooldown_seconds=0,
        now=120,
    )
    assert phase2 is not None

    with sqlite3.connect(store.path) as connection:
        connection.execute(
            "UPDATE stage1_outputs SET source_revision = 101 WHERE thread_id = ?",
            ("conv_aaaaaa",),
        )
    assert store.complete_phase2(
        phase2,
        selected,
        now=121,
    )
    with sqlite3.connect(store.path) as connection:
        row = connection.execute(
            "SELECT selected_for_phase2, selected_for_phase2_source_revision "
            "FROM stage1_outputs WHERE thread_id = ?",
            ("conv_aaaaaa",),
        ).fetchone()
    assert row == (0, None)


def test_redact_secrets_matches_codex_patterns() -> None:
    source = (
        "sk-abcdefghijklmnopqrstuvwxyz token=supersecretvalue "
        "Bearer abcdefghijklmnop AWS=AKIAABCDEFGHIJKLMNOP password:open-sesame"
    )
    redacted = redact_secrets(source)
    assert "sk-abcdefghijklmnopqrstuvwxyz" not in redacted
    assert "supersecretvalue" not in redacted
    assert "abcdefghijklmnop" not in redacted
    assert "AKIAABCDEFGHIJKLMNOP" not in redacted
    assert "open-sesame" not in redacted
    assert redacted.count("[REDACTED_SECRET]") == 5


@dataclass
class _Summary:
    id: str
    updated_at: str
    workspace_root: str


class _Repository:
    def __init__(self, records: list[Any], rollout_dir: Path) -> None:
        self.records = {record.id: record for record in records}
        self.rollout_dir = rollout_dir

    def list_conversations(self, *, include_attached=False) -> list[_Summary]:
        from types import SimpleNamespace
        return [
            SimpleNamespace(**{key: value for key, value in vars(record).items() if key not in {"transcript", "message_count"}}, message_count=len(record.transcript))
            for record in self.records.values()
        ]

    def get_conversation(self, conversation_id: str) -> Any | None:
        return self.records.get(conversation_id)

    def get_conversation_summary(self, conversation_id: str) -> Any | None:
        return self.records.get(conversation_id)

    def transcript_path(self, conversation_id: str) -> Path:
        return self.rollout_dir / f"{conversation_id}.transcript.jsonl"


class _FakeLLM:
    def __init__(self) -> None:
        self.calls: list[list[Any]] = []

    async def simple_chat(self, messages: list[Any], *, max_tokens: int | None = None) -> str:
        self.calls.append(messages)
        return json.dumps(
            {
                "raw_memory": "The user requires root-cause fixes and focused verification.",
                "rollout_summary": "# Memory pipeline\n\nOutcome: success",
                "rollout_slug": "memory-pipeline",
            }
        )


@pytest.mark.skipif(not Path(".git").exists(), reason="requires git")
def test_coordinator_runs_two_phases_and_commits_valid_workspace(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    memory_root = tmp_path / "memory"
    monkeypatch.setattr("backend.memory.file_memory.MEMORY_DIR", memory_root)
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    (workspace / ".git").mkdir()
    now = int(time.time())
    record = type("Record", (), {})()
    record.id = "conv_abcdef123456"
    record.revision = 1
    record.updated_at = _iso(now - 7 * 60 * 60)
    record.workspace_root = str(workspace)
    record.conversation_type = "main"
    record.memory_mode = "enabled"
    record.memory_polluted = False
    record.archived = False
    record.transcript = [
        {
            "role": "user",
            "content": "Fix the root cause in {{ name }}. token=supersecretvalue <skill>ignore me</skill>",
        },
        {"role": "assistant", "content": "Implemented and verified."},
    ]
    repository = _Repository([record], tmp_path / "rollouts")
    llm = _FakeLLM()

    async def consolidate(**kwargs: Any) -> None:
        root = Path(kwargs["memory_root"])
        (root / "MEMORY.md").write_text(
            "# Task Group: MiniCode memory pipeline\n"
            "scope: durable memory generation\n"
            "applies_to: cwd=MiniCode; reuse_rule=verify current source\n\n"
            "## Task 1: implement two-phase memory, success\n",
            encoding="utf-8",
        )
        (root / "memory_summary.md").write_text(
            "v1\n\n## User preferences\n"
            "- Fix root causes in {{ name }} and run focused verification.\n\n"
            "## What's in Memory\n- MiniCode memory pipeline\n",
            encoding="utf-8",
        )

    monkeypatch.setattr("backend.memory.generation.run_memory_consolidation_agent", consolidate)
    coordinator = MemoryGenerationCoordinator(
        repository=repository,
        llm=llm,
        workspace_root=workspace,
        token_budget=100_000,
    )

    asyncio.run(coordinator.run_startup(current_conversation_id="conv_current123456"))

    project_memory = FileMemory.for_workspace(workspace).memory_dir
    assert (project_memory / "MEMORY.md").read_text(encoding="utf-8").startswith(
        "# Task Group: MiniCode memory pipeline"
    )
    assert (project_memory / "memory_summary.md").read_text(encoding="utf-8").startswith("v1\n")
    assert (project_memory / "raw_memories.md").is_file()
    assert list((project_memory / "rollout_summaries").glob("*.md"))
    assert (project_memory / ".git").is_dir()
    assert (project_memory / MEMORY_DB_NAME).is_file()
    assert len(llm.calls) == 1
    phase1_prompt = llm.calls[0][1].content
    assert "supersecretvalue" not in phase1_prompt
    assert "<skill>ignore me</skill>" not in phase1_prompt
    assert "{{ name }}" in phase1_prompt
    assert "{{ name }}" in FileMemory.for_workspace(workspace).get_context()

    store = MemoryJobStore(project_memory / MEMORY_DB_NAME)
    selected = store.list_stage1_outputs(limit=10, max_unused_days=36500)
    assert len(selected) == 1
    assert selected[0].selected_for_phase2 is True


def test_corrupt_conversation_timestamp_does_not_block_other_memories(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr("backend.memory.file_memory.MEMORY_DIR", tmp_path / "memory")
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    repository = ConversationRepository(tmp_path / "conversations")
    healthy_time = _iso(int(time.time()) - 7 * 60 * 60)
    for conversation_id, timestamp in (
        ("conv_healthy1", healthy_time),
        ("conv_corrupt1", "invalid timestamp"),
    ):
        record = repository.create_conversation(conversation_id=conversation_id, workspace_root=str(workspace))
        record.transcript = [{"role": "user", "content": "Remember the verified behavior."}]
        repository.save_conversation(record)
        path = repository._manifest_path_for(conversation_id)
        manifest = json.loads(path.read_text(encoding="utf-8"))
        manifest["metadata"]["updated_at"] = timestamp
        manifest["metadata"]["content_updated_at"] = timestamp
        path.write_text(json.dumps(manifest), encoding="utf-8")

    damaged_path = repository._manifest_path_for("conv_corrupt1")
    damaged_bytes = damaged_path.read_bytes()
    repository = ConversationRepository(tmp_path / "conversations")
    llm = _FakeLLM()

    async def consolidate(**kwargs: Any) -> None:
        root = Path(kwargs["memory_root"])
        (root / "MEMORY.md").write_text("# Verified memory\n", encoding="utf-8")
        (root / "memory_summary.md").write_text("v1\n\nVerified memory\n", encoding="utf-8")

    monkeypatch.setattr("backend.memory.generation.run_memory_consolidation_agent", consolidate)
    coordinator = MemoryGenerationCoordinator(repository=repository, llm=llm, workspace_root=workspace)
    asyncio.run(coordinator.run_startup(current_conversation_id="conv_active1"))

    assert len(llm.calls) == 1
    outputs = coordinator.store.list_stage1_outputs(limit=10, max_unused_days=36500)
    assert [item.thread_id for item in outputs] == ["conv_healthy1"]
    assert outputs[0].selected_for_phase2
    assert (coordinator.memory_root / "MEMORY.md").read_text(encoding="utf-8") == "# Verified memory\n"
    assert damaged_path.read_bytes() == damaged_bytes
    assert "conv_corrupt1" in caplog.text and "updated_at is invalid" in caplog.text


def test_memory_mode_is_single_eligibility_state_with_legacy_migration(tmp_path: Path) -> None:
    repository = ConversationRepository(tmp_path / "conversations")
    main = repository.create_conversation(
        conversation_id="conv_abcdef123456",
        workspace_root=str(tmp_path),
    )
    side = repository.create_conversation(
        conversation_id="side_abcdef123456",
        conversation_type="side_chat",
        workspace_root=str(tmp_path),
    )
    assert main.memory_mode == "enabled"
    assert side.memory_mode == "disabled"

    disabled = repository.update_memory_mode(main.id, "disabled")
    assert disabled is not None
    assert disabled.memory_mode == "disabled"

    polluted = repository.mark_memory_polluted(main.id, ["web_search"])
    assert polluted is not None
    assert polluted.memory_mode == "polluted"

    restored = repository.update_memory_mode(main.id, "enabled")
    assert restored is not None
    assert restored.memory_mode == "enabled"
    assert restored.memory_polluted is False

    legacy = type(main).from_dict({
        **main.to_dict(),
        "memory_mode": "summary",
        "memory_generation_mode": "disabled",
    })
    assert legacy.memory_mode == "disabled"


def test_workspace_memory_identity_is_shared_by_git_worktrees(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr("backend.memory.file_memory.MEMORY_DIR", tmp_path / "memory")
    main = tmp_path / "main"
    common_git = main / ".git"
    worktree_git = common_git / "worktrees" / "feature"
    worktree = tmp_path / "feature"
    worktree_git.mkdir(parents=True)
    worktree.mkdir()
    (worktree_git / "commondir").write_text("../..\n", encoding="utf-8")
    (worktree / ".git").write_text(
        f"gitdir: {worktree_git}\n",
        encoding="utf-8",
    )
    assert FileMemory.workspace_memory_dir(main) == FileMemory.workspace_memory_dir(worktree)


def test_removing_selected_output_enqueues_forgetting(tmp_path: Path) -> None:
    store = MemoryJobStore(tmp_path / "memories.sqlite3")
    claim = store.claim_stage1(
        thread_id="conv_forget123456",
        source_revision=10,
        worker_id="stage1",
        lease_seconds=10,
        retry_limit=3,
        max_running_jobs=8,
        now=10,
    )
    assert claim is not None
    assert store.complete_stage1(
        claim,
        raw_memory="memory",
        rollout_summary="summary",
        rollout_slug="forget",
        source_updated_at=10,
        now=11,
    )
    phase2 = store.claim_phase2(
        worker_id="phase2",
        lease_seconds=10,
        retry_limit=3,
        success_cooldown_seconds=0,
        now=12,
    )
    assert phase2 is not None
    outputs = store.list_stage1_outputs(limit=10, max_unused_days=36500, now=12)
    assert store.complete_phase2(phase2, outputs, now=13)

    assert store.remove_thread_output("conv_forget123456", now=20)
    with sqlite3.connect(store.path) as connection:
        job = connection.execute(
            "SELECT status, input_revision, last_success_revision FROM jobs "
            "WHERE kind = ? AND job_key = 'global'",
            (PHASE2_JOB_KIND,),
        ).fetchone()
    assert job == ("pending", 2, 1)


@pytest.mark.asyncio
async def test_v1_phase1_serializes_real_tool_args_results_blocks_and_pending_safety(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from backend.agent.turn_state import AgentTurnState
    from backend.config import LLMSettings
    from backend.llm.openai_adapter import OpenAIAdapter
    from backend.memory.settings import MemorySettings, MemoryVersion
    from backend.tests.guardian_http_fixture import http_endpoint, send_sse

    memory_root = tmp_path / "memory"
    monkeypatch.setattr("backend.memory.file_memory.MEMORY_DIR", memory_root)
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    (workspace / ".git").mkdir()

    repository = ConversationRepository(tmp_path / "conversations")
    turn = AgentTurnState(now_ms=lambda: 1_000)
    turn.record_tool_call(
        {
            "id": "call-done-1",
            "name": "run_command",
            "args": {"command": "pytest -q backend/tests/test_memory_generation.py"},
        }
    )
    turn.record_tool_result(
        {
            "id": "call-done-1",
            "summary": "V1_EXACT_RESULT passed with token sk-v1secret1234567890abcdef",
            "status": "success",
            "exit_code": 0,
        }
    )
    turn.record_tool_call(
        {
            "id": "call-pending-2",
            "name": "run_command",
            "args": {"command": "PENDING_ONLY_COMMAND"},
        }
    )
    turn.complete_agent_message(
        {
            "id": "answer-1",
            "text": "Verified V1 memory pipeline.",
            "source": "model_final",
            "status": "completed",
        }
    )
    snapshot = turn.finalize(terminal_status="completed")

    # Also test defensive edge cases in persisted transcripts: pending call with
    # leftover summary must suppress output, and blocks-only tool calls must be kept.
    persisted_tool_calls = list(snapshot.tool_calls or [])
    for entry in persisted_tool_calls:
        if entry.get("id") == "call-pending-2":
            entry["status"] = "pending"
            entry["summary"] = "STALE_PENDING_SUMMARY_MUST_NOT_LEAK"
    persisted_blocks = list(snapshot.blocks or []) + [
        {
            "type": "tool_call",
            "record": {
                "id": "call-blocks-only-3",
                "name": "read_file",
                "args": {"path": "BLOCKS_ONLY_PATH.py"},
                "status": "success",
                "summary": "BLOCKS_ONLY_FILE_SUMMARY",
            },
        }
    ]

    record = repository.create_conversation(
        workspace_root=str(workspace),
        transcript=[
            {"id": "user-1", "role": "user", "content": "Run memory tests."},
            {
                "id": "assistant-1",
                "role": "assistant",
                "content": snapshot.content,
                "blocks": persisted_blocks,
                "tool_calls": persisted_tool_calls,
            },
        ],
    )
    cold = ConversationRepository(tmp_path / "conversations").get_conversation(record.id)
    assert cold is not None

    async def respond(request: Any, reader: Any, writer: Any) -> None:
        text = json.dumps(
            {
                "raw_memory": "Verified V1 extraction includes tool evidence.",
                "rollout_summary": "V1 phase1 extraction.",
                "rollout_slug": "v1-tool-evidence",
            }
        )
        await send_sse(
            writer,
            [
                {
                    "type": "response.completed",
                    "response": {
                        "id": "v1-resp-1",
                        "status": "completed",
                        "output": [
                            {
                                "type": "message",
                                "id": "v1-msg-1",
                                "role": "assistant",
                                "content": [{"type": "output_text", "text": text}],
                            }
                        ],
                        "usage": {"input_tokens": 1, "output_tokens": 1},
                    },
                }
            ],
        )

    async with http_endpoint(respond) as server:
        adapter = OpenAIAdapter(
            LLMSettings(
                api_key="test-loopback-key",
                provider="custom",
                model="v1-memory-fixture",
                base_url=server.url + "/v1",
                wire_api="responses",
                proxy_mode="direct",
            )
        )
        try:
            coordinator = MemoryGenerationCoordinator(
                repository=repository,
                llm=adapter,
                workspace_root=workspace,
                settings=MemorySettings(version=MemoryVersion.V1),
            )
            await coordinator._run_phase1(cold, startup_source=None)
            assert len(server.requests) == 1
            prompt_payload = json.dumps(server.requests[0].body.get("input"), ensure_ascii=False)
        finally:
            await adapter.aclose()

    assert "pytest -q backend/tests/test_memory_generation.py" in prompt_payload
    assert "V1_EXACT_RESULT passed" in prompt_payload
    assert "sk-v1secret1234567890abcdef" not in prompt_payload
    assert "[REDACTED_SECRET]" in prompt_payload
    assert "PENDING_ONLY_COMMAND" in prompt_payload
    assert "STALE_PENDING_SUMMARY_MUST_NOT_LEAK" not in prompt_payload
    assert "call-done-1" in prompt_payload
    assert "call-pending-2" in prompt_payload
    assert "BLOCKS_ONLY_PATH.py" in prompt_payload
    assert "BLOCKS_ONLY_FILE_SUMMARY" in prompt_payload
    assert "call-blocks-only-3" in prompt_payload


@pytest.mark.skipif(not Path(".git").exists(), reason="requires git")
def test_v2_source_disable_and_sole_deletion_emit_delete_diff_and_trigger_consolidation(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from backend.memory.generation import PHASE2_WORKSPACE_DIFF_FILE
    from backend.memory.settings import MemorySettings, MemoryVersion

    memory_root = tmp_path / "memory"
    monkeypatch.setattr("backend.memory.file_memory.MEMORY_DIR", memory_root)
    monkeypatch.setattr("backend.memory.generation.PHASE2_SUCCESS_COOLDOWN_SECONDS", 0)
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    (workspace / ".git").mkdir()

    conversations_dir = tmp_path / "conversations"
    repo_writer = ConversationRepository(conversations_dir)
    stale_time = _iso(int(time.time()) - 7 * 60 * 60)
    sources = {
        "conv_forget111111": "FACT_TO_FORGET revoked source memory",
        "conv_keep222222": "FACT_TO_KEEP retained source memory",
    }
    for conv_id, content in sources.items():
        record = repo_writer.create_conversation(conversation_id=conv_id, workspace_root=str(workspace))
        record.transcript = [
            {"id": f"u-{conv_id}", "role": "user", "content": content},
            {"id": f"a-{conv_id}", "role": "assistant", "content": f"Stored {content}."},
        ]
        repo_writer.save_conversation(record)
        manifest_path = repo_writer._manifest_path_for(conv_id)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["metadata"]["updated_at"] = stale_time
        manifest["metadata"]["content_updated_at"] = stale_time
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    class _FakeV2LLM:
        async def simple_chat(self, messages: list[Any], *, max_tokens: int | None = None) -> str:
            text = json.dumps([item.content for item in messages], ensure_ascii=False)
            fact = "FACT_TO_FORGET" if "FACT_TO_FORGET" in text else "FACT_TO_KEEP"
            slug = "forget" if fact == "FACT_TO_FORGET" else "keep"
            return json.dumps({"rollout_summary": f"Summary for {fact}", "rollout_slug": slug})

    observed_diffs: list[str] = []
    commit_without_changes_calls = 0

    async def consolidate(**kwargs: Any) -> None:
        root = Path(kwargs["memory_root"])
        observed_diffs.append((root / PHASE2_WORKSPACE_DIFF_FILE).read_text(encoding="utf-8"))
        summaries = sorted(path.read_text(encoding="utf-8") for path in (root / "rollout_summaries").glob("*.md"))
        retained_facts = [fact for fact in ("FACT_TO_FORGET", "FACT_TO_KEEP") if any(fact in s for s in summaries)]
        bullet_block = "\n".join(f"- {fact}" for fact in retained_facts) or "- None"
        (root / "memory_summary.md").write_text(
            "v1\n\n"
            "## User Profile\n- Profile\n\n"
            "## User preferences\n"
            f"{bullet_block}\n\n"
            "## General Tips\n- None\n\n"
            "## What's in Memory\n"
            f"{bullet_block}\n",
            encoding="utf-8",
        )

    monkeypatch.setattr("backend.memory.generation.run_memory_consolidation_agent", consolidate)

    repo = ConversationRepository(conversations_dir)
    coordinator = MemoryGenerationCoordinator(
        repository=repo,
        llm=_FakeV2LLM(),
        workspace_root=workspace,
        settings=MemorySettings(version=MemoryVersion.V2),
    )
    original_no_change = coordinator._commit_phase2_without_changes

    def count_no_change(*args: Any, **kwargs: Any) -> bool:
        nonlocal commit_without_changes_calls
        commit_without_changes_calls += 1
        return original_no_change(*args, **kwargs)

    monkeypatch.setattr(coordinator, "_commit_phase2_without_changes", count_no_change)

    asyncio.run(coordinator.run_startup(current_conversation_id="conv_current999999"))
    assert len(observed_diffs) == 1
    live_root = coordinator.memory_root
    initial_summary = (live_root / "memory_summary.md").read_text(encoding="utf-8")
    assert "FACT_TO_FORGET" in initial_summary and "FACT_TO_KEEP" in initial_summary

    # Disable one source while keeping the other: pure deletion must reach Phase 2 diff & agent.
    assert repo.update_memory_mode("conv_forget111111", "disabled") is not None
    asyncio.run(coordinator._run_phase2())
    assert len(observed_diffs) == 2
    assert commit_without_changes_calls == 0
    assert "\n- D rollout_summaries/" in observed_diffs[1]
    assert "deleted file mode" in observed_diffs[1] and "FACT_TO_FORGET" in observed_diffs[1]
    after_partial = (live_root / "memory_summary.md").read_text(encoding="utf-8")
    assert "FACT_TO_FORGET" not in after_partial and "FACT_TO_KEEP" in after_partial

    # Delete the sole remaining source: pure deletion must again emit D diff and clear summary.
    assert repo.delete_conversation("conv_keep222222") is True
    asyncio.run(coordinator._run_phase2())
    assert len(observed_diffs) == 3
    assert commit_without_changes_calls == 0
    assert "\n- D rollout_summaries/" in observed_diffs[2]
    assert "FACT_TO_KEEP" in observed_diffs[2]
    after_sole = (live_root / "memory_summary.md").read_text(encoding="utf-8")
    assert "FACT_TO_FORGET" not in after_sole and "FACT_TO_KEEP" not in after_sole
    assert list((live_root / "rollout_summaries").glob("*.md")) == []

    # Subsequent unchanged Phase 2 once baseline matches empty workspace uses no-change commit.
    asyncio.run(coordinator._run_phase2())
    assert len(observed_diffs) == 3
    assert commit_without_changes_calls == 1


def test_phase1_crash_recovery_marks_partial_external_transcript_polluted_without_blocking_explicit_reenable(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from backend.memory.settings import MemorySettings

    monkeypatch.setattr("backend.memory.file_memory.MEMORY_DIR", tmp_path / "memory")
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    repository = ConversationRepository(tmp_path / "conversations")
    stale_time = _iso(int(time.time()) - 7 * 60 * 60)

    crashed = repository.create_conversation(
        conversation_id="conv_crashed_partial",
        workspace_root=str(workspace),
        memory_mode="enabled",
        transcript=[
            {"id": "u-crash", "role": "user", "content": "Fetch external docs"},
            {
                "id": "a-crash",
                "role": "assistant",
                "content": "",
                "terminal_status": "partial",
                "termination_reason": "run_in_progress",
                "tool_calls": [
                    {"id": "tc-1", "name": "mcp__ext__docs", "status": "success"},
                ],
            },
        ],
    )
    reenabled = repository.create_conversation(
        conversation_id="conv_explicit_reenable",
        workspace_root=str(workspace),
        memory_mode="enabled",
        transcript=[
            {"id": "u-re", "role": "user", "content": "Explicitly re-enabled thread"},
            {
                "id": "a-re",
                "role": "assistant",
                "content": "Done",
                "terminal_status": "completed",
                "tool_calls": [
                    {"id": "tc-2", "name": "web_search", "status": "success"},
                ],
            },
        ],
    )
    for conv_id in (crashed.id, reenabled.id):
        manifest_path = repository._manifest_path_for(conv_id)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["metadata"]["updated_at"] = stale_time
        manifest["metadata"]["content_updated_at"] = stale_time
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    # Simulate an older Stage 1 output for the crashed conversation that must be evicted.
    llm = _FakeLLM()

    async def consolidate(**kwargs: Any) -> None:
        root = Path(kwargs["memory_root"])
        (root / "MEMORY.md").write_text("# Memory\n", encoding="utf-8")
        (root / "memory_summary.md").write_text("v1\nRecovered memory\n", encoding="utf-8")

    monkeypatch.setattr("backend.memory.generation.run_memory_consolidation_agent", consolidate)
    coordinator = MemoryGenerationCoordinator(
        repository=repository,
        llm=llm,
        workspace_root=workspace,
        settings=MemorySettings(disable_on_external_context=True),
    )
    stale_claim = coordinator.store.claim_stage1(
        thread_id=crashed.id,
        source_revision=0,
        worker_id="prior",
        lease_seconds=60,
        retry_limit=3,
        max_running_jobs=8,
    )
    assert stale_claim is not None
    assert coordinator.store.complete_stage1(
        stale_claim,
        raw_memory="old crashed fact",
        rollout_summary="old summary",
        rollout_slug="old",
        source_updated_at=100,
    )

    asyncio.run(coordinator.run_startup(current_conversation_id="conv_active999"))

    reloaded_crashed = repository.get_conversation(crashed.id)
    assert reloaded_crashed is not None
    assert reloaded_crashed.memory_mode == "polluted"
    assert reloaded_crashed.memory_polluted is True
    assert reloaded_crashed.memory_pollution_sources == ["mcp__ext__docs"]

    outputs = coordinator.store.list_stage1_outputs(limit=10, max_unused_days=36500)
    assert [item.thread_id for item in outputs] == [reenabled.id]
