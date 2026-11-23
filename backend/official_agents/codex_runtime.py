"""Native Codex app-server threads and turns.

Protocol verified against codex-cli 0.167.1 generated JSON schemas. MiniCode
never receives or repackages the official agent's authentication credentials.
"""
from __future__ import annotations

import asyncio
from contextlib import suppress

from backend.agent.message import AgentEvent
from .transport import AgentProtocolError, await_client_response, open_official_agent


async def run_codex(spec, *, prompt, model, session_id, emit, approve, save_session):
    full_access = spec.get("permission_mode") in {"bypass", "full_access", "bypassPermissions"}
    mode = {"approvalPolicy": "never" if full_access else "on-request",
            "sandbox": "read-only" if spec.get("permission_mode") == "plan" else "danger-full-access" if full_access else "workspace-write"}
    async with open_official_agent(spec) as client:
        params = {"cwd": spec["cwd"], **mode, **({"model": model} if model else {})}
        if session_id:
            result = await client.request("thread/resume", {**params, "threadId": session_id})
        else:
            result = await client.request("thread/start", {**params, "ephemeral": False})
        native_id = result["thread"]["id"]
        await save_session(native_id)
        result = await client.request("turn/start", {"threadId": native_id,
            "input": [{"type": "text", "text": prompt}], **({"model": model} if model else {})})
        turn_id = result["turn"]["id"]
        active_text = {}
        finished_text = set()
        tools = set()
        usage = {}
        try:
            while True:
                message = await client.notifications.get()
                method, data = message.get("method", ""), message.get("params") or {}
                if method == "_transport/closed":
                    raise AgentProtocolError("Codex exited before the turn completed")
                if data.get("threadId", native_id) != native_id or data.get("turnId", turn_id) != turn_id:
                    continue
                if "id" in message:
                    if method in {"item/commandExecution/requestApproval", "item/fileChange/requestApproval"}:
                        tool = "shell" if "commandExecution" in method else "file_change"
                        response = await await_client_response(client, approve(tool, {k: v for k, v in data.items()
                            if k in {"command", "cwd", "reason", "itemId", "grantRoot", "changes"}}))
                        await client.respond(message["id"], {"decision": "accept" if response.get("action") == "approve" else "decline"})
                    elif method == "item/tool/requestUserInput":
                        response = await await_client_response(client, approve("request_user_input", {"questions": data.get("questions", [])}))
                        await client.respond(message["id"], {"answers": response.get("answers", {})})
                    elif method == "item/permissions/requestApproval":
                        # Empty grants preserve the agent's original sandbox.
                        await client.respond(message["id"], {"permissions": {}, "scope": "turn"})
                    else:
                        await client.respond(message["id"], error={"code": -32601, "message": "Unsupported client request"})
                    continue
                item = data.get("item") or {}
                item_id = str(data.get("itemId") or item.get("id") or "agent-message")
                if method == "item/started" and item.get("type") == "agentMessage":
                    active_text[item_id] = ""
                    await emit(AgentEvent.agent_message_started(item_id=item_id, source="model"))
                elif method == "item/agentMessage/delta":
                    delta = data.get("delta", "")
                    if not delta:
                        continue
                    if item_id not in active_text:
                        active_text[item_id] = ""
                        await emit(AgentEvent.agent_message_started(item_id=item_id, source="model"))
                    active_text[item_id] += delta
                    await emit(AgentEvent.agent_message_delta(delta, item_id=item_id, source="model"))
                elif method == "item/completed" and item.get("type") == "agentMessage":
                    text = item.get("text", active_text.get(item_id, ""))
                    event = AgentEvent.agent_message_completed(text, item_id=item_id,
                        source="commentary" if item.get("phase") == "commentary" else "model_final")
                    if item.get("phase"):
                        event.data["item"]["phase"] = item["phase"]
                    await emit(event)
                    finished_text.add(item_id)
                elif method in {"item/reasoning/summaryTextDelta", "item/reasoning/textDelta"} and data.get("delta"):
                    await emit(AgentEvent.thinking_chunk(data["delta"], item_id=item_id, source="model"))
                elif method == "item/started" and item.get("type") in {"commandExecution", "fileChange", "mcpToolCall", "webSearch"}:
                    tools.add(item_id)
                    args = {k: v for k, v in item.items() if k in {"command", "cwd", "changes", "server", "tool", "arguments", "query"}}
                    await emit(AgentEvent.tool_call(item_id, item["type"], args))
                elif method == "item/commandExecution/outputDelta" and data.get("delta"):
                    await emit(AgentEvent.tool_output_delta(item_id, data["delta"]))
                elif method == "item/completed" and item_id in tools:
                    output = item.get("aggregatedOutput") or item.get("result") or item.get("status") or ""
                    await emit(AgentEvent.tool_result(item_id, str(output)[:60000],
                        is_error=item.get("status") in {"failed", "declined"} or item.get("exitCode", 0) not in (0, None)))
                elif method == "turn/plan/updated":
                    await emit(AgentEvent("turn.plan.updated", {"plan": data.get("plan", []), "explanation": data.get("explanation", "")}))
                elif method == "thread/tokenUsage/updated":
                    total = (data.get("tokenUsage") or {}).get("last", {})
                    usage = {"input_tokens": total.get("inputTokens", 0), "output_tokens": total.get("outputTokens", 0),
                             "cache_read_input_tokens": total.get("cachedInputTokens", 0)}
                elif method == "turn/completed":
                    turn = data.get("turn", {})
                    if turn.get("id", turn_id) != turn_id:
                        continue
                    for key, value in active_text.items():
                        if key not in finished_text:
                            await emit(AgentEvent.agent_message_completed(value, item_id=key))
                    status = turn.get("status")
                    error = turn.get("error") or {}
                    if status == "failed":
                        raise AgentProtocolError(str(error.get("message") or "Codex turn failed"))
                    if status not in {"completed", "interrupted"}:
                        raise AgentProtocolError("Codex returned an unrecognized turn outcome")
                    return {"status": "cancelled" if status == "interrupted" else "completed", "usage": usage}
                elif method == "error" and not data.get("willRetry", False):
                    raise AgentProtocolError(str((data.get("error") or {}).get("message") or "Codex request failed"))
        except asyncio.CancelledError:
            with suppress(Exception):
                await client.request("turn/interrupt", {"threadId": native_id, "turnId": turn_id}, timeout=3)
            raise
