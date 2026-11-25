"""Claude Agent SDK bridge, preserving its native sessions and tool approvals."""
from __future__ import annotations

import asyncio
from pathlib import Path
import re
import uuid

from backend.agent.message import AgentEvent
from backend.official_agents.transport import AgentProtocolError, JsonRpcClient, await_client_response
from backend.secret_redaction import redact_secrets


_RATE_LIMIT_OR_API_ERROR_RE = re.compile(
    r"(?:429|502|503|504|api\s*error|rate[_\s-]*limit|service\s+unavailable|overloaded)",
    re.IGNORECASE,
)


def _bridge_spec(spec):
    from backend.official_agents.sdk_runtime import _bridge_spec as sdk_bridge_spec
    return {**sdk_bridge_spec(spec), "args": [str(Path(__file__).with_name("node") / "claude.mjs")]}


async def probe_claude(spec):
    async with JsonRpcClient(_bridge_spec(spec)) as client:
        return await client.request("probe", {"command": spec["command"], "cwd": spec["cwd"]}, timeout=60)


_CLAUDE_ACTIVITY_KIND_MAP = {
    "bash": "commandExecution",
    "read": "fileRead",
    "edit": "fileChange",
    "write": "fileChange",
    "multiedit": "fileChange",
    "notebookedit": "fileChange",
    "glob": "workspaceSearch",
    "grep": "workspaceSearch",
    "ls": "workspaceList",
    "websearch": "webSearch",
    "webfetch": "webSearch",
}


