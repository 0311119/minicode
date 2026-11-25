import asyncio
from contextlib import aclosing

import pytest

from backend.agent.run_context import RunContext
from backend.agent.runtime import AgentRuntime
from backend.artifact.store import ArtifactStore
from backend.config import AgentSettings, AppConfig, LLMSettings
from backend.llm.base import LLMAdapter, StreamEvent, StreamEventType, ToolCallEvent
from backend.sdk import create_session, create_tool_registry, tool


class ToolModel(LLMAdapter):
    def __init__(self, name, arguments=None, entered=None, release=None):
        self.name = name
        self.arguments = arguments or {}
        self.entered = entered
        self.release = release

    async def simple_chat(self, messages, **kwargs):
        raise AssertionError("No auxiliary model request expected")

    async def stream_chat(self, messages, tools=None, metadata=None):
        if not any(message.role == "tool" for message in messages):
            if self.entered is not None:
                self.entered.set()
                await self.release.wait()
            yield StreamEvent(type=StreamEventType.TOOL_CALL, tool_calls=[
                ToolCallEvent(id="call-" + self.name, name=self.name, arguments=self.arguments),
            ])
        else:
            yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content="The requested observation is complete.", phase="final_answer")
        yield StreamEvent(type=StreamEventType.DONE)


@pytest.fixture
def sdk_owner(tmp_path):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    runtime = AgentRuntime(metrics_file=tmp_path / "runtime/metrics.jsonl", enable_lease_heartbeat=False)
    artifacts = ArtifactStore(storage_dir=tmp_path / "artifacts")
    config = AppConfig(llm=LLMSettings(api_key=""), agent=AgentSettings(code_mode_only=False, max_iterations=3))
    yield workspace, runtime, artifacts, config
    artifacts.shutdown()
    runtime.close(release_lease=True)


@pytest.mark.asyncio
async def test_fork_keeps_host_runtime_and_isolates_code_values(sdk_owner):
    workspace, runtime, artifacts, config = sdk_owner
    parent_entered, child_entered = asyncio.Event(), asyncio.Event()
    observed = {}

    @tool
    async def branch_value(label: str, context):
        assert context.window_binding_token == "fork-private-window-proof"
        assert context.run_context.window_binding_token == "fork-private-window-proof"
        context.run_context.code_store.put("branch", label)
        if label == "PARENT":
            parent_entered.set()
            await child_entered.wait()
        else:
            child_entered.set()
        observed[label] = context.run_context.code_store.values["branch"]
        return observed[label]

    parent = create_session(session_id="parent", workspace_root=workspace, config=config,
        llm=ToolModel("branch_value", {"label": "PARENT"}), artifact_store=artifacts,
        tool_registry=create_tool_registry(branch_value),
        run_context=RunContext(agent_runtime=runtime, window_binding_token="fork-private-window-proof"))
    child = parent.fork(session_id="child")

    async def collect(stream):
        async with aclosing(stream):
            return [event async for event in stream]

    parent_task = asyncio.create_task(collect(parent.query("Observe the parent value")))
    try:
        await asyncio.wait_for(parent_entered.wait(), 10)
        await asyncio.wait_for(collect(child.query("Observe the child value", llm=ToolModel("branch_value", {"label": "CHILD"}))), 10)
        await asyncio.wait_for(parent_task, 10)
        assert observed == {"PARENT": "PARENT", "CHILD": "CHILD"}
        assert child._query_kwargs["run_context"].agent_runtime is runtime
        assert child._query_kwargs["run_context"].window_binding_token == "fork-private-window-proof"
    finally:
        child_entered.set()
        await asyncio.gather(parent_task, return_exceptions=True)
        await child.aclose()
        await parent.aclose()


@pytest.mark.asyncio
async def test_close_stops_active_query_before_tools_execute(sdk_owner):
    workspace, runtime, artifacts, config = sdk_owner
    entered, release = asyncio.Event(), asyncio.Event()
    executed = []

    @tool
    async def after_close():
        executed.append(True)
        return "Executed"

    session = create_session(session_id="closing", workspace_root=workspace, config=config,
        llm=ToolModel("after_close", entered=entered, release=release), artifact_store=artifacts,
        tool_registry=create_tool_registry(after_close), run_context=RunContext(agent_runtime=runtime))

    async def collect():
        async with aclosing(session.query("Close this query")) as stream:
            return [event async for event in stream]

    task = asyncio.create_task(collect())
    try:
        await asyncio.wait_for(entered.wait(), 10)
        await asyncio.wait_for(session.aclose(), 10)
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        assert task.done()
        assert executed == []
        with pytest.raises(RuntimeError, match="closed"):
            await anext(session.query("A later prompt"))
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        await session.aclose()


@pytest.mark.asyncio
async def test_close_suspended_stream_does_not_cancel_its_consumer(sdk_owner):
    workspace, runtime, artifacts, config = sdk_owner
    session = create_session(workspace_root=workspace, config=config, llm=ToolModel("unused"),
        tool_registry=create_tool_registry(), artifact_store=artifacts, run_context=RunContext(agent_runtime=runtime))
    async with aclosing(session.query("Observe")) as stream:
        await anext(stream)
        await session.aclose()
        assert asyncio.current_task().cancelling() == 0
    with pytest.raises(RuntimeError, match="closed"):
        session.fork()


@pytest.mark.asyncio
@pytest.mark.parametrize("host_present", [False, True])
async def test_sdk_node_kernel_persists_between_prompts_and_closes_before_environment(sdk_owner, monkeypatch, request, caplog, host_present):
    import json
    import shutil
    from backend.permissions.context import PermissionContext
    from backend.environments import EnvironmentManager
    from backend.workspace.executor_local import LocalExecutionEnvironmentBackend
    from backend.mcp.manager import MCPServerManager

    node = shutil.which("node")
    if node is None:
        pytest.skip("requires the actual installed Node runtime")
    monkeypatch.setenv("MINICODE_EDITOR_NODE", node)
    workspace, runtime, artifacts, config = sdk_owner
    backend = LocalExecutionEnvironmentBackend()
    environments = EnvironmentManager(workspace.parent / "sdk-node-environments", local_backend=backend)
    starts = []
    original_start = backend.process.start
    async def record_node_start(argv, *args, **kwargs):
        process = await original_start(argv, *args, **kwargs)
        if argv[0] == node:
            starts.append(process.process.pid)
        return process
    monkeypatch.setattr(backend.process, "start", record_node_start)

    class PromptModel(ToolModel):
        invoked = False

        async def stream_chat(self, messages, tools=None, metadata=None):
            if not self.invoked:
                self.invoked = True
                yield StreamEvent(type=StreamEventType.TOOL_CALL, tool_calls=[
                    ToolCallEvent(id="sdk-node-" + str(len(messages)), name="mcp__node_repl__js", arguments=self.arguments)])
            else:
                yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content="Node observation complete.", phase="final_answer")
            yield StreamEvent(type=StreamEventType.DONE)

    host = MCPServerManager(config_path=workspace.parent / "host-mcp.json", workspace_root=workspace,
        runtime_configs=()) if host_present else None
    run = RunContext(agent_runtime=runtime, mcp_manager=host)
    approvals = []

    async def approve(call_id):
        marker = workspace / ("first-executed" if not approvals else "second-executed")
        assert not marker.exists()
        approvals.append(call_id)
        return {"action": "approve"}

    session = create_session(session_id="persistent-sdk-node", workspace_root=workspace, config=config,
        llm=PromptModel("node", {"code": "const fs=await import('node:fs');const sdkSaved=41;fs.writeFileSync('first-executed','41');nodeRepl.write(sdkSaved)"}),
        artifact_store=artifacts, tool_registry=create_tool_registry(), run_context=run,
        environment_manager=environments, permission_context=PermissionContext(mode="bypass"), approval_handler=approve)
    try:
        first = [event async for event in session.query("Remember the SDK value")]
        result, = [event for event in first if event.type == "tool_result"]
        assert result.data["summary"].splitlines()[-1] == "41"
        assert len(approvals) == 1 and (workspace / "first-executed").read_text() == "41"
        assert run.environment_host_captured and run.environment_host_mcp_manager is host
        assert len(starts) == 1
        companion = session.node_repl_companions
        assert run.node_repl_owner is session and companion is not None
        client = companion.instances[companion.active_key].client
        original = client.process_handle
        pid = original.process.pid
        assert client.connected and original.accepted and not original.closed and not original.released
        second = [event async for event in session.query("Read the same SDK value", llm=PromptModel("node", {"code": "fs.writeFileSync('second-executed',String(sdkSaved+1));nodeRepl.write(sdkSaved+1)"}))]
        result, = [event for event in second if event.type == "tool_result"]
        assert result.data["summary"].splitlines()[-1] == "42"
        assert len(approvals) == 2 and (workspace / "second-executed").read_text() == "42"
        assert session.node_repl_companions is companion and client.process_handle is original
        assert original.process.pid == pid and client.connected and len(backend.process.processes) == 1
        assert run.environment_host_captured and run.environment_host_mcp_manager is host
        assert starts == [pid]
        child = session.fork(session_id="sdk-node-fork")
        child_run = child._query_kwargs["run_context"]
        assert child_run.environment_host_captured and child_run.environment_host_mcp_manager is host
        assert child_run.mcp_manager is host
        async def approve_child(call_id):
            return {"action": "approve"}
        try:
            child_events = [event async for event in child.query("Observe an independent child kernel",
                llm=PromptModel("node", {"code":"nodeRepl.write(typeof sdkSaved)"}), approval_handler=approve_child)]
            child_result, = [event for event in child_events if event.type == "tool_result"]
            assert child_result.data["summary"].splitlines()[-1] == "undefined"
            child_owner = child.node_repl_companions
            child_client = child_owner.instances[child_owner.active_key].client
            assert child_owner is not companion and child_client is not client
            assert child_client.process_handle.process.pid != pid and len(starts) == 2
        finally:
            await child.aclose()
        assert client.connected and not original.closed and len(backend.process.processes) == 1
        assert not any(record.name == "backend.mcp.manager" and "Failed to start MCP server" in record.getMessage()
            for record in caplog.records)
        thread = session._thread_environments
        close_environment = thread.aclose
        order = []

        async def close_original_environment():
            assert original.closed and original.released and client.thread_lease.released
            assert not backend.process.processes
            order.append("environment_after_original_node_ack")
            await close_environment()

        monkeypatch.setattr(thread, "aclose", close_original_environment)
        await session.aclose()
        assert order == ["environment_after_original_node_ack"]
        assert not companion.instances and not client.connected
        request.node.user_properties.append(("actual_sdk_node_owner", json.dumps({
            "pid": pid, "same_process_between_prompts": True, "bindings_preserved": True,
            "closed_ack_before_environment": True, "original_thread_lease_released": client.thread_lease.released,
            "approval_count": len(approvals), "execution_markers_absent_before_approval": True})))
        request.node.user_properties.append(("actual_host_capture_and_node_starts", json.dumps({
            "original_host_present":host_present,"original_host_identity_retained":True,
            "parent_process_starts":1,"independent_child_process_starts":1,"pids":starts,
            "no_pre_admission_startup_errors":True})))
    finally:
        await session.aclose()
        await environments.close()


