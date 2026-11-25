"""Production SDK and ContextBuilder against real local/Source attachments."""
from __future__ import annotations

from contextlib import aclosing
from dataclasses import replace
from types import SimpleNamespace
import os

import pytest

from backend.agent.context import ContextBuilder
from backend.agent.environment_prompt import load_environment_project_instructions
from backend.agent.environment_selection import TurnEnvironmentRequest, TurnEnvironmentSelection, TurnEnvironmentSnapshot
from backend.agent.run_context import RunContext
from backend.agent.runtime import AgentRuntime
from backend.agent.state import AgentState
from backend.config import AgentSettings
from backend.llm.base import LLMAdapter, LLMMessage, StreamEvent, StreamEventType
from backend.sdk import create_session, create_tool_registry
from backend.tests.test_executor_tool_admission import executor_host
from backend.tests.test_executor_tool_admission import batch


class CaptureModel(LLMAdapter):
    def __init__(self):
        self.requests = []

    async def simple_chat(self, messages, **kwargs):
        raise AssertionError("No auxiliary model request expected")

    async def stream_chat(self, messages, tools=None, metadata=None):
        self.requests.append(messages)
        yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content="Captured the accepted environment.", phase="final_answer")
        yield StreamEvent(type=StreamEventType.DONE)


@pytest.mark.asyncio
async def test_context_builder_reads_selected_project_docs_and_git_without_controller_workspace(executor_host, tmp_path, monkeypatch):
    host = executor_host
    target = tmp_path / "selected-target"
    target.mkdir()
    (target / ".git").mkdir()
    (target / "AGENTS.override.md").write_text("TARGET_OVERRIDE_ONLY", encoding="utf-8")
    (target / "AGENTS.md").write_text("TARGET_ORDINARY_MUST_NOT_WIN", encoding="utf-8")
    (host.workspace / "AGENTS.md").write_text("CONTROLLER_PROJECT_MUST_NOT_LEAK", encoding="utf-8")
    identity = host.environments.primary().selection.environment_id
    request = TurnEnvironmentRequest(identity, target.as_uri(), (target.as_uri(),))
    await host.owner.update_selections((TurnEnvironmentSelection.from_request(request),))
    captured = await host.owner.snapshot()
    host.context.run_context.turn_environments = captured
    builder = ContextBuilder(workspace_root=host.workspace)
    builder.bind_tool_context(host.context)
    try:
        await builder._ensure_environment_project_instructions()
        await builder._ensure_git_status_context(host.workspace)
        state = AgentState(user_message="Use the selected executor", workspace_root=host.workspace)
        def forbidden_host_read(*args):
            pytest.fail("A captured executor must not discover controller shell or project details")
        monkeypatch.setattr("backend.agent.prompting.build_static_environment_info", forbidden_host_read)
        state.workspace_context = SimpleNamespace(get_project_summary=forbidden_host_read)
        prompt = "\n".join(message.content for message in builder._render_prompt_messages(state, host.workspace))
        assert "TARGET_OVERRIDE_ONLY" in prompt
        assert "CONTROLLER_PROJECT_MUST_NOT_LEAK" not in prompt
        assert "TARGET_ORDINARY_MUST_NOT_WIN" not in prompt
        assert builder._git_status_workspace == target.as_uri()
        assert "host_environment" not in {section["name"] for section in state.prompt_context["prompt_section_summary"]["sections"]}
        xml = builder._build_environment_context_xml(state)
        assert str(target) in xml and str(host.workspace) not in xml
        assert (await load_environment_project_instructions(captured, max_bytes=6)).text == "TARGET"
    finally:
        await captured.aclose()


@pytest.mark.asyncio
async def test_empty_captured_environment_prompt_never_uses_host_paths_or_shell(executor_host, monkeypatch):
    host = executor_host
    host.context.run_context.turn_environments = TurnEnvironmentSnapshot()
    builder = ContextBuilder(workspace_root=host.workspace)
    builder.bind_tool_context(host.context)
    state = AgentState(user_message="Observe no executor", workspace_root=host.workspace)
    await builder._ensure_environment_project_instructions()
    await builder._ensure_git_status_context(host.workspace)
    monkeypatch.setattr("backend.agent.prompting.build_static_environment_info",
        lambda *args: pytest.fail("An empty captured environment must not discover a host shell"))
    prompt = builder._build_prompt_parts(state, host.workspace)
    assert "Host Environment" not in prompt.render_system()
    xml = builder._build_environment_context_xml(state)
    assert "<environment " not in xml and "<environments>" not in xml
    assert "<cwd>" not in xml and "<shell>" not in xml and "<filesystem>" not in xml
    assert builder._git_status_context == ""


