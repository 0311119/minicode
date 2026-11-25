import test from "node:test";
import assert from "node:assert/strict";
import { runCursor, probeCursor, cursorAuth } from "./cursor.mjs";
import { runMuse, probeMuse } from "./muse.mjs";
import { runOpenCode1, openCodePermissions } from "./opencode.mjs";

function context() {
  const events = [], sessions = [], approvals = [];
  return { events, sessions, approvals, emit: (row) => events.push(row), session: (id) => sessions.push(id),
    url: () => {}, onCancel(fn) { this.cancel = fn; },
    approve: async (name, data) => { approvals.push({ name, data }); return { action: "approve" }; } };
}
const input = (provider) => ({ provider, action: "run", spec: { command: provider, env: {}, cwd: "/workspace", profile_path: "/profile", permission_mode: "default" }, prompt: "inspect", model: "model", session_id: "" });

function cursorSdk(status = "finished") {
  const calls = [];
  class FileCredentialStore { constructor(path) { this.path = path; } async load() { return { apiKey: "instance-secret" }; } }
  class JsonlLocalAgentStore { constructor(path) { this.path = path; } }
  const agent = { agentId: "native-cursor", close() { calls.push(["close"]); }, async send(prompt, options) {
    calls.push(["send", prompt]);
    return { async *stream() {
      await options.onDelta({ update: { type: "text-delta", text: "Working" } });
      await options.onDelta({ update: { type: "tool-call-started" } });
      yield { type: "tool_call", call_id: "tool-1", name: "read", status: "running", args: { path: "a" } };
      yield { type: "tool_call", call_id: "tool-1", name: "read", status: "completed", result: "file" };
      await options.onDelta({ update: { type: "text-delta", text: "Answer" } });
    }, async wait() { return { status, result: "Answer", usage: { inputTokens: 2 } }; }, async cancel() {} };
  } };
  return { calls, FileCredentialStore, JsonlLocalAgentStore,
    Cursor: { auth: { status: async ({ store }) => { calls.push(["auth", store.path]); return { status: "logged-in" }; },
      login: async (options) => { calls.push(["login", options.store.path]); options.onLoginUrl("https://cursor.com/login"); }, logout: async ({ store }) => calls.push(["logout", store.path]) },
      me: async (options) => { calls.push(["me", options]); return { userEmail: "test@example.test" }; },
      models: { list: async () => [{ id: "model", displayName: "Native model" }] } },
    Agent: { create: async (options) => { calls.push(["create", options]); return agent; },
      resume: async (id, options) => { calls.push(["resume", id, options]); return agent; } } };
}

test("Cursor SDK uses isolated credentials, streams process/final text once, and resumes native agent", async () => {
  const sdk = cursorSdk(), ctx = context(), data = input("cursor");
  data.session_id = "old-native";
  data.spec.permission_mode = "plan";
  const result = await runCursor(data, ctx, sdk);
  assert.equal(result.status, "completed");
  const resume = sdk.calls.find(([kind]) => kind === "resume");
  assert.equal(resume[1], "old-native");
  assert.equal(resume[2].apiKey, "instance-secret");
  assert.deepEqual(resume[2].tools, ["read", "grep", "glob", "ls"]);
  assert.equal(resume[2].local.store.path, "/profile/cursor-sessions");
  assert.deepEqual(ctx.sessions, ["native-cursor"]);
  assert.deepEqual(ctx.events.filter((row) => row.kind === "text_end").map(({ text, source }) => [text, source]), [["Working", "model_process"], ["Answer", "model_final"]]);
  assert.equal(ctx.events.filter((row) => row.kind === "tool_end").length, 1);
  assert.equal(ctx.approvals.length, 0);
  assert.equal(sdk.calls.at(-1)[0], "close");
});

test("Cursor probe and login never create an agent or send a prompt", async () => {
  const sdk = cursorSdk(), data = input("cursor"), ctx = context();
  assert.equal((await probeCursor(data, sdk)).auth.status, "signed_in");
  data.action = "login";
  await cursorAuth(data, ctx, sdk);
  assert.ok(sdk.calls.some(([kind, path]) => kind === "login" && path === "/profile/cursor-auth.json"));
  assert.ok(!sdk.calls.some(([kind]) => ["create", "send", "resume"].includes(kind)));
});