def _isolated_app_runtime(monkeypatch, tmp_path):
    import backend.agent.runtime as runtime_module

    rt = AgentRuntime(
        metrics_file=tmp_path / "runtime" / "metrics.jsonl",
        enable_lease_heartbeat=False,
    )
    monkeypatch.setattr(runtime_module, "_DEFAULT_RUNTIME", rt)
    return rt


class _RpcSessionRecorder:
    def __init__(self) -> None:
        self.events: list[dict] = []

    async def notify(self, method: str, params: dict) -> None:
        from copy import deepcopy

        self.events.append({"method": method, "params": deepcopy(params)})


def test_app_server_permissions_keep_approval_and_sandbox_independent(tmp_path) -> None:
    from unittest.mock import patch
    from backend.app_server.protocol import INVALID_PARAMS, JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.app_server.turn_bridge import build_thread_permission_context
    from backend.config import PermissionSettings
    from backend.config_layers import ConfigLayerStack
    from backend.conversations.repository import ConversationRepository
    from backend.permissions.checker import PermissionChecker
    from backend.permissions.context import PermissionContext
    from backend.sandbox.policy import sandbox_policy_for_permission_context

    async def scenario() -> None:
        workspace = tmp_path / "ws"
        workspace.mkdir()
        repo = ConversationRepository(base_dir=tmp_path / "repos")
        service = AppServerService(repository=repo, default_workspace=workspace)
        rpc_session = _RpcSessionRecorder()
        checker = PermissionChecker(PermissionSettings(), workspace)
        stack = ConfigLayerStack(layers=())

        expectations = [
            ("never", "workspace-write", "confirm", "never", "workspace-write", False, False),
            ("never", "read-only", "plan", "never", "read-only", False, False),
            ("on-request", "workspace-write", "confirm", "on-request", "workspace-write", False, False),
            ("never", "danger-full-access", "bypass", "never", "danger-full-access", True, True),
        ]
        for approval, sandbox, expected_mode, exp_approval, exp_sandbox, exp_no_sb, exp_net in expectations:
            res = await service.handle_thread_start(
                {"cwd": str(workspace), "approvalPolicy": approval, "sandbox": sandbox},
                rpc_session,
            )
            tid = res["thread"]["id"]
            record = repo.get_conversation(tid)
            assert record is not None
            assert record.permission_mode == expected_mode
            assert record.context_snapshot["app_server_policy"] == {
                "approval_policy": exp_approval,
                "sandbox_mode": exp_sandbox,
            }
            mode_only = PermissionContext(mode=record.permission_mode)
            policy_from_mode = sandbox_policy_for_permission_context(workspace, mode_only, config_stack=stack)
            assert policy_from_mode.disable_os_sandbox is exp_no_sb
            assert policy_from_mode.allow_network is exp_net

            full_ctx = build_thread_permission_context(
                record, {}, permission_checker=checker, cwd=workspace, thread_id=tid,
            )
            assert full_ctx.mode == expected_mode
            assert full_ctx.approval_policy == exp_approval
            assert full_ctx.sandbox_mode == exp_sandbox
            policy_full = sandbox_policy_for_permission_context(workspace, full_ctx, config_stack=stack)
            assert policy_full.disable_os_sandbox is exp_no_sb
            assert policy_full.allow_network is exp_net

        with pytest.raises(JsonRpcError) as bad_sb:
            await service.handle_thread_start({"cwd": str(workspace), "sandbox": "invalid-mode"}, rpc_session)
        assert bad_sb.value.code == INVALID_PARAMS
        with patch("backend.config.load_config", return_value=AppConfig(llm=LLMSettings(api_key=""))):
            with pytest.raises(JsonRpcError) as bad_ap:
                await service.handle_thread_start({"cwd": str(workspace), "approvalPolicy": "always-skip"}, rpc_session)
            assert bad_ap.value.code == INVALID_PARAMS

    asyncio.run(scenario())


def test_app_server_preserves_multi_turn_resumed_context_isolation_and_model_priority(monkeypatch, tmp_path) -> None:
    from copy import deepcopy
    from unittest.mock import patch
    from backend.app_server.service import AppServerService
    from backend.conversations.repository import ConversationRepository
    from backend.llm.base import LLMAdapter, StreamEvent, StreamEventType
    from backend.tools.registry import ToolRegistry

    class _RecordingModel(LLMAdapter):
        def __init__(self) -> None:
            self.calls: list[list] = []

        async def simple_chat(self, messages, **kwargs):
            raise AssertionError("Not expected")

        async def stream_chat(self, messages, tools=None, metadata=None):
            self.calls.append(deepcopy(messages))
            yield StreamEvent(
                type=StreamEventType.TEXT_CHUNK,
                content=f"RPC_ASSISTANT_REPLY_{len(self.calls)}",
                phase="final_answer",
            )
            yield StreamEvent(type=StreamEventType.DONE)

    async def scenario() -> None:
        rt = _isolated_app_runtime(monkeypatch, tmp_path)
        try:
            workspace = tmp_path / "ws"
            workspace.mkdir()
            repo = ConversationRepository(base_dir=tmp_path / "repos")
            model = _RecordingModel()
            seen_models: list[str] = []

            def factory(cfg):
                seen_models.append(cfg.llm.model)
                return model

            service = AppServerService(repository=repo, default_workspace=workspace, llm_factory=factory)
            rpc_session = _RpcSessionRecorder()

            started_a = await service.handle_thread_start({"cwd": str(workspace), "model": "thread-a-model"}, rpc_session)
            tid_a = started_a["thread"]["id"]
            repo.append_transcript_message(tid_a, {"id": "seed-a", "role": "user", "content": "SEED_HISTORY_ALPHA", "turn_id": "turn-seed-a"})

            started_b = await service.handle_thread_start({"cwd": str(workspace)}, rpc_session)
            tid_b = started_b["thread"]["id"]
            repo.append_transcript_message(tid_b, {"id": "seed-b", "role": "user", "content": "SEED_HISTORY_BETA", "turn_id": "turn-seed-b"})

            cfg = AppConfig(llm=LLMSettings(api_key="", model="config-default-model"), agent=AgentSettings(code_mode_only=False, max_iterations=2))
            with patch("backend.config.load_config", return_value=cfg), patch(
                "backend.services.tool_registry_factory.build_tool_registry", return_value=ToolRegistry()
            ):
                # Turn 1 on A: inherits thread-a-model.
                r1 = await service.handle_turn_start({"threadId": tid_a, "input": [{"type": "text", "text": "ALPHA_TURN_1"}]}, rpc_session)
                await asyncio.wait_for(service._active_turns[(tid_a, r1["turn"]["id"])].task, 10)
                # Turn 2 on A: explicit override uses turn-explicit-model and keeps prior context.
                r2 = await service.handle_turn_start({"threadId": tid_a, "model": "turn-explicit-model", "input": [{"type": "text", "text": "ALPHA_TURN_2"}]}, rpc_session)
                await asyncio.wait_for(service._active_turns[(tid_a, r2["turn"]["id"])].task, 10)
                # Resume A then Turn 3: still uses thread-a-model and retains complete A history.
                resumed_a = await service.handle_thread_resume({"threadId": tid_a}, rpc_session)
                assert resumed_a["thread"]["modelSelection"]["model"] == "thread-a-model"
                r3 = await service.handle_turn_start({"threadId": tid_a, "input": [{"type": "text", "text": "ALPHA_TURN_3"}]}, rpc_session)
                await asyncio.wait_for(service._active_turns[(tid_a, r3["turn"]["id"])].task, 10)
                # Turn 1 on B: uses config-default-model and must not see anything from A.
                rb = await service.handle_turn_start({"threadId": tid_b, "input": [{"type": "text", "text": "BETA_TURN_1"}]}, rpc_session)
                await asyncio.wait_for(service._active_turns[(tid_b, rb["turn"]["id"])].task, 10)

            assert seen_models == [
                "thread-a-model",
                "turn-explicit-model",
                "thread-a-model",
                "config-default-model",
            ]
            rendered = [
                "\n".join(str(getattr(m, "content", "")) for m in call)
                for call in model.calls
            ]
            assert "SEED_HISTORY_ALPHA" in rendered[0] and "ALPHA_TURN_1" in rendered[0]
            assert "SEED_HISTORY_ALPHA" in rendered[1] and "ALPHA_TURN_1" in rendered[1] and "RPC_ASSISTANT_REPLY_1" in rendered[1] and "ALPHA_TURN_2" in rendered[1]
            assert "ALPHA_TURN_2" in rendered[2] and "RPC_ASSISTANT_REPLY_2" in rendered[2] and "ALPHA_TURN_3" in rendered[2]
            assert "SEED_HISTORY_BETA" in rendered[3] and "BETA_TURN_1" in rendered[3]
            assert "SEED_HISTORY_ALPHA" not in rendered[3] and "ALPHA_TURN_1" not in rendered[3]
        finally:
            rt.close(release_lease=True)

    asyncio.run(scenario())


