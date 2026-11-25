"""Official JavaScript SDK hosts with an owned process and native sessions."""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
import shutil
import signal

from backend.agent.message import AgentEvent
from backend.official_agents.transport import AgentProtocolError, JsonRpcClient, await_client_response

_BRIDGE = Path(__file__).with_name("node") / "bridge.mjs"


def _bridge_spec(spec: dict) -> dict:
    env = dict(spec.get("env", os.environ))
    command_override = str(spec.get("command") or "").strip()
    editor_node = str(env.get("MINICODE_EDITOR_NODE") or "").strip()
    valid_override = (
        spec.get("provider") == "cursor"
        and bool(command_override)
        and command_override != editor_node
        and Path(command_override).is_file()
        and os.access(command_override, os.X_OK)
    )
    path_node = shutil.which("node", path=env.get("PATH"))
    if valid_override:
        node = command_override
        env.pop("ELECTRON_RUN_AS_NODE", None)
    elif editor_node and ((Path(editor_node).is_file() and os.access(editor_node, os.X_OK)) or not path_node):
        node = editor_node
        env["ELECTRON_RUN_AS_NODE"] = "1"
    else:
        node = path_node
        env.pop("ELECTRON_RUN_AS_NODE", None)
    if not node:
        raise AgentProtocolError("官方 SDK 智能体需要本机安装 Node.js 22.13 或更高版本。", safe=True)
    return {"command": node, "args": [str(_BRIDGE)], "env": env, "cwd": spec.get("cwd")}


async def _descendants(pid: int) -> list[int]:
    """Remember detached SDK children before their parent can disappear."""
    if os.name == "nt":
        return []
    process = await asyncio.create_subprocess_exec(
        "ps", "-eo", "pid=,ppid=", stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    output, _ = await process.communicate()
    pairs = [tuple(map(int, line.split())) for line in output.splitlines() if len(line.split()) == 2]
    owned = {pid}
    while True:
        children = {child for child, parent in pairs if parent in owned}
        if children <= owned:
            return sorted(owned - {pid}, reverse=True)
        owned.update(children)


async def _close_bridge(client: JsonRpcClient):
    process = client.process
    descendants = await _descendants(process.pid) if process and process.returncode is None else []
    if process and process.returncode is None:
        try:
            await client.notify("cancel")
            await asyncio.wait_for(process.wait(), 2)
        except (TimeoutError, AgentProtocolError, BrokenPipeError):
            pass
        if os.name != "nt" and process.returncode is None:
            descendants = list(set(descendants) | set(await _descendants(process.pid)))
        if os.name == "nt" and process.returncode is None:
            killer = await asyncio.create_subprocess_exec(
                "taskkill", "/PID", str(process.pid), "/T", "/F",
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
            )
            await killer.wait()
    await client.close()
    # Muse owns a detached process group; killing only the Node group is not
    # enough after an interrupted handshake or a stalled SDK shutdown.
    for pid in descendants:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def _agent_event(row: dict) -> AgentEvent | None:
    kind, item_id = row.get("kind"), str(row.get("id") or "").strip()
    if kind in {"text_start", "text_delta", "text_end", "tool_start", "tool_output", "tool_end"} and not item_id:
        return None
    if kind == "text_start":
        return AgentEvent.agent_message_started(item_id=item_id)
    if kind == "text_delta":
        delta = str(row.get("text") or "")
        return AgentEvent.agent_message_delta(delta, item_id=item_id) if delta else None
    if kind == "text_end":
        return AgentEvent.agent_message_completed(
            str(row.get("text") or ""), item_id=item_id,
            source=row.get("source", "model_final"), status=row.get("status", "completed"),
        )
    if kind == "thinking":
        lifecycle = str(row.get("lifecycle") or "delta").strip().lower()
        text = str(row.get("text") or "")
        if lifecycle == "delta" and not text:
            return None
        return AgentEvent.thinking_chunk(
            text, item_id=item_id,
            source="model_reasoning", lifecycle=lifecycle,
        )
    if kind == "tool_start":
        args = row.get("args") if isinstance(row.get("args"), dict) else {}
        return AgentEvent.tool_call(item_id, str(row.get("name") or "tool"), args)
    if kind == "tool_output":
        text = str(row.get("text") or "")
        if not text:
            return None
        return AgentEvent.tool_output_delta(item_id, text, stream=row.get("stream", "stdout"))
    if kind == "tool_end":
        raw_status = str(row.get("status") or "").strip().lower()
        if raw_status in {"completed", "finished", "ok", ""}:
            normalized_status = "failed" if row.get("is_error") else "success"
        elif raw_status in {"success", "failed", "blocked", "partial", "timeout", "cancelled"}:
            normalized_status = raw_status
        else:
            normalized_status = "failed" if row.get("is_error") else "success"
        return AgentEvent.tool_result(
            item_id, str(row.get("text") or ""),
            is_error=bool(row.get("is_error")) or normalized_status == "failed",
            status=normalized_status,
        )
    return None


def _usage(provider: str, usage: dict) -> dict:
    if not usage or "input_tokens" in usage:
        return usage
    mapping = {"inputTokens": "input_tokens", "outputTokens": "output_tokens",
               "cacheReadTokens": "cache_read_input_tokens", "cacheWriteTokens": "cache_creation_input_tokens",
               "reasoningTokens": "reasoning_output_tokens"}
    if provider in {"cursor", "muse"}:
        return {target: usage[source] for source, target in mapping.items() if source in usage}
    return usage


async def _invoke_sdk(provider: str, spec: dict, *, action="run", prompt="", model="",
                      session_id="", emit=None, approve=None, save_session=None, on_url=None) -> dict:
    client = JsonRpcClient(_bridge_spec(spec))
    try:
        await client.start()
        await client.notify("start", {
            "provider": provider, "action": action, "spec": spec,
            "prompt": prompt, "model": model, "session_id": session_id,
        })
        while True:
            row = await client.notifications.get()
            method, data = row.get("method"), row.get("params", {})
            if method == "bridge/done":
                if isinstance(data.get("usage"), dict):
                    data["usage"] = _usage(provider, data["usage"])
                return data
            if method in {"bridge/error", "_transport/closed"}:
                raise AgentProtocolError(
                    data.get("message") or "Official SDK connection failed",
                    safe=bool(method == "bridge/error" and data.get("safe")),
                )
            if method == "bridge/session" and save_session:
                await save_session(data["id"])
            elif method == "bridge/url" and on_url:
                await on_url(data["url"])
            elif method == "bridge/event" and emit:
                event = _agent_event(data)
                if event:
                    await emit(event)
            elif method == "bridge/approve":
                answer = await await_client_response(client, approve(data.get("name", "tool"), data)) if approve else {"action": "reject"}
                await client.respond(row["id"], answer)
    finally:
        await _close_bridge(client)


async def run_cursor(spec: dict, **kwargs) -> dict:
    return await _invoke_sdk("cursor", spec, **kwargs)


async def run_muse(spec: dict, **kwargs) -> dict:
    return await _invoke_sdk("muse", spec, **kwargs)


async def probe_cursor(spec: dict) -> dict:
    return await asyncio.wait_for(_invoke_sdk("cursor", spec, action="probe"), 30)


async def probe_muse(spec: dict) -> dict:
    return await asyncio.wait_for(_invoke_sdk("muse", spec, action="probe"), 30)


async def start_cursor_login(spec: dict, on_url) -> dict:
    return await _invoke_sdk("cursor", spec, action="login", on_url=on_url)


async def logout_cursor(spec: dict) -> dict:
    return await _invoke_sdk("cursor", spec, action="logout")
