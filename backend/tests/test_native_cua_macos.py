"""macOS receiving ownership/approval through the real MCP and native wire.

Controlled-wire cases make no macOS execution claim. The production read case
uses the compiled independent helper and enumerates actual windows without
requesting Accessibility or Screen Recording permissions.
"""
import asyncio
from dataclasses import replace
import json
import os
from pathlib import Path
import shutil
import sys
from types import SimpleNamespace

import psutil
import pytest

from backend.mcp.cua_approval_store import NativeAppApprovalStore, native_approval_home
from backend.mcp.cua_repl import CuaTurn, is_configured_cua
from backend.mcp.manager import MCPServerConfig
from backend.mcp import native_cua_macos as macos
from backend.mcp.native_cua_runtime import (MACOS_PROVIDER, NATIVE_PROVIDER, PROVIDER,
    native_cua_config, receiving_implementation)
from backend.tests.test_native_cua_runtime import native_companion, text, OWNER


REQUEST_OWNER = {"session_id": "receiving-session", "conversation_id": OWNER["session_id"], "turn_id": OWNER["turn_id"]}


def rows(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


@pytest.fixture
def mac_wire(tmp_path, monkeypatch):
    helper = tmp_path / "controlled-native-macos"
    fixture = Path(__file__).parent / "fixtures/native_cua_macos_host.py"
    helper.write_text("#!" + sys.executable + "\n" + fixture.read_text(), encoding="utf-8")
    helper.chmod(0o755)
    monkeypatch.setattr(macos, "native_macos_helper_path", lambda: helper)
    monkeypatch.setattr(macos, "sys", SimpleNamespace(platform="darwin", stderr=sys.stderr))
    production = (Path(macos.__file__).with_name("native_cua_macos.py")).read_text()
    # Carry the production receiver/main/session through the actual execution
    # payload. Only the OS interpreter guard and native wire are controlled.
    source = ("import sys;sys.path.insert(0," + repr(str(Path(__file__).parents[2])) + ")\n"
        "import json,os\nfrom pathlib import Path\nfrom types import SimpleNamespace\n"
        "core={'__name__':'minicode_mac_wire_fixture'}\n"
        "exec(compile(" + repr(production) + ",'native_cua_macos.py','exec'),core)\n"
        "core['sys']=SimpleNamespace(platform='darwin',argv=sys.argv,stdin=sys.stdin,stderr=sys.stderr)\n"
        "log=Path(os.environ['MINICODE_CUA_FIXTURE_LOG'])\n"
        "class RecordedSession(core['NativeCuaSession']):\n"
        " def dispatch(self,method,args,owner):\n"
        "  result=super().dispatch(method,args,owner)\n"
        "  with log.open('a',encoding='utf-8') as stream: stream.write(json.dumps({'receiver_mac':True,'method':method,'args':args,'owner':owner})+'\\n')\n"
        "  return result\n"
        "core['NativeCuaSession']=RecordedSession\ncore['main']()\n")
    return SimpleNamespace(helper=helper, source=source)


def test_native_selection_remains_bound_to_the_captured_receiving_os():
    assert receiving_implementation(NATIVE_PROVIDER, "macos") == MACOS_PROVIDER
    assert receiving_implementation(NATIVE_PROVIDER, "windows") == PROVIDER
    with pytest.raises(ValueError, match="Windows receiving environment"):
        receiving_implementation(PROVIDER, "macos")
    with pytest.raises(ValueError, match="macOS receiving environment"):
        receiving_implementation(MACOS_PROVIDER, "windows")
    with pytest.raises(ValueError, match="no adapter"):
        receiving_implementation(NATIVE_PROVIDER, "linux")
    selected = MCPServerConfig("cua_repl", command="receiving-node", env={
        "MINICODE_CUA_PROVIDER": MACOS_PROVIDER, "CUA_REPL_ENABLED_SURFACES": "computer",
        "MINICODE_CUA_PYTHON": "/receiving/python", "MINICODE_CUA_NATIVE_HELPER": "/receiving/cua-macos"})
    assert is_configured_cua(selected)
    attachment = SimpleNamespace(is_remote=True, peer_info={"platformOs": "macos"})
    actual = native_cua_config(selected, attachment, {"macos": {"bundle_ids": {"fixture.mac.editor": "deny"}}})
    assert actual.command == "receiving-node" and actual.args[:3] == ["--expose-internals", "--input-type=module", "--eval"]
    assert "ELECTRON_RUN_AS_NODE" not in actual.env
    with pytest.raises(ValueError, match="absolute independent helper path"):
        native_cua_config(replace(selected, env={**selected.env, "MINICODE_CUA_NATIVE_HELPER": "cua-macos"}), attachment, {})


@pytest.mark.asyncio
async def test_mac_wire_preserves_real_app_approval_ax_state_original_turn_and_revocation(tmp_path, monkeypatch, mac_wire):
    async with native_companion(tmp_path, monkeypatch,
            choice={"action": "accept", "content": {"persist": "always"}}, provider=NATIVE_PROVIDER,
            receiving_os="macos", receiver_source=mac_wire.source) as case:
        first = await case.client.call_tool("js", {"code": "var app=await cua.getApp({window_id:'11'}); await app.getState(); await app.screenshot(); await app.type({text:'fixture input'});"},
            request_owner=REQUEST_OWNER, request_meta={"x-codex-turn-metadata": {"session_id": "foreign", "turn_id": "foreign"}})
        assert not first.is_error, text(first)
        assert "AXTextArea" in text(first) and "unsaved fixture draft" in text(first)
        assert "macOS" in text(first) and "META/CMD" in text(first)
        assert len([item for item in first.content if item["type"] == "image"]) == 1
        assert len(case.approvals) == 1
        assert case.approvals[0]["_meta"]["tool_params"]["app"] == "fixture.mac.editor"
        actual = [row for row in rows(case.log) if row.get("receiver_mac")]
        assert all(row["owner"] == {**OWNER, "thread_id": OWNER["session_id"]} for row in actual)
        store = NativeAppApprovalStore(native_approval_home())
        approved = store.get("fixture.mac.editor")
        assert approved["bundle_id"] == "fixture.mac.editor" and approved["display_name"] == "Fixture Mac Editor"
        foreign = await case.client.call_tool("js", {"code": "await app.getState();"},
            request_owner={**REQUEST_OWNER, "turn_id": "foreign-turn"})
        assert foreign.is_error and "another thread or turn" in text(foreign)
        store.remove("fixture.mac.editor")
        revoked = await case.client.call_tool("js", {"code": "await app.type({text:'must not run'});"}, request_owner=REQUEST_OWNER)
        assert revoked.is_error and "approval was revoked" in text(revoked)
        assert len([row for row in rows(case.log) if row.get("native_mac") and row.get("method") == "type_text"]) == 1
        companion = next(iter(case.owner.instances.values()))
        await CuaTurn(companion, OWNER["session_id"], OWNER["turn_id"]).finish_after(())
        retired = await case.client.call_tool("js", {"code": "await app.getState();"}, request_owner=REQUEST_OWNER)
        assert retired.is_error and "KeyError" in text(retired)
        native = next(row["ready"] for row in rows(case.log) if row.get("native_mac") and row.get("ready"))
    assert not psutil.pid_exists(native["pid"])
    assert any(row.get("closed", {}).get("remainingTargetCount") == 0 for row in rows(case.log))


@pytest.mark.asyncio
async def test_mac_bundle_deny_overrides_default_allow_before_elicitation_or_native_authorization(tmp_path, monkeypatch, mac_wire):
    async with native_companion(tmp_path, monkeypatch,
            choice={"action": "accept", "content": {"persist": "session"}}, provider=MACOS_PROVIDER,
            receiving_os="macos", receiver_source=mac_wire.source,
            app_access={"default_app_access": "allow", "macos": {"bundle_ids": {"fixture.mac.editor": "deny"}}}) as case:
        result = await case.client.call_tool("js", {"code": "await cua.getApp({window_id:'11'});"}, request_owner=REQUEST_OWNER)
        assert result.is_error and "denied by the captured configuration" in text(result)
        assert not case.approvals
        assert not {"authorize", "get_state", "screenshot", "type_text"} & {
            row.get("method") for row in rows(case.log) if row.get("native_mac")}


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["owner_cancel", "reset", "turn_close"])
async def test_mac_pending_image_closes_the_original_native_process_and_drains_large_output(tmp_path, monkeypatch, mac_wire, caplog, ending):
    caplog.set_level("INFO", logger="backend.mcp.client")
    async with native_companion(tmp_path, monkeypatch,
            choice={"action": "accept", "content": {"persist": "session"}}, provider=MACOS_PROVIDER,
            receiving_os="macos", receiver_source=mac_wire.source, blocked=True) as case:
        cancel = asyncio.Event()
        active = asyncio.create_task(case.client.call_tool("js", {"code": "var app=await cua.getApp({window_id:'11'}); await app.screenshot();", "timeout_ms": 30000},
            request_owner={**REQUEST_OWNER, "cancel_event": cancel}))
        async with asyncio.timeout(10):
            while True:
                blocked = next((row for row in rows(case.log) if row.get("native_mac") and row.get("blocked")), None)
                if blocked:
                    break
                if active.done():
                    pytest.fail(text(await active))
                await asyncio.sleep(0.01)
        original = psutil.Process(blocked["pid"])
        created = original.create_time()
        if ending == "owner_cancel":
            cancel.set()
            with pytest.raises(asyncio.CancelledError):
                await asyncio.wait_for(active, 10)
        elif ending == "reset":
            result = await asyncio.wait_for(case.client.call_tool("js_reset"), 10)
            assert not result.is_error, text(result)
        else:
            assert await asyncio.wait_for(case.client.host.request("closeActiveTurn",
                {"sessionId": OWNER["session_id"], "turnId": OWNER["turn_id"]}), 10)
        if ending != "owner_cancel":
            assert (await asyncio.wait_for(active, 10)).is_error
        # Caller cancellation sends an asynchronous MCP notification. Observe
        # the original receiver's close before inspecting its native child.
        async with asyncio.timeout(10):
            while not (receiving_receipts := [record.args[2] for record in caplog.records
                    if record.name == "backend.mcp.client" and isinstance(record.args, tuple)
                    and len(record.args) == 3 and isinstance(record.args[2], dict)
                    and record.args[2].get("pid") == blocked["originalParentPid"]]):
                await asyncio.sleep(0.01)
        assert receiving_receipts[0]["code"] == 0
        assert receiving_receipts[0]["reason"] == (
            "original turn cancelled" if ending == "turn_close" else "original kernel cancelled")
        assert not original.is_running() or original.create_time() != created
        assert not psutil.pid_exists(blocked["originalParentPid"])
        receipts = [row for row in rows(case.log) if row.get("native_mac") and row.get("closed")]
        assert len(receipts) == 1 and receipts[0]["closed"]["remainingTargetCount"] == 0
        # Process-owned AX nonces disappear with the original helper; no new
        # process is launched just to impersonate another process's cleanup.
        assert len([row for row in rows(case.log) if row.get("native_mac") and row.get("ready")]) == 1