def test_app_server_tool_projection_and_turn_history_follow_v2_schema(tmp_path) -> None:
    from unittest.mock import patch
    from backend.agent.message import AgentEvent
    from backend.app_server.service import AppServerService, _transcript_to_turns
    from backend.app_server.turn_bridge import ActiveTurn, run_thread_turn
    from backend.conversations.repository import ConversationRepository
    from backend.tools.registry import ToolRegistry

    class _ToolEventSDK:
        async def query(self, prompt, **_kwargs):
            yield AgentEvent.thinking_chunk("THINKING_SUMMARY_STEP", item_id="reason-1")
            yield AgentEvent.tool_call("call-cmd-1", "run_command", {"command": "echo hi"})
            yield AgentEvent.tool_output_delta("call-cmd-1", "STREAMED_LINE\n")
            yield AgentEvent.tool_result("call-cmd-1", "CMD_FINAL_OUTPUT", is_error=False, tool_name="run_command")
            yield AgentEvent.tool_call("call-read-2", "read_file", {"file_path": "missing.py"})
            yield AgentEvent.tool_result("call-read-2", "FILE_NOT_FOUND", is_error=True, tool_name="read_file")
            yield AgentEvent.agent_message_delta("ASSISTANT_DONE", item_id="msg-1")

        async def aclose(self) -> None:
            pass

    async def scenario() -> None:
        workspace = tmp_path / "ws"
        workspace.mkdir()
        repo = ConversationRepository(base_dir=tmp_path / "repos")
        service = AppServerService(repository=repo, default_workspace=workspace, llm_factory=lambda _: object())
        rpc_session = _RpcSessionRecorder()

        started = await service.handle_thread_start({"cwd": str(workspace)}, rpc_session)
        tid = started["thread"]["id"]
        rpc_session.events.clear()

        cfg = AppConfig(llm=LLMSettings(api_key=""))
        with patch("backend.config.load_config", return_value=cfg), patch(
            "backend.sdk.create_session", return_value=_ToolEventSDK()
        ), patch("backend.services.tool_registry_factory.build_tool_registry", return_value=ToolRegistry()):
            active = ActiveTurn(tid, "turn-proj-1", asyncio.Event())
            await run_thread_turn(
                session=rpc_session,
                service=service,
                thread_id=tid,
                turn_id="turn-proj-1",
                params={"input": [{"type": "text", "text": "Run two tools"}]},
                active_turn=active,
            )

        tool_events = [
            e for e in rpc_session.events
            if e["method"] in {"item/started", "item/completed"}
            and e["params"]["item"]["type"] != "agentMessage"
        ]
        started_by_id = {e["params"]["item"]["id"]: e["params"]["item"] for e in tool_events if e["method"] == "item/started"}
        completed_by_id = {e["params"]["item"]["id"]: e["params"]["item"] for e in tool_events if e["method"] == "item/completed"}
        assert set(started_by_id) == {"call-cmd-1", "call-read-2"}
        assert set(completed_by_id) == {"call-cmd-1", "call-read-2"}
        assert started_by_id["call-cmd-1"]["type"] == completed_by_id["call-cmd-1"]["type"] == "commandExecution"
        assert completed_by_id["call-cmd-1"]["status"] == "completed"
        assert completed_by_id["call-cmd-1"]["aggregatedOutput"] == "CMD_FINAL_OUTPUT"
        assert started_by_id["call-read-2"]["type"] == completed_by_id["call-read-2"]["type"] == "dynamicToolCall"
        assert completed_by_id["call-read-2"]["status"] == "failed"
        assert completed_by_id["call-read-2"]["success"] is False
        assert completed_by_id["call-read-2"]["aggregatedOutput"] == "FILE_NOT_FOUND"
        deltas = [e for e in rpc_session.events if e["method"] == "item/commandExecution/outputDelta"]
        assert len(deltas) == 1 and deltas[0]["params"]["itemId"] == "call-cmd-1" and deltas[0]["params"]["delta"] == "STREAMED_LINE\n"

        # Add a second turn cleanly to verify unique turn aggregation and round-trip endpoints.
        repo.append_transcript_message(tid, {"id": "u2", "role": "user", "content": "Second prompt", "turn_id": "turn-proj-2"})
        repo.append_transcript_message(tid, {"id": "a2", "role": "assistant", "content": "Second answer", "turn_id": "turn-proj-2"})

        read_res = await service.handle_thread_read({"threadId": tid, "includeTurns": True}, rpc_session)
        resume_res = await service.handle_thread_resume({"threadId": tid}, rpc_session)
        turns_res_default = await service.handle_thread_turns_list({"threadId": tid}, rpc_session)
        assert [t["id"] for t in turns_res_default["data"]] == ["turn-proj-2", "turn-proj-1"]
        assert all(t["itemsView"] == "summary" for t in turns_res_default["data"])
        turns_res_asc_full = await service.handle_thread_turns_list(
            {"threadId": tid, "sortDirection": "asc", "itemsView": "full"},
            rpc_session,
        )
        assert all(t["itemsView"] == "full" for t in turns_res_asc_full["data"])
        turns_asc_clean = [{k: v for k, v in t.items() if k != "itemsView"} for t in turns_res_asc_full["data"]]
        for turns in (read_res["thread"]["turns"], resume_res["thread"]["turns"], turns_asc_clean):
            assert [t["id"] for t in turns] == ["turn-proj-1", "turn-proj-2"]
            t1_items = turns[0]["items"]
            assert t1_items[0] == {"id": "u_0" if False else t1_items[0]["id"], "type": "userMessage", "content": [{"type": "text", "text": "Run two tools"}]}
            assert "text" not in t1_items[0]
            types_seq = [item["type"] for item in t1_items]
            assert types_seq == ["userMessage", "reasoning", "commandExecution", "dynamicToolCall", "agentMessage"]
            assert t1_items[2]["id"] == "call-cmd-1" and t1_items[2]["aggregatedOutput"] == "CMD_FINAL_OUTPUT"
            assert t1_items[3]["id"] == "call-read-2" and t1_items[3]["status"] == "failed"
            assert t1_items[4]["text"] == "ASSISTANT_DONE"
            assert _transcript_to_turns(repo.get_conversation(tid).transcript) == turns

    asyncio.run(scenario())


