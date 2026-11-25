"""Pi's native RPC agent, with Pi's blocking extension permission hook."""
from __future__ import annotations

import asyncio
import contextlib
import json
from pathlib import Path
import uuid

from backend.agent.message import AgentEvent
from backend.official_agents.transport import AgentProtocolError, JsonRpcClient, await_client_response


class PiClient(JsonRpcClient):
    async def _read(self):
        assert self.process and self.process.stdout
        failure = AgentProtocolError("Pi exited before completing its request")
        try:
            while line := await self.process.stdout.readline():
                if not line.strip():
                    continue
                value = json.loads(line)
                if not isinstance(value, dict):
                    raise AgentProtocolError("Pi returned an invalid RPC record")
                if value.get("type") == "response" and "id" in value:
                    future = self._pending.pop(str(value["id"]), None)
                    if future is not None and not future.done():
                        if value.get("success") is True:
                            future.set_result(value.get("data") or {})
                        else:
                            future.set_exception(AgentProtocolError("Pi rejected its " + str(value.get("command", "RPC")) + " request"))
                else:
                    self.notifications.put_nowait(value)
        except asyncio.CancelledError:
            raise
        except Exception:
            failure = AgentProtocolError("Pi returned an invalid or oversized RPC stream")
        finally:
            self._eof = True
            self.closed.set()
            self._fail_pending(failure)
            try:
                self.notifications.put_nowait({"type": "_closed"})
            except asyncio.QueueFull:
                self.notifications.get_nowait()
                self.notifications.put_nowait({"type": "_closed"})

    async def request(self, method, params=None, timeout=30):
        self._counter += 1
        request_id = str(self._counter)
        future = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        try:
            await self._write({"type": method, "id": request_id, **(params or {})})
            return await asyncio.wait_for(future, timeout)
        finally:
            self._pending.pop(request_id, None)
            if not future.done(): future.cancel()

    async def send(self, value):
        await self._write(value)


def _models(result):
    models = []
    for model in result.get("models", []):
        if not isinstance(model, dict) or not model.get("id") or not model.get("provider"):
            continue
        efforts = model.get("thinkingLevels") or list((model.get("thinkingLevelMap") or {}).keys())
        models.append({"id": f'{model["provider"]}/{model["id"]}', "name": model.get("name") or model["id"],
            "description": model["provider"], "reasoning_efforts": efforts if isinstance(efforts, list) else []})
    return models


async def probe_pi(spec):
    probe_spec = {**spec, "args": ["--mode", "rpc", "--no-session"]}
    async with PiClient(probe_spec) as client:
        result = await client.request("get_available_models")
        state = await client.request("get_state")
        models = _models(result)
        return {"auth": {"status": "unknown" if models else "signed_out",
            "label": str((state.get("model") or {}).get("provider") or "Pi")}, "models": models}


def _content(value):
    if isinstance(value, str): return value
    if isinstance(value, dict): return _content(value.get("content", []))
    if isinstance(value, list):
        return "\n".join(str(item.get("text") or "") for item in value if isinstance(item, dict) and item.get("type") == "text")
    return ""