test("Cursor default model comes from its account catalog and unknown terminal fails", async () => {
  const sdk = cursorSdk("future-terminal"), data = input("cursor"), ctx = context(); data.model = "";
  const result = await runCursor(data, ctx, sdk);
  assert.equal(result.status, "failed");
  assert.equal(sdk.calls.find(([kind]) => kind === "create")[1].model.id, "model");
  assert.equal(ctx.events.at(-1).status, "failed");
});

function museSdk(variants) {
  let notify, serverRequest, finish;
  const calls = [], pending = new Promise(() => {});
  const connection = {
    closed: pending, onProtocolError() {}, mintCommandId: () => "turn-id",
    async request(method) { calls.push([method]); return { providerId: "meta", models: [{ modelId: "model", displayLabel: "Muse model", providerId: "meta", variants }] }; },
    async command(method, params, options) {
      calls.push([method, params, options]);
      if (method === "session/start" || method === "session/resume") return { session: { sessionId: "native-muse" } };
      if (method === "turn/start") {
        const item = { itemId: "text-1", turnId: "turn-id", kind: "agentMessage", status: "inProgress", text: "" };
        notify({ method: "item/started", params: { sessionId: "native-muse", item } });
        notify({ method: "item/delta", params: { sessionId: "native-muse", itemId: "text-1", delta: "Hello" } });
        notify({ method: "item/completed", params: { sessionId: "native-muse", item: { ...item, text: "Hello", status: "completed" } } });
        const approval = { sessionId: "native-muse", turnId: "turn-id", approvalId: "approval-1", currentRequirementId: { approvalId: "approval-1", sourceIndex: 2 }, toolName: "write", rawArgs: '{"path":"a"}', availableChoices: [
          { choiceId: "deny-one", decision: "denied", scope: "once" }, { choiceId: "allow-one", decision: "approved", scope: "once" },
        ] };
        finish = () => notify({ method: "turn/completed", params: { sessionId: "native-muse", turnId: "turn-id", terminal: "completed" } });
        notify({ method: "approval/requested", params: approval });
        await serverRequest({ method: "approval/request", params: approval });
        return { turnId: "turn-id" };
      }
      if (method === "approval/decide") { finish(); return {}; }
      return {};
    },
  };
  const host = { connection, initializeResult: { serverInfo: { version: "1.4.6" } }, async close() { calls.push(["close"]); } };
  return { calls, spawnMspConnection(options) { calls.push(["spawn", options]); return {
    onNotification(fn) { notify = fn; }, onServerRequest(fn) { serverRequest = fn; }, async initialize(params) { calls.push(["initialize", params]); return host; }, close: host.close,
  }; } };
}

test("Muse probe is read-only and cached models leave authentication unknown", async () => {
  const sdk = museSdk(), data = input("muse"); data.action = "probe";
  const result = await probeMuse(data, context(), sdk);
  assert.equal(result.auth.status, "unknown");
  assert.equal(result.models[0].id, "model");
  assert.ok(sdk.calls[0][1].args.includes("--no-session-log"));
  assert.ok(!sdk.calls.some(([method]) => method === "turn/start" || method === "session/start"));
});

test("Muse exposes only known native effort variants and sends per-turn overrides", async () => {
  for (const variants of [undefined, "unknown", [], ["low", "high", "ultra"]]) {
    const result = await probeMuse({ ...input("muse"), action: "probe" }, context(), museSdk(variants));
    assert.deepEqual(result.models[0].reasoning_efforts, Array.isArray(variants) ? variants : []);
  }
  for (const effort of [undefined, "high", "ultra"]) {
    const sdk = museSdk(), data = input("muse");
    if (effort !== undefined) data.spec.reasoning_effort = effort;
    await runMuse(data, context(), sdk);
    const turn = sdk.calls.find(([method]) => method === "turn/start")[1];
    assert.equal(turn.reasoningEffort, effort);
    assert.equal(Object.hasOwn(turn, "reasoningEffort"), effort !== undefined);
  }
});