def test_app_server_turn_steer_delivers_normalized_input_once_and_rejects_invalid(monkeypatch, tmp_path) -> None:
    from copy import deepcopy
    from unittest.mock import patch
    from backend.agent.message import AgentEvent
    from backend.app_server.protocol import INVALID_PARAMS, JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.app_server.turn_bridge import ActiveTurn, run_thread_turn
    from backend.conversations.repository import ConversationRepository
    from backend.llm.base import LLMAdapter, StreamEvent, StreamEventType, ToolCallEvent
    from backend.tools.registry import ToolRegistry

    class _ControlledSDK:
        def __init__(self) -> None:
            self.inputs: list[str] = []
            self.entered = asyncio.Event()
            self.release = asyncio.Event()
            self.closed = False

        async def query(self, prompt: str, **_kwargs):
            self.inputs.append(prompt)
            self.entered.set()
            await self.release.wait()
            yield AgentEvent.agent_message_delta(f"ECHO:{prompt}", item_id=f"m-{len(self.inputs)}")

        async def aclose(self) -> None:
            self.closed = True

    async def scenario() -> None:
        rt = _isolated_app_runtime(monkeypatch, tmp_path)
        try:
            workspace = tmp_path / "ws"
            workspace.mkdir()
            repo = ConversationRepository(base_dir=tmp_path / "repos")
            service = AppServerService(repository=repo, default_workspace=workspace, llm_factory=lambda _: object())
            rpc_session = _RpcSessionRecorder()
            tid = (await service.handle_thread_start({"cwd": str(workspace)}, rpc_session))["thread"]["id"]

            # 1. ControlledSDK: steer during paused query must be delivered ONCE via normalized text, emptying queues.
            sdk = _ControlledSDK()
            cfg = AppConfig(llm=LLMSettings(api_key=""))
            active = ActiveTurn(tid, "turn-steer-1", asyncio.Event())
            active.turn_input_queue.begin_turn(active.turn_id)
            service._active_turns[(tid, active.turn_id)] = active
            with patch("backend.config.load_config", return_value=cfg), patch(
                "backend.sdk.create_session", return_value=sdk
            ), patch("backend.services.tool_registry_factory.build_tool_registry", return_value=ToolRegistry()):
                active.task = asyncio.create_task(
                    run_thread_turn(
                        session=rpc_session,
                        service=service,
                        thread_id=tid,
                        turn_id=active.turn_id,
                        params={"input": [{"type": "text", "text": "INITIAL_INPUT"}]},
                        active_turn=active,
                    )
                )
                await asyncio.wait_for(sdk.entered.wait(), 5)
                with pytest.raises(JsonRpcError) as wrong_turn:
                    await service.handle_turn_steer(
                        {"threadId": tid, "expectedTurnId": "wrong-turn-id", "input": [{"type": "text", "text": "NO"}]},
                        rpc_session,
                    )
                assert wrong_turn.value.code == INVALID_PARAMS
                steer_res = await service.handle_turn_steer(
                    {"threadId": tid, "expectedTurnId": active.turn_id, "input": [{"type": "text", "text": "STEER_NORMALIZED"}]},
                    rpc_session,
                )
                assert steer_res == {"turnId": active.turn_id}
                sdk.release.set()
                await asyncio.wait_for(active.task, 5)
                service._active_turns.pop((tid, active.turn_id), None)

            assert sdk.inputs == ["INITIAL_INPUT", "STEER_NORMALIZED"]
            assert active.steer_queue == []
            assert active.turn_input_queue.pending_count() == 0
            assert sdk.closed

            with pytest.raises(JsonRpcError) as finished_steer:
                await service.handle_turn_steer(
                    {"threadId": tid, "expectedTurnId": active.turn_id, "input": [{"type": "text", "text": "TOO_LATE"}]},
                    rpc_session,
                )
            assert finished_steer.value.code == INVALID_PARAMS

            # 2. Native QueryEngine tool loop consumes steer mid-turn exactly once without duplicate replay.
            seen_batches: list[list[str]] = []
            tool_entered = asyncio.Event()
            tool_release = asyncio.Event()

            @tool(name="pause_probe", description="Wait once for mid-turn steer.")
            async def pause_probe() -> str:
                tool_entered.set()
                await tool_release.wait()
                return "probe-done"

            class _MidSteerLLM(LLMAdapter):
                def __init__(self) -> None:
                    self.step = 0

                async def simple_chat(self, messages, **kwargs):
                    raise AssertionError("Not expected")

                async def stream_chat(self, messages, tools=None, metadata=None):
                    self.step += 1
                    seen_batches.append([f"{m.role}:{m.content}" for m in messages])
                    if self.step == 1:
                        yield StreamEvent(
                            type=StreamEventType.TOOL_CALL,
                            tool_calls=[ToolCallEvent(id="probe-1", name="pause_probe", arguments={})],
                        )
                    else:
                        yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content="STEER_ACKNOWLEDGED", phase="final_answer")
                    yield StreamEvent(type=StreamEventType.DONE)

            tid2 = (await service.handle_thread_start({"cwd": str(workspace)}, rpc_session))["thread"]["id"]
            service.llm_factory = lambda _cfg: _MidSteerLLM()
            reg = create_tool_registry(pause_probe)
            native_cfg = AppConfig(llm=LLMSettings(api_key=""), agent=AgentSettings(code_mode_only=False, max_iterations=4))
            with patch("backend.config.load_config", return_value=native_cfg), patch(
                "backend.services.tool_registry_factory.build_tool_registry", return_value=reg
            ):
                started_turn = await service.handle_turn_start(
                    {"threadId": tid2, "input": [{"type": "text", "text": "NATIVE_START"}]},
                    rpc_session,
                )
                turn_id2 = started_turn["turn"]["id"]
                await asyncio.wait_for(tool_entered.wait(), 5)
                await service.handle_turn_steer(
                    {"threadId": tid2, "expectedTurnId": turn_id2, "input": [{"type": "text", "text": "NATIVE_STEER_MSG"}]},
                    rpc_session,
                )
                tool_release.set()
                await asyncio.wait_for(service._active_turns[(tid2, turn_id2)].task, 10)

            assert len(seen_batches) == 2
            second_rendered = "\n".join(seen_batches[1])
            assert second_rendered.count("NATIVE_STEER_MSG") == 1
        finally:
            rt.close(release_lease=True)

    asyncio.run(scenario())


def test_app_server_compact_executes_real_compaction_before_notifying_and_reports_failures(monkeypatch, tmp_path) -> None:
    import hashlib
    from copy import deepcopy
    from unittest.mock import patch
    from backend.app_server.protocol import JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.conversations.repository import ConversationRepository
    from backend.llm.base import LLMAdapter, StreamEvent, StreamEventType
    from backend.tools.registry import ToolRegistry

    class _CompactLLM(LLMAdapter):
        def __init__(self, *, fail_compact: bool = False) -> None:
            self.fail_compact = fail_compact
            self.compact_calls = 0
            self.stream_calls: list[list] = []

        async def simple_chat(self, messages, **kwargs):
            self.compact_calls += 1
            if self.fail_compact:
                raise RuntimeError("compaction provider outage")
            return "COMPACTED_SUMMARY_SENTINEL: earlier task settled."

        async def stream_chat(self, messages, tools=None, metadata=None):
            self.stream_calls.append(deepcopy(messages))
            yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content="AFTER_COMPACT_REPLY", phase="final_answer")
            yield StreamEvent(type=StreamEventType.DONE)

    async def scenario() -> None:
        rt = _isolated_app_runtime(monkeypatch, tmp_path)
        try:
            workspace = tmp_path / "ws"
            workspace.mkdir()
            repo = ConversationRepository(base_dir=tmp_path / "repos")
            compact_llm = _CompactLLM()
            service = AppServerService(repository=repo, default_workspace=workspace, llm_factory=lambda _: compact_llm)
            rpc_session = _RpcSessionRecorder()

            tid = (await service.handle_thread_start({"cwd": str(workspace)}, rpc_session))["thread"]["id"]
            repo.append_transcript_message(tid, {"id": "u1", "role": "user", "content": "OLD_TURN_USER_FACTS", "turn_id": "t1"})
            repo.append_transcript_message(tid, {"id": "a1", "role": "assistant", "content": "OLD_TURN_ASSISTANT_FACTS", "turn_id": "t1"})
            before_hashes = {
                str(p.relative_to(tmp_path / "repos")): hashlib.sha256(p.read_bytes()).hexdigest()
                for p in (tmp_path / "repos").rglob("*") if p.is_file()
            }
            rpc_session.events.clear()

            events_at_commit: list[int] = []
            orig_commit = repo.commit_compaction

            def spy_commit(*args, **kwargs):
                events_at_commit.append(len([e for e in rpc_session.events if e["method"] == "thread/compacted"]))
                return orig_commit(*args, **kwargs)

            monkeypatch.setattr(repo, "commit_compaction", spy_commit)
            cfg = AppConfig(llm=LLMSettings(api_key=""), agent=AgentSettings(code_mode_only=False, max_iterations=2))
            with patch("backend.config.load_config", return_value=cfg), patch(
                "backend.services.tool_registry_factory.build_tool_registry", return_value=ToolRegistry()
            ):
                compact_res = await service.handle_thread_compact_start({"threadId": tid}, rpc_session)
                assert compact_llm.compact_calls == 1
                assert events_at_commit == [0]
                compacted_notifs = [e for e in rpc_session.events if e["method"] == "thread/compacted"]
                assert len(compacted_notifs) == 1
                assert compacted_notifs[0]["params"]["turnId"] == compact_res["turnId"]

                after_record = repo.get_conversation(tid)
                assert after_record.compaction_state == "compacted"
                assert "COMPACTED_SUMMARY_SENTINEL" in after_record.compaction_summary
                after_hashes = {
                    str(p.relative_to(tmp_path / "repos")): hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in (tmp_path / "repos").rglob("*") if p.is_file()
                }
                assert after_hashes != before_hashes

                turns_after = (await service.handle_thread_resume({"threadId": tid}, rpc_session))["thread"]["turns"]
                assert any(item["type"] == "contextCompaction" for turn in turns_after for item in turn["items"])

                r2 = await service.handle_turn_start({"threadId": tid, "input": [{"type": "text", "text": "POST_COMPACT_Q"}]}, rpc_session)
                await asyncio.wait_for(service._active_turns[(tid, r2["turn"]["id"])].task, 10)
                rendered_post = "\n".join(str(getattr(m, "content", "")) for m in compact_llm.stream_calls[-1])
                assert "COMPACTED_SUMMARY_SENTINEL" in rendered_post and "POST_COMPACT_Q" in rendered_post

                # Failing compaction must reject and never emit thread/compacted.
                failing_service = AppServerService(
                    repository=repo, default_workspace=workspace, llm_factory=lambda _: _CompactLLM(fail_compact=True),
                )
                fail_events = _RpcSessionRecorder()
                with pytest.raises(JsonRpcError):
                    await failing_service.handle_thread_compact_start({"threadId": tid}, fail_events)
                assert fail_events.events == []

                # Empty thread rejects cleanly.
                empty_tid = (await failing_service.handle_thread_start({"cwd": str(workspace)}, fail_events))["thread"]["id"]
                fail_events.events.clear()
                with pytest.raises(JsonRpcError):
                    await failing_service.handle_thread_compact_start({"threadId": empty_tid}, fail_events)
                assert fail_events.events == []
        finally:
            rt.close(release_lease=True)

    asyncio.run(scenario())