async def run_claude(spec, *, prompt, model, session_id, emit, approve, save_session):
    turn_key = uuid.uuid4().hex
    texts, open_items, announced_tools = {}, set(), set()
    tool_names: dict[str, str] = {}
    message_number = 0
    message_ordinals = {}

    async def complete_messages():
        for item_id in tuple(open_items):
            await emit(AgentEvent.agent_message_completed(texts[item_id], item_id=item_id))
            open_items.discard(item_id)

    async with JsonRpcClient(_bridge_spec(spec)) as client:
        task = asyncio.create_task(client.request("run", {"command": spec["command"], "cwd": spec["cwd"],
            "prompt": prompt, "model": model, "session_id": session_id, "permission_mode": spec.get("permission_mode", "confirm"),
            **({"effort": spec["reasoning_effort"]} if spec.get("reasoning_effort") is not None else {})}, timeout=None))
        event_task = None
        try:
            while not task.done() or not client.notifications.empty():
                event_task = asyncio.create_task(client.notifications.get())
                done, _ = await asyncio.wait([task, event_task], return_when=asyncio.FIRST_COMPLETED)
                if event_task not in done:
                    if client.notifications.empty():
                        event_task.cancel()
                        await asyncio.gather(event_task, return_exceptions=True)
                        break
                    value = await event_task
                else:
                    value = event_task.result()
                event_task = None
                method = value.get("method")
                if method == "_transport/closed":
                    if not task.done(): raise AgentProtocolError("Claude SDK closed before completing the turn")
                    continue
                if method == "sdk/approval":
                    payload = value.get("params") or {}
                    answer = await await_client_response(client,
                        approve(str(payload.get("tool") or "Claude tool"), payload.get("args") or {}), terminal=task)
                    await client.respond(value["id"], result=answer)
                    continue
                if method != "sdk/message": continue
                message = value.get("params") or {}
                if isinstance(message.get("session_id"), str) and message["session_id"]:
                    await save_session(message["session_id"])
                if message.get("type") == "stream_event":
                    event = message.get("event") or {}
                    kind = event.get("type")
                    if kind == "message_start":
                        message_number += 1
                        native_id = (event.get("message") or {}).get("id")
                        if native_id: message_ordinals[native_id] = message_number
                    item_id = f"claude-{turn_key}-{message_number}-{event.get('index', 0)}"
                    if kind == "content_block_delta":
                        delta = event.get("delta") or {}
                        if delta.get("type") == "text_delta":
                            text_delta = str(delta.get("text") or "")
                            if not text_delta:
                                continue
                            if item_id not in texts:
                                texts[item_id] = ""
                                open_items.add(item_id)
                                await emit(AgentEvent.agent_message_started(item_id=item_id))
                            texts[item_id] += text_delta
                            await emit(AgentEvent.agent_message_delta(text_delta, item_id=item_id))
                        elif delta.get("type") == "thinking_delta":
                            thinking_delta = str(delta.get("thinking") or "")
                            if thinking_delta:
                                await emit(AgentEvent.thinking_chunk(thinking_delta, item_id=item_id, source="claude"))
                    elif kind == "message_stop": await complete_messages()
                elif message.get("type") == "system" and message.get("subtype") == "api_retry":
                    raw_attempt = message.get("attempt")
                    raw_max = message.get("max_retries")
                    raw_delay = message.get("retry_delay_ms")
                    raw_status = message.get("error_status")
                    attempt = raw_attempt if isinstance(raw_attempt, int) and not isinstance(raw_attempt, bool) and raw_attempt >= 0 else None
                    max_retries = raw_max if isinstance(raw_max, int) and not isinstance(raw_max, bool) and raw_max >= 0 else None
                    retry_delay_ms = raw_delay if isinstance(raw_delay, int) and not isinstance(raw_delay, bool) and raw_delay >= 0 else None
                    status_code = raw_status if isinstance(raw_status, int) and not isinstance(raw_status, bool) and 100 <= raw_status <= 599 else None
                    provider_err = str(message.get("error") or "").strip()[:256]
                    detail_parts = [f"HTTP {status_code}" if status_code else "", provider_err]
                    error_detail = redact_secrets(" · ".join(part for part in detail_parts if part)) or "Claude 请求重试中"
                    summary_text = (
                        f"正在重试 {attempt}/{max_retries}"
                        if attempt is not None and max_retries is not None
                        else "正在重试"
                    )
                    await emit(AgentEvent.progress(
                        summary_text,
                        stage="status",
                        status="info",
                        id=f"provider:claude:{turn_key}:retry:{attempt or 0}",
                        operation_id=f"provider:claude:{turn_key}",
                        phase="recover",
                        label="provider",
                        provider_state="reconnecting",
                        error_message=error_detail,
                        retry_attempt=attempt,
                        max_retries=max_retries,
                        retry_after_ms=retry_delay_ms,
                        status_code=status_code,
                        provider_error_code=provider_err,
                        visibility="timeline",
                    ))
                elif message.get("type") == "assistant":
                    native_message = message.get("message") or {}
                    native_id = native_message.get("id")
                    if native_id:
                        if native_id not in message_ordinals:
                            message_number += 1
                            message_ordinals[native_id] = message_number
                        ordinal = message_ordinals[native_id]
                    else:
                        ordinal = message_number or 1
                    assistant_error = str(message.get("error") or "").strip()[:256]
                    if assistant_error:
                        await emit(AgentEvent.progress(
                            f"Claude 接口返回异常（{assistant_error}）",
                            stage="status",
                            status="failed",
                            id=f"provider:claude:{turn_key}:assistant:{ordinal}:{assistant_error}",
                            operation_id=f"provider:claude:{turn_key}",
                            phase="recover",
                            label="provider",
                            provider_state="failed",
                            provider_error_code=assistant_error,
                            error_message=assistant_error,
                            visibility="timeline",
                        ))
                    content = native_message.get("content", [])
                    ordinal_prefix = f"claude-{turn_key}-{ordinal}-"
                    for index, block in enumerate(content):
                        if not isinstance(block, dict): continue
                        if block.get("type") == "tool_use":
                            tool_id = str(block.get("id") or "")
                            if tool_id and tool_id not in announced_tools:
                                announced_tools.add(tool_id)
                                name = str(block.get("name") or "Claude tool")
                                tool_names[tool_id] = name
                                activity_kind = _CLAUDE_ACTIVITY_KIND_MAP.get(name.strip().lower(), "")
                                tool_args = block.get("input") if isinstance(block.get("input"), dict) else {}
                                await emit(AgentEvent.tool_call(tool_id, name, tool_args, activity_kind=activity_kind))
                        elif block.get("type") == "text" and block.get("text"):
                            block_text = str(block["text"])
                            item_id = f"{ordinal_prefix}{index}"
                            already_emitted = item_id in texts or any(
                                existing == block_text or existing.strip() == block_text.strip()
                                for k, existing in texts.items()
                                if k.startswith(ordinal_prefix)
                            )
                            if not already_emitted:
                                texts[item_id] = block_text
                                open_items.add(item_id)
                                await emit(AgentEvent.agent_message_started(item_id=item_id))
                                await emit(AgentEvent.agent_message_delta(block_text, item_id=item_id))
                    await complete_messages()
                elif message.get("type") == "user":
                    content = (message.get("message") or {}).get("content", [])
                    if not isinstance(content, list): continue
                    for block in content:
                        if not isinstance(block, dict) or block.get("type") != "tool_result": continue
                        output = block.get("content", "")
                        if isinstance(output, list):
                            output = "\n".join(str(part.get("text") or "") for part in output if isinstance(part, dict))
                        tool_id = str(block.get("tool_use_id") or "")
                        if tool_id:
                            name = tool_names.get(tool_id, "")
                            activity_kind = _CLAUDE_ACTIVITY_KIND_MAP.get(name.strip().lower(), "") if name else ""
                            output_text = str(output)[:60000]
                            is_err = bool(block.get("is_error"))
                            first_line = ""
                            if is_err and output_text:
                                first_raw = next((line.strip() for line in output_text.splitlines() if line.strip()), "")
                                first_line = redact_secrets(first_raw)[:240]
                            await emit(AgentEvent.tool_result(
                                tool_id,
                                output_text,
                                is_error=is_err,
                                status="failed" if is_err else "success",
                                tool_name=name,
                                activity_kind=activity_kind,
                                display_summary=first_line if is_err else "",
                                user_summary=first_line if is_err else "",
                            ))
                            if is_err and first_line and _RATE_LIMIT_OR_API_ERROR_RE.search(first_line):
                                await emit(AgentEvent.progress(
                                    f"{name or '工具'}遇到上游限制或异常",
                                    stage="status",
                                    status="failed",
                                    id=f"provider:claude:{turn_key}:toolerr:{tool_id}",
                                    operation_id=f"provider:claude:{turn_key}",
                                    phase="recover",
                                    label="provider",
                                    provider_state="reconnecting",
                                    error_message=f"{name or '工具'}: {first_line}"[:500],
                                    tool_call_id=tool_id,
                                    tool_name=name,
                                    visibility="timeline",
                                ))
                elif message.get("type") == "result":
                    fallback = message.get("result")
                    if isinstance(fallback, str) and fallback and not texts and not message.get("is_error"):
                        item_id = f"claude-{turn_key}-final"
                        await emit(AgentEvent.agent_message_started(item_id=item_id))
                        await emit(AgentEvent.agent_message_delta(fallback, item_id=item_id))
                        await emit(AgentEvent.agent_message_completed(fallback, item_id=item_id))
            await complete_messages()
            return await task
        finally:
            if event_task is not None and not event_task.done():
                event_task.cancel()
            if not task.done(): task.cancel()
            await asyncio.gather(task, *([event_task] if event_task else []), return_exceptions=True)