def test_prompt_without_executor_snapshot_retains_host_context(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.agent.prompting.build_static_environment_info", lambda *_: "HOST_ENVIRONMENT")
    state = AgentState(user_message="local input", workspace_root=tmp_path)
    state.workspace_context = SimpleNamespace(get_project_summary=lambda: "HOST_PROJECT")
    builder = ContextBuilder(workspace_root=tmp_path)
    prompt = builder._build_prompt_parts(state, tmp_path).render_system()
    assert "HOST_ENVIRONMENT" in prompt and "HOST_PROJECT" in prompt


@pytest.mark.asyncio
async def test_project_docs_share_budget_across_original_ready_attachments(executor_host, tmp_path):
    host = executor_host
    source = os.environ.get("MINICODE_SOURCE_EXECUTOR")
    if source is None:
        pytest.skip("requires an explicitly selected owned Source exec-server peer for the second attachment")
    first, second = tmp_path / "first", tmp_path / "second"
    for directory, text in ((first, "FIRST_"), (second, "SECOND_")):
        directory.mkdir()
        (directory / ".git").mkdir()
        (directory / "AGENTS.md").write_text(text, encoding="utf-8")
    source_home = tmp_path / "second-source-home"
    source_home.mkdir()
    host.manager.upsert({"id": "second", "program": source,
        "args": ["exec-server", "--listen", "stdio", "--concurrent-requests", "4"],
        "cwd": str(second), "env": {"CODEX_HOME": str(source_home)}})
    identity = host.environments.primary().selection.environment_id
    await host.owner.update_selections(tuple(TurnEnvironmentSelection.from_request(TurnEnvironmentRequest(name,
        directory.as_uri(), (directory.as_uri(),))) for name, directory in ((identity, first), ("second", second))))
    async with await host.owner.snapshot() as snapshot:
        text = (await load_environment_project_instructions(snapshot, max_bytes=8)).text
        assert f"for `{identity}` with root" in text and "for `second` with root" in text
        assert "FIRST_" in text and text.endswith("SE") and "SECOND_" not in text


@pytest.mark.asyncio
async def test_compaction_restores_real_target_bytes_without_reauthorizing_discarded_reads(executor_host, tmp_path):
    host = executor_host
    target = tmp_path / "compaction-target"
    target.mkdir()
    (target / "same-name.txt").write_text("REAL_TARGET_RESTORED_BYTES", encoding="utf-8")
    (host.workspace / "same-name.txt").write_text("CONTROLLER_FILE_MUST_NOT_RESTORE", encoding="utf-8")
    identity = host.environments.primary().selection.environment_id
    await host.owner.update_selections((TurnEnvironmentSelection.from_request(TurnEnvironmentRequest(identity,
        target.as_uri(), (target.as_uri(),))),))
    captured = await host.owner.snapshot()
    host.context.run_context.turn_environments = captured
    builder = ContextBuilder(workspace_root=host.workspace)
    builder.bind_tool_context(host.context)
    host.builder = builder
    host.context.metadata["_executor_read_file_hashes"] = builder.executor_read_file_hashes()
    host.context.metadata["_executor_observed_files"] = builder.executor_observed_files()
    try:
        _, result, _ = await batch(host, "read_file", {"file_path": "same-name.txt"})
        assert not result["is_error"], result
        assert builder.executor_read_file_hashes() and builder.executor_observed_files()
        await builder._ensure_environment_project_instructions()
        builder._install_compacted_history([LLMMessage(role="user", content="Preserved summary")],
            removed_prefix=0, recent_count=0, restore_state=host.state)
        await builder._restore_executor_files_after_compaction(host.state)
        assert not builder.executor_read_file_hashes()
        assert builder._workspace_root == host.workspace
        notes = "\n".join(note["content"] for note in builder._persistent_notes)
        assert "REAL_TARGET_RESTORED_BYTES" in notes and "CONTROLLER_FILE_MUST_NOT_RESTORE" not in notes
        cold = ContextBuilder(workspace_root=host.workspace)
        cold.load_snapshot(builder.export_snapshot())
        assert cold.executor_read_file_hashes() == {} and cold.executor_observed_files() == {}
    finally:
        await captured.aclose()


@pytest.mark.asyncio
async def test_sdk_session_and_fork_keep_actual_attachment_after_same_id_registry_replacement(executor_host, tmp_path):
    host = executor_host
    model = CaptureModel()
    runtime = AgentRuntime(metrics_file=tmp_path / "sdk-runtime/metrics.jsonl", enable_lease_heartbeat=False)
    original = host.environments.primary().environment
    identity = host.environments.primary().selection.environment_id
    request = TurnEnvironmentRequest(identity, host.workspace.as_uri(), (host.workspace.as_uri(),))
    config = replace(host.snapshot.config, agent=AgentSettings(code_mode_only=False, max_iterations=2))
    parent = create_session(session_id="actual-env-parent", workspace_root=host.workspace,
        llm=model, config=config, tool_registry=create_tool_registry(), artifact_store=host.context.artifact_store,
        permission_context=host.context.permission, run_context=RunContext(agent_runtime=runtime),
        environment_manager=host.manager, environment_requests=(request,))
    child = None

    async def collect(stream):
        async with aclosing(stream):
            events = [event async for event in stream]
        assert next(event for event in reversed(events) if event.type == "done").data["status"] == "completed", events

    try:
        await collect(parent.query("Capture original executor"))
        assert parent._thread_environments is not None and not parent._thread_environments.closed
        child = parent.fork(session_id="actual-env-child")
        if identity != "local":
            replacement = host.manager.upsert({"id": identity, "program": "minicode-owned-unused-replacement"})
            assert replacement is not original
        await parent.aclose()
        await collect(child.query("Use the inherited original executor"))
        async with await child._thread_environments.snapshot() as captured:
            assert captured.primary().environment is original
        assert len(model.requests) == 2
        assert all(any("<environment_context>" in message.content for message in messages) for messages in model.requests)
    finally:
        if child is not None:
            await child.aclose()
        await parent.aclose()
        runtime.close(release_lease=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("executor_host", ["local"], indirect=True)
@pytest.mark.parametrize("stage", ["process/start", "process/write", "body", "ok"])
async def test_environment_hook_deadline_covers_start_write_and_body_and_retains_late_cleanup(
    executor_host, tmp_path, stage
):
    import asyncio
    import shutil
    import sys
    import time
    from backend.agent.environment_selection import EnvironmentConfigState
    from backend.hooks.environment import with_tool_environment_hooks
    from backend.tests.test_environments import PEER
    from backend.tests.test_hooks_contract import _python_hook_command

    host = executor_host
    peer = tmp_path / "delayed_peer.py"
    peer_text = PEER.read_text(encoding="utf-8")
    if stage in {"process/start", "process/write"}:
        peer_text = peer_text.replace(
            "def call(method, params):\n",
            f"def call(method, params):\n    if method == {stage!r}:\n        __import__('time').sleep(0.7)\n",
        )
    if os.name != "nt":
        peer_text = peer_text.replace("else {}))", 'else {"start_new_session": True}))')
        peer_text = peer_text.replace(
            'state["child"].terminate()',
            '__import__("os").killpg(state["child"].pid, __import__("signal").SIGTERM)',
        )
    peer.write_text(peer_text, encoding="utf-8")
    script = host.workspace / "hook.py"
    script.write_text(
        "import sys,time\nfrom pathlib import Path\n"
        "sys.stdin.readline()\n"
        + ("time.sleep(0.7)\n" if stage == "body" else "")
        + "Path('completed').write_text('hook completed')\n"
        "print('{}', flush=True)\n",
        encoding="utf-8",
    )
    command, _shell = _python_hook_command(script)
    shell_name = "powershell" if sys.platform == "win32" else "bash"
    shell_path = shutil.which("powershell" if sys.platform == "win32" else "bash") or shutil.which("sh")
    assert shell_path
    host.manager.upsert(
        {
            "id": "delayed",
            "program": sys.executable,
            "args": [str(peer)],
            "cwd": str(host.workspace),
            "env": {"MINICODE_TEST_SHELL_NAME": shell_name, "MINICODE_TEST_SHELL_PATH": shell_path},
        }
    )
    hook_timeout = 3.0 if stage == "ok" else 0.2
    config = replace(
        host.environments.primary().config,
        environment_hooks={
            "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": command, "timeout": hook_timeout}]}]
        },
    )
    cwd = host.workspace.as_uri()
    request = TurnEnvironmentRequest("delayed", cwd, (cwd,), EnvironmentConfigState.ready(config))
    await host.owner.update_selections((TurnEnvironmentSelection.from_request(request),))
    async with await host.owner.snapshot() as snapshot:
        host.context.run_context.turn_environments = snapshot
        hook_manager = with_tool_environment_hooks(host.context, snapshot.turn_environments())
        started = time.monotonic()
        result = await asyncio.wait_for(hook_manager.run_pre_tool("Bash", {"command": "echo audit"}), timeout=4.5)
        elapsed = time.monotonic() - started
        if stage == "ok":
            assert not result.failed, result
            assert (host.workspace / "completed").exists()
        else:
            assert result.failed
            assert any("timed out" in err for err in result.errors), result
            assert elapsed < 0.55, elapsed
            assert not (host.workspace / "completed").exists()
        delayed_env = host.manager.get_environment("delayed")
        assert delayed_env is not None
        async with asyncio.timeout(3.5):
            while delayed_env.client.cleanup_tasks:
                await asyncio.gather(*tuple(delayed_env.client.cleanup_tasks), return_exceptions=True)
        assert not delayed_env.client.processes
        assert not (host.workspace / "completed").exists() if stage != "ok" else True