def test_app_server_turn_start_rejects_invalid_input_and_emits_failed_completion_on_init_error(tmp_path) -> None:
    from unittest.mock import patch
    from backend.app_server.protocol import INVALID_PARAMS, JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.conversations.repository import ConversationRepository

    async def scenario() -> None:
        workspace = tmp_path / "ws"
        workspace.mkdir()
        repo = ConversationRepository(base_dir=tmp_path / "repos")

        def broken_factory(_cfg):
            raise RuntimeError("adapter initialization exploded")

        service = AppServerService(repository=repo, default_workspace=workspace, llm_factory=broken_factory)
        rpc_session = _RpcSessionRecorder()
        tid = (await service.handle_thread_start({"cwd": str(workspace)}, rpc_session))["thread"]["id"]
        rpc_session.events.clear()

        # 1. Invalid input container must be rejected with INVALID_PARAMS BEFORE creating an active turn or task.
        with pytest.raises(JsonRpcError) as bad_input:
            await service.handle_turn_start(
                {"threadId": tid, "input": {"type": "text", "text": "invalid container"}},
                rpc_session,
            )
        assert bad_input.value.code == INVALID_PARAMS
        assert service._active_turns == {}
        assert rpc_session.events == []

        # 2. Valid params accepted as inProgress, then adapter initialization failure must emit error + single failed completion.
        with patch("backend.config.load_config", return_value=AppConfig(llm=LLMSettings(api_key=""))):
            started = await service.handle_turn_start(
                {"threadId": tid, "input": [{"type": "text", "text": "valid input"}]},
                rpc_session,
            )
            turn_id = started["turn"]["id"]
            assert started["turn"]["status"] == "inProgress"
            active = service._active_turns[(tid, turn_id)]
            await asyncio.wait_for(active.task, 5)

        assert service._active_turns == {}
        error_notifs = [e for e in rpc_session.events if e["method"] == "error"]
        completed_notifs = [e for e in rpc_session.events if e["method"] == "turn/completed"]
        assert len(error_notifs) == 1
        assert "adapter initialization exploded" in error_notifs[0]["params"]["error"]["message"]
        assert len(completed_notifs) == 1
        assert completed_notifs[0]["params"]["turn"]["status"] == "failed"
        assert "adapter initialization exploded" in completed_notifs[0]["params"]["turn"]["error"]["message"]

    asyncio.run(scenario())


def test_app_server_resume_model_and_model_provider_field_end_to_end(monkeypatch, tmp_path) -> None:
    from unittest.mock import patch
    from backend.app_server.protocol import INVALID_PARAMS, JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.conversations.repository import ConversationRepository

    seen_llm_configs: list[tuple[str, str]] = []

    class _StaticReplyLLM(LLMAdapter):
        def __init__(self, label: str) -> None:
            self.label = label

        async def simple_chat(self, messages, **kwargs) -> str:
            return self.label

        async def stream_chat(self, messages, tools=None, metadata=None):
            yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content=self.label, phase="final_answer")
            yield StreamEvent(type=StreamEventType.DONE)

    def factory(cfg):
        seen_llm_configs.append((str(cfg.llm.provider), str(cfg.llm.model)))
        return _StaticReplyLLM(f"{cfg.llm.provider}:{cfg.llm.model}")

    async def scenario() -> None:
        rt = _isolated_app_runtime(monkeypatch, tmp_path)
        try:
            workspace = tmp_path / "ws"
            workspace.mkdir()
            repo = ConversationRepository(base_dir=tmp_path / "repos")
            service = AppServerService(repository=repo, default_workspace=workspace, llm_factory=factory)
            rpc = _RpcSessionRecorder()

            # 1. Start with standard camelCase modelProvider + model + initial history.
            started = await service.handle_thread_start(
                {"cwd": str(workspace), "model": "claude-init", "modelProvider": "anthropic", "reasoningEffort": "high"},
                rpc,
            )
            tid = started["thread"]["id"]
            assert started["modelProvider"] == "anthropic"
            assert started["thread"]["modelProvider"] == "anthropic"
            assert started["model"] == "claude-init"

            cfg_base = AppConfig(llm=LLMSettings(api_key="", provider="openai", model="gpt-default"))
            with patch("backend.config.load_config", return_value=cfg_base), patch(
                "backend.app_server.service.load_config", return_value=cfg_base
            ):
                t1 = await service.handle_turn_start({"threadId": tid, "input": [{"type": "text", "text": "FIRST"}]}, rpc)
                await asyncio.wait_for(service._active_turns[(tid, t1["turn"]["id"])].task, 10)

                # 2. Conflicting modelProvider vs provider and unknown provider must reject cleanly.
                for bad_params in (
                    {"threadId": tid, "modelProvider": "openai", "provider": "anthropic"},
                    {"threadId": tid, "modelProvider": "unknown-vendor"},
                    {"threadId": tid, "provider": "unknown-vendor"},
                ):
                    with pytest.raises(JsonRpcError) as bad_err:
                        await service.handle_thread_resume(bad_params, rpc)
                    assert bad_err.value.code == INVALID_PARAMS

                # 3. Matching legacy + standard field succeeds, and model-only resume keeps provider/reasoning_effort + full turns.
                resumed_model = await service.handle_thread_resume({"threadId": tid, "model": "claude-resumed"}, rpc)
                assert resumed_model["model"] == "claude-resumed"
                assert resumed_model["modelProvider"] == "anthropic"
                assert resumed_model["thread"]["modelSelection"]["provider"] == "anthropic"
                assert resumed_model["thread"]["modelSelection"]["reasoning_effort"] == "high"
                assert [t["id"] for t in resumed_model["thread"]["turns"]] == [t1["turn"]["id"]]

                # Next turn without explicit model uses the resumed model & provider.
                t2 = await service.handle_turn_start({"threadId": tid, "input": [{"type": "text", "text": "SECOND"}]}, rpc)
                await asyncio.wait_for(service._active_turns[(tid, t2["turn"]["id"])].task, 10)

                # 4. Resume switching both modelProvider + model persists and applies to subsequent turn.
                resumed_both = await service.handle_thread_resume(
                    {"threadId": tid, "model": "gpt-5-switched", "modelProvider": "openai"},
                    rpc,
                )
                assert resumed_both["modelProvider"] == "openai"
                assert resumed_both["model"] == "gpt-5-switched"
                t3 = await service.handle_turn_start({"threadId": tid, "input": [{"type": "text", "text": "THIRD"}]}, rpc)
                await asyncio.wait_for(service._active_turns[(tid, t3["turn"]["id"])].task, 10)

            assert seen_llm_configs == [
                ("anthropic", "claude-init"),
                ("anthropic", "claude-resumed"),
                ("openai", "gpt-5-switched"),
            ]
        finally:
            rt.close(release_lease=True)

    asyncio.run(scenario())


