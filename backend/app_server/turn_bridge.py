"""Turn execution and Codex v2 notification/approval projection for app-server."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from pathlib import Path
import time
from typing import Any, Callable
import uuid

from backend.async_cleanup import to_thread_cancel_safe
from .protocol import JsonRpcSession


@dataclass
class ActiveTurn:
    thread_id: str
    turn_id: str
    cancel_event: asyncio.Event
    task: asyncio.Task[None] | None = None
    steer_queue: list[str] = field(default_factory=list)


def _format_turn_input(raw_input: Any) -> tuple[str, list[dict[str, Any]]]:
    """Convert Codex v2 turn/start `input` items into MiniCode prompt text + attachments."""
    if isinstance(raw_input, str):
        return raw_input, []
    if not isinstance(raw_input, list):
        raise ValueError("turn/start input must be a list of input items")
    text_parts: list[str] = []
    attachments: list[dict[str, Any]] = []
    for item in raw_input:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("type") or "")
        if kind == "text":
            text = str(item.get("text") or "")
            if text:
                text_parts.append(text)
        elif kind in {"localImage", "image"}:
            attachments.append(dict(item))
        elif item.get("text"):
            text_parts.append(str(item["text"]))
    return "\n\n".join(text_parts), attachments


def _approval_decision_to_minicode(method: str, response: Any) -> dict[str, Any]:
    if not isinstance(response, dict):
        return {"action": "reject"}
    if method == "item/tool/requestUserInput":
        return {"action": "approve", "answers": dict(response.get("answers") or {})}
    if method == "item/permissions/requestApproval":
        perms = response.get("permissions")
        if isinstance(perms, dict) and perms:
            return {
                "action": "approve",
                "permissions": perms,
                "scope": response.get("scope", "turn"),
            }
        return {"action": "reject"}
    decision = str(response.get("decision") or "").strip()
    if decision in {"accept", "acceptForSession"}:
        return {
            "action": "approve",
            **({"persist": True} if decision == "acceptForSession" else {}),
        }
    if decision == "acceptWithExecpolicyAmendment":
        return {
            "action": "approve",
            "execpolicy_amendment": response.get("execpolicy_amendment"),
        }
    return {"action": "reject"}


def _minicode_approval_to_codex_request(
    thread_id: str,
    turn_id: str,
    request_id: str,
    tool_name: str,
    args: dict[str, Any],
) -> tuple[str, dict[str, Any]]:
    if tool_name == "request_user_input":
        return "item/tool/requestUserInput", {
            "threadId": thread_id,
            "turnId": turn_id,
            "itemId": request_id,
            "questions": list(args.get("questions") or []),
        }
    if tool_name in {"apply_patch", "write_file", "edit_file", "file_change"}:
        return "item/fileChange/requestApproval", {
            "threadId": thread_id,
            "turnId": turn_id,
            "itemId": request_id,
            "reason": args.get("reason") or "",
            "changes": args.get("changes") or args.get("files") or [],
        }
    if tool_name == "request_permissions":
        return "item/permissions/requestApproval", {
            "threadId": thread_id,
            "turnId": turn_id,
            "itemId": request_id,
            "reason": args.get("reason") or "",
            "permissions": args.get("permissions") or {},
        }
    raw_command = args.get("display_command") if args.get("display_command") is not None else args.get("command")
    if isinstance(raw_command, list):
        command_str = " ".join(str(part) for part in raw_command)
    else:
        command_str = str(raw_command or "")
    payload: dict[str, Any] = {
        "threadId": thread_id,
        "turnId": turn_id,
        "itemId": request_id,
        "command": command_str,
        "cwd": str(args.get("cwd") or ""),
        "reason": str(args.get("reason") or ""),
    }
    if args.get("proposed_execpolicy_amendment") is not None:
        payload["proposedExecpolicyAmendment"] = args["proposed_execpolicy_amendment"]
    if args.get("available_decisions") is not None:
        payload["availableDecisions"] = args["available_decisions"]
    return "item/commandExecution/requestApproval", payload


async def run_thread_turn(
    *,
    session: JsonRpcSession,
    service: Any,
    thread_id: str,
    turn_id: str,
    params: dict[str, Any],
    active_turn: ActiveTurn,
) -> None:
    """Execute one MiniCode SDK turn and emit Codex v2 notifications on `session`."""
    from backend.agent.run_context import RunContext
    from backend.artifact.store import ArtifactStore
    from backend.config import load_config
    from backend.llm.model_registry import create_session_llm
    from backend.permissions.checker import PermissionChecker
    from backend.permissions.context import PermissionContext
    from backend.sdk import create_session
    from backend.services.tool_registry_factory import build_tool_registry

    repo = service.repository
    record = await to_thread_cancel_safe(repo.get_conversation, thread_id)
    if record is None:
        await session.notify("error", {"threadId": thread_id, "turnId": turn_id, "willRetry": False, "error": {"message": "Thread not found"}})
        await session.notify("turn/completed", {"threadId": thread_id, "turn": {"id": turn_id, "status": "failed", "error": {"message": "Thread not found"}}})
        return

    prompt, attachments = _format_turn_input(params.get("input"))
    cwd = Path(params.get("cwd") or record.execution_cwd or record.workspace_root or service.default_workspace)
    config = await to_thread_cancel_safe(load_config, cwd=cwd)
    if params.get("model"):
        from dataclasses import replace
        config = replace(config, llm=replace(config.llm, model=str(params["model"])))

    await to_thread_cancel_safe(
        repo.append_transcript_message,
        thread_id,
        {"id": f"usr_{uuid.uuid4().hex}", "role": "user", "content": prompt, "attachments": attachments},
    )

    await session.notify("turn/started", {
        "threadId": thread_id,
        "turn": {"id": turn_id, "status": "inProgress", "items": []},
    })

    pending_approvals: dict[str, asyncio.Future[dict[str, Any]]] = {}
    approval_specs: dict[str, tuple[str, dict[str, Any]]] = {}

    async def approval_handler(request_id: str) -> dict[str, Any]:
        loop = asyncio.get_running_loop()
        fut = pending_approvals.get(request_id)
        if fut is None:
            fut = loop.create_future()
            pending_approvals[request_id] = fut
        if request_id not in approval_specs:
            await asyncio.sleep(0)
        spec = approval_specs.get(request_id) or ("run_command", {})
        method, req_params = _minicode_approval_to_codex_request(thread_id, turn_id, request_id, spec[0], spec[1])
        try:
            reply = await session.send_request(method, req_params)
            decision = _approval_decision_to_minicode(method, reply)
        except Exception:
            decision = {"action": "reject"}
        digest = spec[1].get("request_digest")
        if digest and "request_digest" not in decision:
            decision["request_digest"] = str(digest)
        await session.notify("serverRequest/resolved", {"threadId": thread_id, "turnId": turn_id, "itemId": request_id})
        if not fut.done():
            fut.set_result(decision)
        return decision

    llm_adapter = service.llm_factory(config) if callable(service.llm_factory) else None
    if llm_adapter is None:
        llm_adapter = await to_thread_cancel_safe(create_session_llm, config)

    artifact_store = ArtifactStore()
    tool_registry = build_tool_registry(
        artifact_store,
        workspace_root=cwd,
        config=config,
        llm_provider=llm_adapter,
        mcp_manager=service.mcp_manager,
    )
    permission_checker = PermissionChecker(config.permissions, cwd)
    mode = str(params.get("permissionMode") or record.permission_mode or "confirm")

    sdk_session = create_session(
        session_id=thread_id,
        llm=llm_adapter,
        tool_registry=tool_registry,
        artifact_store=artifact_store,
        permission_checker=permission_checker,
        permission_context=PermissionContext(mode=mode),
        approval_handler=approval_handler,
        workspace_root=cwd,
        config=config,
        metadata={"conversation_id": thread_id, "run_id": turn_id},
    )

    started_messages: set[str] = set()
    final_chunks: list[str] = []
    status = "completed"
    error_payload: dict[str, Any] | None = None

    try:
        async for event in sdk_session.query(prompt, run_context=RunContext(cancel_event=active_turn.cancel_event)):
            etype = event.type
            data = event.data or {}
            item_id = str(data.get("item_id") or data.get("tool_call_id") or f"msg_{turn_id}")

            if etype in {"approval_request", "request_user_input"}:
                req_id = str(data.get("tool_call_id") or data.get("request_id") or item_id)
                tname = "request_user_input" if etype == "request_user_input" else str(data.get("tool_name") or "run_command")
                raw_args = data.get("args")
                merged_spec = dict(raw_args) if isinstance(raw_args, dict) and raw_args else dict(data)
                for key in (
                    "display_command",
                    "cwd",
                    "reason",
                    "request_digest",
                    "proposed_execpolicy_amendment",
                    "available_decisions",
                    "questions",
                    "changes",
                    "files",
                    "permissions",
                ):
                    if key in data and data[key] is not None and not merged_spec.get(key):
                        merged_spec[key] = data[key]
                if "command" in data and data["command"] is not None and "command" not in merged_spec:
                    merged_spec["command"] = data["command"]
                approval_specs[req_id] = (tname, merged_spec)
            elif etype in {"agent_message.started"}:
                started_messages.add(item_id)
                await session.notify("item/started", {
                    "threadId": thread_id,
                    "turnId": turn_id,
                    "item": {"id": item_id, "type": "agentMessage"},
                })
            elif etype in {"agent_message.delta", "text_chunk"}:
                delta = str(data.get("delta") or data.get("content") or "")
                if delta:
                    if item_id not in started_messages:
                        started_messages.add(item_id)
                        await session.notify("item/started", {
                            "threadId": thread_id,
                            "turnId": turn_id,
                            "item": {"id": item_id, "type": "agentMessage"},
                        })
                    final_chunks.append(delta)
                    await session.notify("item/agentMessage/delta", {
                        "threadId": thread_id,
                        "turnId": turn_id,
                        "itemId": item_id,
                        "delta": delta,
                    })
            elif etype == "item.completed":
                item = dict(data.get("item") or {})
                await session.notify("item/completed", {
                    "threadId": thread_id,
                    "turnId": turn_id,
                    "item": item,
                })
            elif etype in {"thinking", "thinking_delta"}:
                delta = str(data.get("content") or data.get("delta") or "")
                if delta:
                    await session.notify("item/reasoning/textDelta", {
                        "threadId": thread_id,
                        "turnId": turn_id,
                        "itemId": item_id,
                        "delta": delta,
                    })
            elif etype == "tool_call":
                call_id = str(data.get("tool_call_id") or item_id)
                tname = str(data.get("tool_name") or "commandExecution")
                await session.notify("item/started", {
                    "threadId": thread_id,
                    "turnId": turn_id,
                    "item": {"id": call_id, "type": tname, "arguments": data.get("args") or {}},
                })
            elif etype == "tool_output_delta":
                call_id = str(data.get("tool_call_id") or item_id)
                await session.notify("item/commandExecution/outputDelta", {
                    "threadId": thread_id,
                    "turnId": turn_id,
                    "itemId": call_id,
                    "delta": str(data.get("delta") or ""),
                })
            elif etype == "tool_result":
                call_id = str(data.get("tool_call_id") or item_id)
                await session.notify("item/completed", {
                    "threadId": thread_id,
                    "turnId": turn_id,
                    "item": {
                        "id": call_id,
                        "type": str(data.get("tool_name") or "commandExecution"),
                        "aggregatedOutput": str(data.get("content") or ""),
                        "status": "failed" if data.get("is_error") else "completed",
                    },
                })
            elif etype == "turn.diff.updated":
                await session.notify("turn/diff/updated", {
                    "threadId": thread_id,
                    "turnId": turn_id,
                    **data,
                })
            elif etype == "turn.plan.updated":
                await session.notify("turn/plan/updated", {
                    "threadId": thread_id,
                    "turnId": turn_id,
                    **data,
                })
            elif etype == "done":
                usage = data.get("usage")
                if isinstance(usage, dict):
                    await session.notify("thread/tokenUsage/updated", {
                        "threadId": thread_id,
                        "turnId": turn_id,
                        "tokenUsage": {
                            "last": {
                                "inputTokens": int(usage.get("input_tokens") or 0),
                                "outputTokens": int(usage.get("output_tokens") or 0),
                                "cachedInputTokens": int(usage.get("cache_read_input_tokens") or 0),
                            }
                        },
                    })
                if str(data.get("status") or "") == "cancelled":
                    status = "interrupted"
            elif etype == "error":
                status = "failed"
                error_payload = {"message": str(data.get("message") or data.get("error") or "Turn failed")}
                await session.notify("error", {
                    "threadId": thread_id,
                    "turnId": turn_id,
                    "willRetry": bool(data.get("recoverable")),
                    "error": error_payload,
                })
    except asyncio.CancelledError:
        status = "interrupted"
    except Exception as exc:
        status = "failed"
        error_payload = {"message": str(exc)}
        await session.notify("error", {
            "threadId": thread_id,
            "turnId": turn_id,
            "willRetry": False,
            "error": error_payload,
        })
    finally:
        await sdk_session.aclose()
        artifact_store.shutdown()

    assistant_text = "".join(final_chunks)
    if assistant_text:
        await to_thread_cancel_safe(
            repo.append_transcript_message,
            thread_id,
            {"id": f"ast_{uuid.uuid4().hex}", "role": "assistant", "content": assistant_text, "timestamp": int(time.time() * 1000)},
        )
    turn_obj: dict[str, Any] = {"id": turn_id, "status": status}
    if error_payload:
        turn_obj["error"] = error_payload
    await session.notify("turn/completed", {"threadId": thread_id, "turn": turn_obj})