def test_mac_settings_requires_the_actual_independent_executable_probe_before_ready(tmp_path, monkeypatch, mac_wire):
    from backend.services import computer_use_settings as service

    monkeypatch.setattr(service, "os", SimpleNamespace(name="posix"))
    monkeypatch.setattr(service, "sys", SimpleNamespace(platform="darwin"))
    selected = MCPServerConfig("cua_repl", command=shutil.which("node"), env={
        "MINICODE_CUA_PROVIDER": NATIVE_PROVIDER, "CUA_REPL_ENABLED_SURFACES": "computer"})
    owner = {"session_id": "original", "conversation_id": "thread", "workspace_root": str(tmp_path)}
    ready = service._payload(owner, selected, "selection", ("local",), True)
    assert ready["available"] and ready["capabilities"]["persist_modes"] == ["session", "always"]
    monkeypatch.setenv("MINICODE_CUA_FIXTURE_IMPLEMENTATION", "minicode-win32")
    rejected = service._payload(owner, selected, "selection", ("local",), True)
    assert not rejected["available"] and rejected["status"] == "unavailable"
    assert "did not confirm" in rejected["reason"]


@pytest.mark.skipif(sys.platform != "darwin", reason="Actual independent macOS receiver read")
@pytest.mark.asyncio
async def test_production_macos_companion_reads_actual_windows_and_closes_its_native_process(tmp_path, monkeypatch, caplog):
    if not macos.native_macos_helper_path().is_file():
        pytest.skip("Independent macOS helper must be built before the actual receiving read")
    caplog.set_level("INFO", logger="backend.mcp.client")
    async with native_companion(tmp_path, monkeypatch, choice={"action": "decline"},
            provider=MACOS_PROVIDER, receiving_os="macos", production=True) as case:
        result = await case.client.call_tool("js", {"code": "var actualWindows=await cua.getState(); nodeRepl.write({actualWindowCount:actualWindows.length});"}, request_owner=REQUEST_OWNER)
        assert not result.is_error, text(result)
        assert "native macOS computer API" in text(result) and "actualWindowCount" in text(result)
        assert not case.approvals
        native_processes = [process for process in psutil.Process().children(recursive=True)
            if process.cmdline() == [str(macos.native_macos_helper_path())]]
        assert len(native_processes) == 1
        native = native_processes[0]
        created, parent = native.create_time(), native.ppid()
    assert not native.is_running() or native.create_time() != created
    receipts = [record.args[2] for record in caplog.records
        if record.name == "backend.mcp.client" and isinstance(record.args, tuple)
        and len(record.args) == 3 and isinstance(record.args[2], dict)
        and record.args[2].get("pid") == parent]
    assert len(receipts) == 1 and receipts[0]["code"] == 0
    assert receipts[0]["reason"] == "natural exit"