test("Muse binds native approval stage and choice, coalesces request notification, resumes and avoids duplicate text", async () => {
  const sdk = museSdk(), data = input("muse"), ctx = context(); data.session_id = "native-muse";
  const result = await runMuse(data, ctx, sdk);
  assert.equal(result.status, "completed");
  assert.equal(ctx.approvals.length, 1);
  const decision = sdk.calls.find(([method]) => method === "approval/decide")[1];
  assert.equal(decision.choiceId, "allow-one");
  assert.equal(decision.requirementId.sourceIndex, 2);
  assert.ok(sdk.calls.some(([method]) => method === "session/resume"));
  assert.ok(sdk.calls.some(([method]) => method === "session/setModel"));
  assert.equal(ctx.events.filter((row) => row.kind === "text_delta").map((row) => row.text).join(""), "Hello");
  assert.equal(ctx.events.filter((row) => row.kind === "text_end").length, 1);
  assert.equal(sdk.calls.at(-1)[0], "close");
});

test("OpenCode native prompt runs beside SSE, excludes user echoes, deduplicates final snapshots and replies once", async () => {
  const data = input("opencode"), ctx = context(); data.model = "provider/model";
  let finishPrompt, releaseStream;
  const response = new Promise((resolve) => { finishPrompt = resolve; });
  const blocked = new Promise((resolve) => { releaseStream = resolve; });
  const replies = [];
  const assistant = { id: "a", sessionID: "native-open", role: "assistant", finish: "stop", tokens: { input: 1, output: 2 } };
  const part = { id: "part", sessionID: "native-open", messageID: "a", type: "text", text: "" };
  const client = {
    session: { create: async ({ permission }) => ({ data: { id: "native-open", permission } }), prompt: () => response },
    permission: { reply: async (row) => { replies.push(row); finishPrompt({ data: { info: assistant, parts: [{ ...part, text: "Hello" }] } }); return { data: true }; } },
    event: { subscribe: async () => ({ stream: (async function* () {
      yield { type: "server.connected", properties: {} };
      yield { type: "message.updated", properties: { info: { id: "u", sessionID: "native-open", role: "user" } } };
      yield { type: "message.part.updated", properties: { part: { ...part, id: "user", messageID: "u", text: "inspect" } } };
      yield { type: "message.updated", properties: { info: assistant } };
      yield { type: "message.part.updated", properties: { part } };
      yield { type: "message.part.delta", properties: { sessionID: "native-open", partID: "part", field: "text", delta: "Hello" } };
      yield { type: "permission.asked", properties: { id: "permission", sessionID: "native-open", permission: "edit", metadata: {}, patterns: ["a"] } };
      await blocked;
    })() }) },
  };
  const open = async (_data, _ctx) => ({ client, closed: new Promise(() => {}), close: async () => releaseStream() });
  const result = await runOpenCode1(data, ctx, undefined, open);
  assert.equal(result.status, "completed");
  assert.deepEqual(replies, [{ requestID: "permission", reply: "once" }]);
  assert.equal(ctx.events.filter((row) => row.kind === "text_delta").map((row) => row.text).join(""), "Hello");
  assert.equal(ctx.events.filter((row) => row.kind === "text_end").length, 1);
  assert.equal(openCodePermissions({ permission_mode: "plan" })[0].action, "deny");
});

test("Cursor probe turns plan_required 403 into actionable error while preserving logged-in email", async () => {
  const sdk = cursorSdk();
  sdk.Cursor.auth.status = async () => ({ status: "logged-in", email: "free@example.com" });
  const planError = Object.assign(new Error("[plan_required] Cloud Agent is not available for free users. Please upgrade to Pro."), {
    status: 403,
    code: "plan_required",
  });
  sdk.Cursor.me = async () => { throw planError; };
  sdk.Cursor.models.list = async () => { throw planError; };

  const result = await probeCursor({ ...input("cursor"), action: "probe" }, sdk);
  assert.equal(result.auth.status, "error");
  assert.equal(result.auth.label, "free@example.com");
  assert.match(result.auth.message, /Cursor Pro/);
  assert.deepEqual(result.models, []);
});