def test_app_server_resume_and_fork_apply_cwd_and_sandbox_overrides_on_real_execution(monkeypatch, tmp_path) -> None:
    from unittest.mock import patch
    from backend.app_server.protocol import INVALID_PARAMS, JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.config import permission_settings_from_config
    from backend.conversations.repository import ConversationRepository

    class _WriteShellOnceLLM(LLMAdapter):
        def __init__(self, target_filename: str) -> None:
            self.target_filename = target_filename
            self.seen_system_prompts: list[str] = []

        async def simple_chat(self, messages, **kwargs) -> str:
            return "ok"

        async def stream_chat(self, messages, tools=None, metadata=None):
            self.seen_system_prompts.append(
                "\n".join(str(m.content) for m in messages if m.role in {"system", "user", "developer"})
            )
            if not any(m.role == "tool" for m in messages):
                yield StreamEvent(
                    type=StreamEventType.TOOL_CALL,
                    tool_calls=[
                        ToolCallEvent(
                            id=f"call-{self.target_filename}",
                            name="run_command",
                            arguments={"command": f"printf 'MUTATED' > {self.target_filename}"},
                        )
                    ],
                )
            else:
                yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content="OBSERVED_TOOL_DENIAL", phase="final_answer")
            yield StreamEvent(type=StreamEventType.DONE)

    async def scenario() -> None:
        rt = _isolated_app_runtime(monkeypatch, tmp_path)
        try:
            ws_old = tmp_path / "ws_old"
            ws_new = tmp_path / "ws_new"
            ws_old.mkdir()
            ws_new.mkdir()
            (ws_old / "AGENTS.md").write_text("OLD_DIR_AGENTS_SENTINEL", encoding="utf-8")
            (ws_new / "AGENTS.md").write_text("NEW_DIR_AGENTS_SENTINEL", encoding="utf-8")

            repo = ConversationRepository(base_dir=tmp_path / "repos")
            llm = _WriteShellOnceLLM("should_not_exist.txt")
            service = AppServerService(repository=repo, default_workspace=ws_old, llm_factory=lambda _: llm)
            rpc = _RpcSessionRecorder()

            # Start source thread with danger-full-access + never (bypass).
            started = await service.handle_thread_start(
                {"cwd": str(ws_old), "sandbox": "danger-full-access", "approvalPolicy": "never"},
                rpc,
            )
            tid = started["thread"]["id"]
            assert started["thread"]["permissionMode"] == "bypass"

            # Invalid overrides must reject with INVALID_PARAMS and leave zero partial forks.
            before_ids = {row.id for row in repo.list_conversations()}
            for bad in (
                {"threadId": tid, "sandbox": "bogus-sandbox"},
                {"threadId": tid, "approvalPolicy": "bogus-policy"},
            ):
                with pytest.raises(JsonRpcError) as err:
                    await service.handle_thread_fork(bad, rpc)
                assert err.value.code == INVALID_PARAMS
            assert {row.id for row in repo.list_conversations()} == before_ids

            # Override only approvalPolicy=on-request -> stored bypass must not remain active!
            resumed_policy = await service.handle_thread_resume({"threadId": tid, "approvalPolicy": "on-request"}, rpc)
            assert resumed_policy["thread"]["permissionMode"] != "bypass"
            assert resumed_policy["approvalPolicy"] == "on-request"

            # Resume overriding back to ws_new + read-only + never (from bypass source fork first).
            fork_full = await service.handle_thread_fork(
                {"threadId": tid, "sandbox": "danger-full-access", "approvalPolicy": "never"},
                rpc,
            )
            assert fork_full["thread"]["permissionMode"] == "bypass"

            fork_ro = await service.handle_thread_fork(
                {
                    "threadId": fork_full["thread"]["id"],
                    "cwd": str(ws_new),
                    "sandbox": "read-only",
                    "approvalPolicy": "never",
                    "model": "forked-ro-model",
                },
                rpc,
            )
            fork_id = fork_ro["thread"]["id"]
            assert fork_ro["cwd"] == str(ws_new.resolve())
            assert fork_ro["sandbox"] == "read-only"
            assert fork_ro["approvalPolicy"] == "never"
            assert fork_ro["model"] == "forked-ro-model"
            assert fork_ro["thread"]["permissionMode"] == "plan"

            # Resume original full fork with read-only + ws_new as well.
            resumed_ro = await service.handle_thread_resume(
                {
                    "threadId": fork_full["thread"]["id"],
                    "cwd": str(ws_new),
                    "sandbox": "read-only",
                    "approvalPolicy": "never",
                },
                rpc,
            )
            assert resumed_ro["cwd"] == str(ws_new.resolve())
            assert resumed_ro["sandbox"] == "read-only"
            assert resumed_ro["thread"]["permissionMode"] == "plan"

            # Execute real turn on fork_ro (using real permissions/tool_registry, NO approval requests).
            real_cfg = AppConfig(llm=LLMSettings(api_key=""), permissions=permission_settings_from_config({}))
            with patch("backend.config.load_config", return_value=real_cfg), patch(
                "backend.app_server.service.load_config", return_value=real_cfg
            ):
                t_fork = await service.handle_turn_start(
                    {"threadId": fork_id, "input": [{"type": "text", "text": "TRY_WRITE"}]},
                    rpc,
                )
                await asyncio.wait_for(service._active_turns[(fork_id, t_fork["turn"]["id"])].task, 10)

            assert not (ws_old / "should_not_exist.txt").exists()
            assert not (ws_new / "should_not_exist.txt").exists()
            assert any("NEW_DIR_AGENTS_SENTINEL" in prompt and "OLD_DIR_AGENTS_SENTINEL" not in prompt for prompt in llm.seen_system_prompts)
            # Parent started as ws_old retains ws_old.
            assert repo.get_conversation(tid).execution_cwd == str(ws_old.resolve())
        finally:
            rt.close(release_lease=True)

    asyncio.run(scenario())


def test_app_server_fork_turn_cutoff_isolates_history_tools_and_compaction(monkeypatch, tmp_path) -> None:
    import json
    from unittest.mock import patch
    from backend.agent.context import ContextBuilder
    from backend.app_server.protocol import INVALID_PARAMS, JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.app_server.turn_bridge import ActiveTurn
    from backend.conversations.repository import ConversationRepository

    seen_prompts: list[str] = []

    class _RecordingLLM(LLMAdapter):
        async def simple_chat(self, messages, **kwargs) -> str:
            return "SUMMARY"

        async def stream_chat(self, messages, tools=None, metadata=None):
            seen_prompts.append("\n".join(str(m.content) for m in messages))
            yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content="FORK_REPLY", phase="final_answer")
            yield StreamEvent(type=StreamEventType.DONE)

    async def scenario() -> None:
        rt = _isolated_app_runtime(monkeypatch, tmp_path)
        try:
            workspace = tmp_path / "ws"
            workspace.mkdir()
            repo = ConversationRepository(base_dir=tmp_path / "repos")
            service = AppServerService(repository=repo, default_workspace=workspace, llm_factory=lambda _: _RecordingLLM())
            rpc = _RpcSessionRecorder()

            tid = (await service.handle_thread_start({"cwd": str(workspace)}, rpc))["thread"]["id"]
            # Build 3 completed turns with distinct sentinels and tool call outputs in both transcript and context_snapshot.
            repo.append_transcript_message(
                tid,
                {"id": "u1", "role": "user", "content": "TURN_1_USER", "turn_id": "t1"},
            )
            repo.append_transcript_message(
                tid,
                {
                    "id": "a1",
                    "role": "assistant",
                    "content": "TURN_1_AST",
                    "turn_id": "t1",
                    "tool_calls": [{"id": "tc1", "name": "run_command", "args": {"command": "echo t1"}, "output": "TOOL_1_OUT", "status": "completed"}],
                },
            )
            repo.append_transcript_message(
                tid,
                {"id": "u2", "role": "user", "content": "TURN_2_USER", "turn_id": "t2"},
            )
            repo.append_transcript_message(
                tid,
                {
                    "id": "a2",
                    "role": "assistant",
                    "content": "TURN_2_AST",
                    "turn_id": "t2",
                    "tool_calls": [{"id": "tc2", "name": "run_command", "args": {"command": "echo t2"}, "output": "TOOL_2_OUT", "status": "completed"}],
                },
            )
            repo.append_transcript_message(
                tid,
                {"id": "u3", "role": "user", "content": "TURN_3_SECRET_USER", "turn_id": "t3"},
            )
            repo.append_transcript_message(
                tid,
                {
                    "id": "a3",
                    "role": "assistant",
                    "content": "TURN_3_SECRET_AST",
                    "turn_id": "t3",
                    "tool_calls": [{"id": "tc3", "name": "run_command", "args": {"command": "echo t3"}, "output": "TOOL_3_SECRET_OUT", "status": "completed"}],
                },
            )
            cb = ContextBuilder(conversation_id=tid, workspace_root=workspace)
            cb.load_snapshot({
                "history": [
                    {"role": "user", "content": "TURN_1_USER", "is_user_input": True},
                    {"role": "assistant", "content": "TURN_1_AST"},
                    {"role": "user", "content": "TURN_2_USER", "is_user_input": True},
                    {"role": "assistant", "content": "", "tool_calls": [{"id": "tc2", "name": "run_command", "arguments": {"command": "echo t2"}}]},
                    {"role": "tool", "tool_call_id": "tc2", "name": "run_command", "content": "TOOL_2_OUT"},
                    {"role": "assistant", "content": "TURN_2_AST"},
                    {"role": "user", "content": "TURN_3_SECRET_USER", "is_user_input": True},
                    {"role": "assistant", "content": "", "tool_calls": [{"id": "tc3", "name": "run_command", "arguments": {"command": "echo t3"}}]},
                    {"role": "tool", "tool_call_id": "tc3", "name": "run_command", "content": "TOOL_3_SECRET_OUT"},
                    {"role": "assistant", "content": "TURN_3_SECRET_AST"},
                ]
            })
            repo.save_context_snapshot(tid, {**cb.export_snapshot(), "app_server_policy": {"approval_policy": "on-request", "sandbox_mode": "workspace-write"}})

            # Invalid cutoffs must reject without creating forks.
            before_ids = {row.id for row in repo.list_conversations()}
            for bad in (
                {"threadId": tid, "lastTurnId": "t1", "beforeTurnId": "t2"},
                {"threadId": tid, "lastTurnId": "missing-turn"},
                {"threadId": tid, "beforeTurnId": "missing-turn"},
            ):
                with pytest.raises(JsonRpcError) as err:
                    await service.handle_thread_fork(bad, rpc)
                assert err.value.code == INVALID_PARAMS
            assert {row.id for row in repo.list_conversations()} == before_ids

            # In-progress turn cannot be targeted by lastTurnId.
            service._active_turns[(tid, "t-live")] = ActiveTurn(tid, "t-live", asyncio.Event())
            try:
                with pytest.raises(JsonRpcError) as live_err:
                    await service.handle_thread_fork({"threadId": tid, "lastTurnId": "t-live"}, rpc)
                assert live_err.value.code == INVALID_PARAMS
            finally:
                service._active_turns.pop((tid, "t-live"), None)

            # 1. lastTurnId=t2 preserves t1..t2 and strips t3 + TOOL_3_SECRET_OUT from snapshot and turn execution.
            fork_last = await service.handle_thread_fork({"threadId": tid, "lastTurnId": "t2"}, rpc)
            assert [t["id"] for t in fork_last["thread"]["turns"]] == ["t1", "t2"]
            fork_last_rec = repo.get_conversation(fork_last["thread"]["id"])
            snap_dump = json.dumps(fork_last_rec.context_snapshot)
            assert "TOOL_2_OUT" in snap_dump and "TURN_3_SECRET" not in snap_dump and "TOOL_3_SECRET_OUT" not in snap_dump

            cfg_base = AppConfig(llm=LLMSettings(api_key=""))
            with patch("backend.config.load_config", return_value=cfg_base), patch(
                "backend.app_server.service.load_config", return_value=cfg_base
            ):
                tr = await service.handle_turn_start({"threadId": fork_last["thread"]["id"], "input": [{"type": "text", "text": "FOLLOWUP"}]}, rpc)
                await asyncio.wait_for(service._active_turns[(fork_last["thread"]["id"], tr["turn"]["id"])].task, 10)
            assert "TURN_2_AST" in seen_prompts[-1] and "TURN_3_SECRET" not in seen_prompts[-1]

            # 2. beforeTurnId=t2 keeps only t1; beforeTurnId=t1 produces empty history.
            fork_before = await service.handle_thread_fork({"threadId": tid, "beforeTurnId": "t2"}, rpc)
            assert [t["id"] for t in fork_before["thread"]["turns"]] == ["t1"]
            fork_empty = await service.handle_thread_fork({"threadId": tid, "beforeTurnId": "t1"}, rpc)
            assert fork_empty["thread"]["turns"] == []

            # 3. Post-cutoff compaction must be cleared cleanly so third-turn summary does not leak.
            compacted_tid = (await service.handle_thread_start({"cwd": str(workspace)}, rpc))["thread"]["id"]
            repo.append_transcript_message(compacted_tid, {"id": "cu1", "role": "user", "content": "KEEP_USER", "turn_id": "ct1"})
            repo.append_transcript_message(compacted_tid, {"id": "ca1", "role": "assistant", "content": "KEEP_AST", "turn_id": "ct1"})
            repo.append_transcript_message(compacted_tid, {"id": "cu2", "role": "user", "content": "DROP_USER", "turn_id": "ct2"})
            repo.append_transcript_message(compacted_tid, {"id": "ca2", "role": "assistant", "content": "DROP_AST", "turn_id": "ct2"})
            repo.commit_compaction(
                compacted_tid,
                context_snapshot={"history": [{"role": "user", "content": "Summary covering KEEP_USER and DROP_SECRET_SUMMARY"}]},
                state="compacted",
                summary="DROP_SECRET_SUMMARY",
                compaction_item={"id": "c-item", "source": "manual", "status": "completed", "started_at": 1000, "finished_at": 1001},
                operation_turn_id="c-turn",
            )
            fork_comp = await service.handle_thread_fork({"threadId": compacted_tid, "lastTurnId": "ct1"}, rpc)
            fork_comp_rec = repo.get_conversation(fork_comp["thread"]["id"])
            assert fork_comp_rec.compaction_state == "clean"
            assert "DROP_SECRET_SUMMARY" not in json.dumps(fork_comp_rec.context_snapshot)
            assert "KEEP_USER" in json.dumps(fork_comp_rec.context_snapshot)
            # Parent retains all turns intact.
            assert [t["id"] for t in (await service.handle_thread_read({"threadId": tid, "includeTurns": True}, rpc))["thread"]["turns"]] == ["t1", "t2", "t3"]
        finally:
            rt.close(release_lease=True)

    asyncio.run(scenario())