async def run_pi(spec, *, prompt, model, session_id, emit, approve, save_session):
    sessions = Path(spec["profile_path"]) / "sessions"
    sessions.mkdir(parents=True, exist_ok=True)
    args = ["--mode", "rpc", "--session-dir", str(sessions), "--extension", str(Path(__file__).with_name("pi_permission.mjs"))]
    if session_id:
        args.extend(["--session", session_id])
    run_spec = {**spec, "args": args}
    turn_key = uuid.uuid4().hex
    texts, open_items, tools = {}, set(), set()
    message_number = 0
    failure = None
    usage = {}
    saved_session = session_id

    async def publish_session(state):
        nonlocal saved_session
        value = state.get("sessionFile")
        if isinstance(value, str) and value and value != saved_session:
            await save_session(value)
            saved_session = value

    async def complete_messages():
        for item_id in tuple(open_items):
            await emit(AgentEvent.agent_message_completed(texts[item_id], item_id=item_id))
            open_items.discard(item_id)

    async with PiClient(run_spec) as client:
        try:
            # RPC starts after session_start. Refuse a turn if our injected
            # approval owner did not load; an unguarded Pi is never a fallback.
            initial_state = await client.request("get_state")
            ready = False
            buffered = []
            while not client.notifications.empty():
                value = client.notifications.get_nowait()
                if value.get("type") == "extension_ui_request" and value.get("message") == "minicode.permission.ready":
                    ready = True
                else:
                    buffered.append(value)
            for value in buffered: client.notifications.put_nowait(value)
            if not ready:
                raise AgentProtocolError("Pi did not load the MiniCode permission hook")
            await publish_session(initial_state)
            if model:
                catalog = await client.request("get_available_models")
                selected = next((entry for entry in catalog.get("models", [])
                    if isinstance(entry, dict) and f'{entry.get("provider")}/{entry.get("id")}' == model), None)
                if selected is None:
                    raise AgentProtocolError("The selected model is not available in Pi")
                await client.request("set_model", {"provider": selected["provider"], "modelId": selected["id"]})
            await client.request("prompt", {"message": prompt}, timeout=60)
            while True:
                value = await client.notifications.get()
                kind = value.get("type")
                if kind == "_closed":
                    raise AgentProtocolError("Pi exited before the turn completed")
                if kind == "extension_ui_request":
                    request_id = value.get("id")
                    method = value.get("method")
                    if method == "notify": continue
                    if method == "confirm" and value.get("title") == "MiniCode tool approval":
                        try: payload = json.loads(value.get("message", ""))
                        except (TypeError, ValueError): raise AgentProtocolError("Invalid Pi tool approval") from None
                        if not isinstance(payload, dict):
                            raise AgentProtocolError("Invalid Pi tool approval")
                        raw_input = {} if payload.get("input") is None else payload.get("input")
                        if not isinstance(raw_input, dict):
                            raise AgentProtocolError("Invalid Pi tool approval")
                        answer = await await_client_response(client, approve(str(payload.get("tool") or "Pi tool"), raw_input))
                        await client.send({"type": "extension_ui_response", "id": request_id,
                            "confirmed": answer.get("action") in {"approve", "allow", "approve_once"}})
                    elif request_id:
                        answer = await await_client_response(client, approve("ask_user", {"prompt": value.get("title") or value.get("message") or "Pi extension",
                            "options": value.get("options", []), "prompt_type": method}))
                        response = {"type": "extension_ui_response", "id": request_id}
                        if method == "confirm": response["confirmed"] = answer.get("action") in {"approve", "allow", "approve_once"}
                        elif isinstance(answer.get("value"), str): response["value"] = answer["value"]
                        else: response["cancelled"] = True
                        await client.send(response)
                elif kind == "message_start" and (value.get("message") or {}).get("role") == "assistant":
                    message_number += 1
                elif kind == "message_update":
                    delta = value.get("assistantMessageEvent") or {}
                    item_id = f"pi-{turn_key}-{message_number}-{delta.get('contentIndex', 0)}"
                    if delta.get("type") == "text_delta":
                        text = str(delta.get("delta") or "")
                        if text:
                            if item_id not in texts:
                                texts[item_id] = ""
                                open_items.add(item_id)
                                await emit(AgentEvent.agent_message_started(item_id=item_id))
                            texts[item_id] += text
                            await emit(AgentEvent.agent_message_delta(text, item_id=item_id))
                    elif delta.get("type") == "thinking_delta":
                        thinking_text = str(delta.get("delta") or "")
                        if thinking_text:
                            await emit(AgentEvent.thinking_chunk(thinking_text, item_id=item_id, source="pi"))
                elif kind == "message_end":
                    message = value.get("message") or {}
                    if message.get("role") != "assistant": continue
                    if message.get("stopReason") == "error": failure = "Pi reported a model error"
                    if isinstance(message.get("usage"), dict): usage = message["usage"]
                    fallback = _content(message.get("content"))
                    if fallback and not any(key.startswith(f"pi-{turn_key}-{message_number}-") for key in texts):
                        item_id = f"pi-{turn_key}-{message_number}-0"
                        texts[item_id] = fallback
                        open_items.add(item_id)
                        await emit(AgentEvent.agent_message_started(item_id=item_id))
                        await emit(AgentEvent.agent_message_delta(fallback, item_id=item_id))
                    await complete_messages()
                elif kind == "tool_execution_start":
                    tool_id = str(value.get("toolCallId") or "")
                    if tool_id:
                        tools.add(tool_id)
                        await emit(AgentEvent.tool_call(tool_id, str(value.get("toolName") or "Pi tool"), value.get("args") or {}))
                elif kind == "tool_execution_update":
                    text = _content(value.get("partialResult"))
                    if text and value.get("toolCallId"):
                        await emit(AgentEvent.tool_output_delta(str(value["toolCallId"]), text[:60000]))
                elif kind == "tool_execution_end":
                    tool_id = str(value.get("toolCallId") or "")
                    if tool_id:
                        await emit(AgentEvent.tool_result(tool_id, _content(value.get("result"))[:60000], is_error=bool(value.get("isError"))))
                        tools.discard(tool_id)
                elif kind == "agent_end":
                    await complete_messages()
                    state = await client.request("get_state")
                    await publish_session(state)
                    return {"status": "failed" if failure else "completed", "reason": failure or "", "usage": usage}
        except asyncio.CancelledError:
            with contextlib.suppress(Exception): await client.request("abort", timeout=2)
            for tool_id in tools:
                await emit(AgentEvent.tool_result(tool_id, "Pi turn cancelled", is_error=True, status="cancelled"))
            raise
