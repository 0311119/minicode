"""Native Codex app-server threads and turns.

Protocol verified against codex-cli 0.167.1 generated JSON schemas. MiniCode
never receives or repackages the official agent's authentication credentials.
"""
from __future__ import annotations

import asyncio
from contextlib import suppress
from typing import Any

from backend.agent.message import AgentEvent
from .codex_pool import acquire_codex_session
from .transport import AgentProtocolError, await_client_response


def _build_turn_input(prompt: str, attachments: Any) -> list[dict[str, Any]]:
    """Build Codex v2 turn/start input items from text prompt and attachments."""
    items: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
    if not isinstance(attachments, (list, tuple)):
        return items
    for attachment in attachments:
        if not isinstance(attachment, dict):
            continue
        kind = str(attachment.get("type") or "")
        if kind == "localImage" and attachment.get("path"):
            items.append({"type": "localImage", "path": str(attachment["path"])})
        elif kind == "image" and (attachment.get("url") or attachment.get("data_url")):
            items.append({"type": "image", "url": str(attachment.get("url") or attachment.get("data_url"))})
        elif attachment.get("path"):
            items.append({"type": "localImage", "path": str(attachment["path"])})
        elif attachment.get("url") or attachment.get("data_url"):
            items.append({"type": "image", "url": str(attachment.get("url") or attachment.get("data_url"))})
    return items


def _format_approval_decision(response: dict[str, Any] | None) -> dict[str, Any]:
    """Map MiniCode or Codex approval decisions to Codex v2 approval response fields."""
    if not isinstance(response, dict):
        return {"decision": "decline"}
    decision = response.get("decision")
    if isinstance(decision, dict):
        return {"decision": decision}
    if isinstance(decision, str) and decision in {
        "accept",
        "acceptForSession",
        "acceptWithExecpolicyAmendment",
        "decline",
        "cancel",
    }:
        payload: dict[str, Any] = {"decision": decision}
        if decision == "acceptWithExecpolicyAmendment" and response.get("execpolicy_amendment") is not None:
            payload["execpolicy_amendment"] = response["execpolicy_amendment"]
        return payload
    action = str(response.get("action") or "").strip()
    if action == "approve":
        if response.get("execpolicy_amendment") is not None:
            return {
                "decision": "acceptWithExecpolicyAmendment",
                "execpolicy_amendment": response["execpolicy_amendment"],
            }
        if response.get("persist") or response.get("scope") == "session" or response.get("for_session"):
            return {"decision": "acceptForSession"}
        return {"decision": "accept"}
    if action == "cancel":
        return {"decision": "cancel"}
    return {"decision": "decline"}


def _format_permissions_approval(
    requested: dict[str, Any],
    response: dict[str, Any] | None,
) -> dict[str, Any]:
    """Format Codex v2 item/permissions/requestApproval response payload."""
    if not isinstance(response, dict):
        return {"permissions": {}, "scope": "turn"}
    perms = response.get("permissions")
    action = str(response.get("action") or "").strip()
    decision = str(response.get("decision") or "").strip()
    approved = (
        action == "approve"
        or decision in {"accept", "acceptForSession"}
        or (
            isinstance(perms, dict)
            and bool(perms)
            and action != "reject"
            and decision not in {"decline", "cancel"}
        )
    )
    if not approved:
        return {"permissions": {}, "scope": "turn"}
    granted = dict(perms) if isinstance(perms, dict) and perms else dict(requested or {})
    default_scope = "session" if decision == "acceptForSession" or response.get("persist") else "turn"
    return {
        "permissions": granted,
        "scope": str(response.get("scope") or default_scope),
    }


async def run_codex(spec, *, prompt, model, session_id, emit, approve, save_session):
    full_access = spec.get("permission_mode") in {"bypass", "full_access", "bypassPermissions"}
    mode = {"approvalPolicy": "never" if full_access else "on-request",
            "sandbox": "read-only" if spec.get("permission_mode") == "plan" else "danger-full-access" if full_access else "workspace-write"}
    async with acquire_codex_session(spec) as lease:
        client = lease.client
        params = {"cwd": spec["cwd"], **mode, **({"model": model} if model else {})}
        if session_id:
            result = await client.request("thread/resume", {**params, "threadId": session_id})
        else:
            result = await client.request("thread/start", {**params, "ephemeral": False})
        native_id = result["thread"]["id"]
        await save_session(native_id)
        turn_input = _build_turn_input(prompt, spec.get("attachments"))
        result = await client.request("turn/start", {"threadId": native_id,
            "input": turn_input, **({"model": model} if model else {}),
            **({"effort": spec["reasoning_effort"]} if spec.get("reasoning_effort") is not None else {})})
        turn_id = result["turn"]["id"]
        active_text = {}
        finished_text = set()
        tools = set()
        usage = {}
        try:
            while True:
                message = await lease.notifications.get()
                method, data = message.get("method", ""), message.get("params") or {}
                if method == "_transport/closed":
                    await lease.invalidate()
                    raise AgentProtocolError("Codex exited before the turn completed")
                if data.get("threadId", native_id) != native_id or data.get("turnId", turn_id) != turn_id:
                    continue
                if "id" in message:
                    if method in {"item/commandExecution/requestApproval", "item/fileChange/requestApproval"}:
                        tool = "shell" if "commandExecution" in method else "file_change"
                        approval_args = {
                            k: v
                            for k, v in data.items()
                            if k in {
                                "command",
                                "cwd",
                                "reason",
                                "itemId",
                                "grantRoot",
                                "changes",
                                "proposedExecpolicyAmendment",
                                "availableDecisions",
                            }
                        }
                        response = await await_client_response(client, approve(tool, approval_args))
                        await client.respond(message["id"], _format_approval_decision(response))
                    elif method == "item/tool/requestUserInput":
                        response = await await_client_response(client, approve("request_user_input", {"questions": data.get("questions", [])}))
                        await client.respond(message["id"], {"answers": response.get("answers", {})})
                    elif method == "item/permissions/requestApproval":
                        requested_perms = data.get("permissions") or {}
                        response = await await_client_response(
                            client,
                            approve(
                                "permissions",
                                {
                                    "reason": data.get("reason", ""),
                                    "permissions": requested_perms,
                                    "itemId": data.get("itemId", ""),
                                },
                            ),
                        )
                        await client.respond(message["id"], _format_permissions_approval(requested_perms, response))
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
            interrupted = False
            try:
                await client.request("turn/interrupt", {"threadId": native_id, "turnId": turn_id}, timeout=3)
                interrupted = True
            except Exception:
                interrupted = False
            if not lease.pooled or not interrupted:
                with suppress(Exception):
                    await lease.invalidate()
            raise