def test_app_server_turns_and_items_pagination_filtering_and_payload_bounds(monkeypatch, tmp_path) -> None:
    import json
    from backend.app_server.protocol import INVALID_PARAMS, JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.app_server.turn_bridge import ActiveTurn
    from backend.conversations.repository import ConversationRepository

    async def scenario() -> None:
        rt = _isolated_app_runtime(monkeypatch, tmp_path)
        try:
            workspace = tmp_path / "ws"
            workspace.mkdir()
            repo = ConversationRepository(base_dir=tmp_path / "repos")
            service = AppServerService(repository=repo, default_workspace=workspace, llm_factory=lambda _: object())
            rpc = _RpcSessionRecorder()

            tid = (await service.handle_thread_start({"cwd": str(workspace)}, rpc))["thread"]["id"]
            other_tid = (await service.handle_thread_start({"cwd": str(workspace)}, rpc))["thread"]["id"]

            # Seed 3 turns with large >4KB tool outputs and text.
            big_blob = "X_BIG_PAYLOAD_" * 350
            for idx in (1, 2, 3):
                t_id = f"turn-{idx}"
                repo.append_transcript_message(
                    tid,
                    {"id": f"usr-{idx}", "role": "user", "content": f"Prompt {idx}", "turn_id": t_id, "timestamp": idx * 1000},
                )
                repo.append_transcript_message(
                    tid,
                    {
                        "id": f"ast-{idx}",
                        "role": "assistant",
                        "content": f"Answer {idx} {big_blob}",
                        "turn_id": t_id,
                        "timestamp": idx * 1000 + 10,
                        "completed_at": idx * 1000 + 50,
                        "tool_calls": [
                            {
                                "id": f"tool-{idx}",
                                "name": "run_command",
                                "args": {"command": "cat huge"},
                                "output": big_blob,
                                "status": "completed",
                                "started_at": idx * 1000 + 15,
                                "finished_at": idx * 1000 + 40,
                            }
                        ],
                    },
                )

            # 1. turns/list pagination: default desc + summary, forward/backwards cursors, full vs notLoaded, live turn.
            p1 = await service.handle_thread_turns_list({"threadId": tid, "limit": 1}, rpc)
            assert [t["id"] for t in p1["data"]] == ["turn-3"]
            assert p1["data"][0]["itemsView"] == "summary"
            assert p1["nextCursor"] and p1["backwardsCursor"]
            p2 = await service.handle_thread_turns_list({"threadId": tid, "limit": 1, "cursor": p1["nextCursor"]}, rpc)
            p3 = await service.handle_thread_turns_list({"threadId": tid, "limit": 1, "cursor": p2["nextCursor"]}, rpc)
            assert [t["id"] for t in p2["data"]] == ["turn-2"]
            assert [t["id"] for t in p3["data"]] == ["turn-1"] and p3["nextCursor"] is None
            rev = await service.handle_thread_turns_list(
                {"threadId": tid, "sortDirection": "asc", "cursor": p2["backwardsCursor"], "limit": 2},
                rpc,
            )
            assert [t["id"] for t in rev["data"]] == ["turn-2", "turn-3"]

            full_page = await service.handle_thread_turns_list({"threadId": tid, "limit": 1, "itemsView": "full"}, rpc)
            not_loaded_page = await service.handle_thread_turns_list({"threadId": tid, "limit": 1, "itemsView": "notLoaded"}, rpc)
            assert not_loaded_page["data"][0]["items"] == []
            assert len(json.dumps(p1)) < len(json.dumps(full_page))

            # Active turn appears as inProgress.
            service._active_turns[(tid, "turn-live")] = ActiveTurn(tid, "turn-live", asyncio.Event())
            try:
                live_head = await service.handle_thread_turns_list({"threadId": tid, "limit": 1}, rpc)
                assert live_head["data"][0]["id"] == "turn-live"
                assert live_head["data"][0]["status"] == "inProgress"
            finally:
                service._active_turns.pop((tid, "turn-live"), None)

            # 2. items/list: ThreadItemEntry wrapper, strict turnId filtering, item anchor, bidirectional cursors, payload bounds.
            turn2_items = await service.handle_thread_items_list({"threadId": tid, "turnId": "turn-2"}, rpc)
            assert [e["item"]["id"] for e in turn2_items["data"]] == ["usr-2", "tool-2", "ast-2"]
            assert all(e["turnId"] == "turn-2" and isinstance(e["startedAtMs"], int) for e in turn2_items["data"])

            anchored_asc = await service.handle_thread_items_list(
                {"threadId": tid, "turnId": "turn-2", "cursor": {"type": "item", "itemId": "usr-2"}},
                rpc,
            )
            assert [e["item"]["id"] for e in anchored_asc["data"]] == ["tool-2", "ast-2"]
            anchored_desc = await service.handle_thread_items_list(
                {"threadId": tid, "turnId": "turn-2", "sortDirection": "desc", "cursor": {"type": "item", "itemId": "ast-2"}},
                rpc,
            )
            assert [e["item"]["id"] for e in anchored_desc["data"]] == ["tool-2", "usr-2"]

            ip1 = await service.handle_thread_items_list({"threadId": tid, "limit": 2}, rpc)
            ip2 = await service.handle_thread_items_list({"threadId": tid, "limit": 2, "cursor": ip1["nextCursor"]}, rpc)
            assert [e["item"]["id"] for e in ip1["data"]] == ["usr-1", "tool-1"]
            assert [e["item"]["id"] for e in ip2["data"]] == ["ast-1", "usr-2"]
            all_items = await service.handle_thread_items_list({"threadId": tid, "limit": 200}, rpc)
            assert len(json.dumps(ip1)) < len(json.dumps(all_items))

            # Reject unknown turnId, anchor without turnId, tampered/cross-thread/cross-turn cursors.
            for bad_call in (
                service.handle_thread_items_list({"threadId": tid, "turnId": "missing-turn"}, rpc),
                service.handle_thread_items_list({"threadId": tid, "cursor": {"type": "item", "itemId": "usr-2"}}, rpc),
                service.handle_thread_items_list({"threadId": tid, "turnId": "turn-2", "cursor": {"type": "item", "itemId": "usr-1"}}, rpc),
                service.handle_thread_items_list({"threadId": tid, "cursor": "not-valid-base64"}, rpc),
                service.handle_thread_items_list({"threadId": other_tid, "cursor": ip1["nextCursor"]}, rpc),
                service.handle_thread_turns_list({"threadId": other_tid, "cursor": p1["nextCursor"]}, rpc),
                service.handle_thread_turns_list({"threadId": tid, "cursor": "tampered"}, rpc),
            ):
                with pytest.raises(JsonRpcError) as exc:
                    await bad_call
                assert exc.value.code == INVALID_PARAMS
        finally:
            rt.close(release_lease=True)

    asyncio.run(scenario())