@pytest.mark.asyncio
async def test_ancestor_project_instruction_probes_run_concurrently_in_root_to_cwd_order(tmp_path):
    import asyncio
    import time
    from types import SimpleNamespace
    from backend.agent.environment_selection import EnvironmentConfig, EnvironmentConfigState, TurnEnvironment, TurnEnvironmentRequest, TurnEnvironmentSelection
    from backend.sandbox.policy import PermissionProfile

    repo = tmp_path / "repo"
    cursor = repo
    expected_layers: list[str] = []
    (repo / ".git").mkdir(parents=True)
    for depth in range(13):
        if depth > 0:
            cursor = cursor / f"dir_{depth}"
            cursor.mkdir()
        if depth == 5:
            (cursor / "AGENTS.override.md").write_text(f"OVERRIDE_L{depth}", encoding="utf-8")
            (cursor / "AGENTS.md").write_text(f"SHADOWED_L{depth}", encoding="utf-8")
            expected_layers.append(f"OVERRIDE_L{depth}")
        else:
            (cursor / "AGENTS.md").write_text(f"LAYER_{depth}", encoding="utf-8")
            expected_layers.append(f"LAYER_{depth}")

    from pathlib import Path
    from backend.workspace.executor_paths import ExecutorPath
    from backend.workspace.executor_service import ExecutorRpcError

    active_probes = 0
    max_in_flight = 0

    class _ConcurrentFS:
        async def get_metadata(self, uri: str, sandbox=None):
            nonlocal active_probes, max_in_flight
            active_probes += 1
            max_in_flight = max(max_in_flight, active_probes)
            try:
                await asyncio.sleep(0.04)
                local = Path(ExecutorPath.parse(uri).native)
                if not local.exists():
                    raise ExecutorRpcError(-32004, "No such file or directory")
                return {"isFile": local.is_file(), "isDirectory": local.is_dir()}
            finally:
                active_probes -= 1

        async def read_file(self, uri: str, sandbox=None):
            local = Path(ExecutorPath.parse(uri).native)
            return local.read_bytes()

    cwd_uri = cursor.as_uri()
    req = TurnEnvironmentRequest("local", cwd_uri, (cwd_uri,), EnvironmentConfigState.ready(
        EnvironmentConfig(PermissionProfile.disabled(), (cwd_uri,), sandbox_mode="danger-full-access")))
    selection = TurnEnvironmentSelection.from_request(req)
    scope = SimpleNamespace(platform_os=None, has_full_disk_read_access=lambda: True)

    class _Snap:
        def turn_environments(self):
            return (SimpleNamespace(selection=selection, permission_scope=scope, environment=SimpleNamespace(filesystem=_ConcurrentFS())),)

    started = time.monotonic()
    instructions = await load_environment_project_instructions(_Snap())
    elapsed = time.monotonic() - started

    assert max_in_flight >= 8, f"expected concurrent ancestor probes, got max_in_flight={max_in_flight}"
    assert elapsed < 0.65, f"expected bounded concurrent duration, took {elapsed:.3f}s"
    assert instructions.text.split("\n\n") == expected_layers
    assert "SHADOWED_L5" not in instructions.text

    # Failure during concurrent probe cancels and drains remaining sibling tasks cleanly.
    call_count = 0
    leaked_tasks: list[asyncio.Task[object]] = []

    class _FailingFS(_ConcurrentFS):
        async def get_metadata(self, uri: str, sandbox=None):
            nonlocal call_count
            call_count += 1
            if "AGENTS.override.md" in uri and call_count > 1:
                if "dir_3" in uri:
                    raise ExecutorRpcError(-32000, "unexpected transport failure")
                await asyncio.sleep(0.2)
            return await super().get_metadata(uri, sandbox=sandbox)

    sandbox_scope = SimpleNamespace(
        platform_os=None,
        has_full_disk_read_access=lambda: False,
        sandbox_context=lambda: {"permissions": {"type": "read-only"}},
    )

    class _FailSnap:
        def turn_environments(self):
            return (SimpleNamespace(selection=selection, permission_scope=sandbox_scope, environment=SimpleNamespace(filesystem=_FailingFS())),)

    before_tasks = set(asyncio.all_tasks())
    with pytest.raises(ExecutorRpcError, match="unexpected transport failure"):
        await load_environment_project_instructions(_FailSnap())
    await asyncio.sleep(0)
    after_tasks = set(asyncio.all_tasks()) - before_tasks
    leaked_tasks.extend(task for task in after_tasks if not task.done())
    assert not leaked_tasks
