import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createOpencodeClient } from "@opencode-ai/sdk/v2";
import { runOpenCode1, openCodePermissions } from "./opencode.mjs";

test("real OpenCode 1 SDK restores child permissions before approval and completes the native prompt", async () => {
  let stream, promptResponse;
  const requests = [], sessions = new Map();
  const emit = (type, properties) => stream.write(`data: ${JSON.stringify({ type, properties })}\n\n`);
  const json = (response, body) => { response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    let raw = ""; for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push([request.method, url.pathname, body]);
    if (url.pathname === "/event") {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      stream = response; emit("server.connected", {}); return;
    }
    if (url.pathname === "/session" && request.method === "POST") {
      const session = { id: "root", permission: body.permission };
      sessions.set("root", session); json(response, session); return;
    }
    if (url.pathname === "/session/child" && request.method === "PATCH") {
      sessions.get("child").permission = body.permission; json(response, sessions.get("child")); return;
    }
    if (url.pathname === "/session/child" && request.method === "GET") { json(response, sessions.get("child")); return; }
    if (url.pathname === "/session/status") { json(response, {}); return; }
    if (url.pathname === "/session/root/message") {
      promptResponse = response;
      const child = { id: "child", parentID: "root", permission: [{ permission: "*", pattern: "*", action: "deny" }, { permission: "edit", pattern: "secret/*", action: "deny" }] };
      sessions.set("child", child);
      emit("session.created", { info: child });
      emit("permission.asked", { id: "child-permission", sessionID: "child", permission: "bash", metadata: { command: "ls" }, patterns: ["ls"] });
      return;
    }
    if (url.pathname === "/permission/child-permission/reply") {
      const childPolicy = sessions.get("child").permission;
      assert.ok(childPolicy.some((rule) => rule.action === "ask" && rule.permission === "*"));
      assert.deepEqual(childPolicy.at(-1), { permission: "edit", pattern: "secret/*", action: "deny" });
      assert.equal(body.reply, "once");
      json(response, true);
      const info = { id: "answer", role: "assistant", sessionID: "root", finish: "stop", tokens: { input: 3, output: 4, reasoning: 1, cache: { read: 5, write: 2 } } };
      const part = { id: "text", type: "text", sessionID: "root", messageID: "answer", text: "Verified" };
      emit("message.updated", { info });
      emit("message.part.updated", { part });
      json(promptResponse, { info, parts: [part] });
      return;
    }
    response.writeHead(404); response.end();
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const events = [], approvals = [];
  const context = { emit: (event) => events.push(event), session() {}, onCancel() {}, approve: async (name, data) => { approvals.push([name, data]); return { action: "approve" }; } };
  const input = { action: "run", spec: { cwd: "/workspace", permission_mode: "default" }, model: "", prompt: "inspect", session_id: "" };
  const client = createOpencodeClient({ baseUrl, directory: input.spec.cwd });
  const close = async () => { stream?.end(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); };
  try {
    const result = await runOpenCode1(input, context, undefined, async () => ({ client, baseUrl, headers: {}, closed: new Promise(() => {}), close }));
    assert.equal(result.status, "completed");
    assert.deepEqual(result.usage, { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 5, cache_creation_input_tokens: 2, reasoning_output_tokens: 1 });
    assert.equal(approvals[0][1].id, "child-permission");
    assert.equal(events.filter((event) => event.kind === "text_delta").map((event) => event.text).join(""), "Verified");
    assert.ok(!("model" in requests.find(([method, path]) => method === "POST" && path.endsWith("/message"))[2]));
  } finally { if (server.listening) await close(); }
});

test("plan-mode native child inheritance starts denied", () => {
  const rules = openCodePermissions({ permission_mode: "plan" });
  assert.deepEqual(rules[0], { permission: "*", pattern: "*", action: "deny" });
  assert.ok(!rules.some((rule) => rule.action === "ask"));
  assert.ok(!rules.some((rule) => rule.permission === "task" && rule.action === "allow"));
});