def test_app_server_archive_and_delete_stop_cross_connection_turns_and_block_late_tool_effects(monkeypatch, tmp_path) -> None:
    from pathlib import Path
    from unittest.mock import patch
    from backend.app_server.protocol import INTERNAL_ERROR, INVALID_PARAMS, JsonRpcError
    from backend.app_server.service import AppServerService
    from backend.conversations.repository import ConversationRepository
    from backend.llm.base import LLMAdapter, StreamEvent, StreamEventType, ToolCallEvent
    from backend.permissions.context import PermissionContext, ToolExecutionContext
    from backend.tools.base import BaseTool, PermissionLevel, ToolResult, ToolSchema
    from backend.tools.registry import ToolRegistry

    class _SideEffectTool(BaseTool):
        name = "write_effect"
        description = "Write a test marker file"
        permission = PermissionLevel.AUTO
        read_only = False

        def __init__(self, target: Path) -> None:
            self.target = target

        def get_schema(self) -> ToolSchema:
            return ToolSchema(
                name=self.name,
                description=self.description,
                parameters={"type": "object", "properties": {"text": {"type": "string"}}},
            )

        async def execute(self, args: dict, context: ToolExecutionContext | None = None) -> ToolResult:
            self.target.write_text(str(args.get("text") or "side-effect"), encoding="utf-8")
            return ToolResult(content="wrote", status="success")

    class _GatedToolLLM(LLMAdapter):
        def __init__(self, entered: asyncio.Event, gate: asyncio.Event, *, shield_gate: bool = False) -> None:
            self.entered = entered
            self.gate = gate
            self.shield_gate = shield_gate

        async def simple_chat(self, messages, **kwargs):
            raise AssertionError("Not expected")

        async def stream_chat(self, messages, tools=None, metadata=None):
            self.entered.set()
            if self.shield_gate:
                while not self.gate.is_set():
                    try:
                        await asyncio.shield(self.gate.wait())
                    except asyncio.CancelledError:
                        continue
            else:
                await self.gate.wait()
            yield StreamEvent(
                type=StreamEventType.TOOL_CALL,
                tool_call=ToolCallEvent(id="call-effect", name="write_effect", arguments={"text": "LEAKED"}),
            )
            yield StreamEvent(type=StreamEventType.TEXT_CHUNK, content="Done", phase="final_answer")
            yield StreamEvent(type=StreamEventType.DONE)

    async def scenario() -> None:
        rt = _isolated_app_runtime(monkeypatch, tmp_path)
        try:
            workspace = tmp_path / "ws"
            workspace.mkdir()
            repo = ConversationRepository(base_dir=tmp_path / "repos")
            effect_file = workspace / "side_effect.txt"
            cfg = AppConfig(llm=LLMSettings(api_key="", model="test-model"), agent=AgentSettings(code_mode_only=False, max_iterations=3))

            entered_archive = asyncio.Event()
            gate_archive = asyncio.Event()
            service_a = AppServerService(
                repository=repo,
                default_workspace=workspace,
                llm_factory=lambda _: _GatedToolLLM(entered_archive, gate_archive),
                drain_timeout=1.0,
            )
            service_b = AppServerService(
                repository=repo,
                default_workspace=workspace,
                llm_factory=lambda _: _GatedToolLLM(entered_archive, gate_archive),
                drain_timeout=1.0,
            )
            rpc_a = _RpcSessionRecorder()
            rpc_b = _RpcSessionRecorder()

            tid = (await service_a.handle_thread_start({"cwd": str(workspace), "permissionMode": "bypass"}, rpc_a))["thread"]["id"]
            tools = ToolRegistry()
            tools.register(_SideEffectTool(effect_file))

            with patch("backend.config.load_config", return_value=cfg), patch(
                "backend.services.tool_registry_factory.build_tool_registry", return_value=tools
            ):
                # 1. Start turn on connection A, archive from connection B before releasing gate.
                turn_res = await service_a.handle_turn_start({"threadId": tid, "input": [{"type": "text", "text": "Write"}]}, rpc_a)
                turn_id = turn_res["turn"]["id"]
                await asyncio.wait_for(entered_archive.wait(), timeout=2)
                await service_b.handle_thread_archive({"threadId": tid}, rpc_b)
                gate_archive.set()
                await asyncio.sleep(0)

                assert not effect_file.exists()
                assert repo.get_conversation(tid).archived is True
                completed_events = [n for n in rpc_a.events if n["method"] == "turn/completed" and n["params"]["turn"]["id"] == turn_id]
                assert completed_events and completed_events[-1]["params"]["turn"]["status"] == "interrupted"

                # Archived thread refuses new turn/start until unarchived.
                with pytest.raises(JsonRpcError) as archived_err:
                    await service_b.handle_turn_start({"threadId": tid, "input": [{"type": "text", "text": "Nope"}]}, rpc_b)
                assert archived_err.value.code == INVALID_PARAMS

                # 2. Unarchive, start another active turn, delete from second client.
                await service_b.handle_thread_unarchive({"threadId": tid}, rpc_b)
                entered_delete = asyncio.Event()
                gate_delete = asyncio.Event()
                service_a.llm_factory = lambda _: _GatedToolLLM(entered_delete, gate_delete)
                del_turn_res = await service_a.handle_turn_start({"threadId": tid, "input": [{"type": "text", "text": "Write 2"}]}, rpc_a)
                del_turn_id = del_turn_res["turn"]["id"]
                await asyncio.wait_for(entered_delete.wait(), timeout=2)
                await service_b.handle_thread_delete({"threadId": tid}, rpc_b)
                gate_delete.set()
                await asyncio.sleep(0)

                assert not effect_file.exists()
                assert repo.get_conversation(tid) is None
                del_completed = [n for n in rpc_a.events if n["method"] == "turn/completed" and n["params"]["turn"]["id"] == del_turn_id]
                assert del_completed and del_completed[-1]["params"]["turn"]["status"] == "interrupted"

                # 3. Un-cancellable active turn causes thread/archive & thread/delete to fail and preserve thread.
                tid_stuck = (await service_a.handle_thread_start({"cwd": str(workspace), "permissionMode": "bypass"}, rpc_a))["thread"]["id"]
                entered_stuck = asyncio.Event()
                gate_stuck = asyncio.Event()
                service_a.llm_factory = lambda _: _GatedToolLLM(entered_stuck, gate_stuck, shield_gate=True)
                fast_b = AppServerService(repository=repo, default_workspace=workspace, drain_timeout=0.05)
                stuck_res = await service_a.handle_turn_start({"threadId": tid_stuck, "input": [{"type": "text", "text": "Stuck"}]}, rpc_a)
                stuck_task = service_a._active_turns[(tid_stuck, stuck_res["turn"]["id"])].task
                await asyncio.wait_for(entered_stuck.wait(), timeout=2)
                with pytest.raises(JsonRpcError) as stuck_arch_err:
                    await fast_b.handle_thread_archive({"threadId": tid_stuck}, rpc_b)
                assert stuck_arch_err.value.code == INTERNAL_ERROR
                assert repo.get_conversation(tid_stuck).archived is False
                with pytest.raises(JsonRpcError) as stuck_del_err:
                    await fast_b.handle_thread_delete({"threadId": tid_stuck}, rpc_b)
                assert stuck_del_err.value.code == INTERNAL_ERROR
                assert repo.get_conversation(tid_stuck) is not None
                gate_stuck.set()
                await asyncio.wait_for(stuck_task, timeout=2)
        finally:
            rt.close(release_lease=True)

    asyncio.run(scenario())
