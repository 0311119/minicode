import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCode } from "@opencode/client";
import { runOpenCode2, probeOpenCode2, openOpenCode2 } from "./opencode2.mjs";

const input = (overrides = {}) => ({ spec: { cwd: "/workspace", permission_mode: "confirm" },
  model: "native/model", prompt: "Inspect the workspace", session_id: "", ...overrides });
function context() {
  const events = [], sessions = [], approvals = [];
  return { events, sessions, approvals, emit: (event) => events.push(event), session: (id) => sessions.push(id),
    onCancel(callback) { this.cancel = callback; },
    async approve(name, data) { approvals.push({ name, data }); return { action: "approve" }; } };
}

async function fixture(t, handle = () => {}) {
  const requests = [], streams = new Set(), prompted = Promise.withResolvers();
  let counter = 0, closed = false;
  const session = { id: "native-session", location: { directory: "/workspace" } }, sessions = new Map([["native-session", session]]);
  const event = (type, data = {}) => {
    const row = { id: `event-${++counter}`, type, created: Date.now(), data };
    for (const stream of streams) stream.write(`data: ${JSON.stringify(row)}\n\n`);
    return row;
  };
  const json = (response, value) => { response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify(value)); };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://local").pathname;
    let raw = ""; for await (const chunk of request) raw += chunk;
    const row = { method: request.method, path, body: raw ? JSON.parse(raw) : undefined };
    requests.push(row);
    if (path === "/api/event") {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      streams.add(response); response.on("close", () => streams.delete(response));
      event("server.connected"); return;
    }
    if (await handle({ ...row, response, json, event, session })) return;
    if (path === "/api/session" && request.method === "POST") { session.permissions = row.body.permissions; return json(response, { data: session }); }
    if (path === "/api/session" && request.method === "GET") return json(response, { data: [], cursor: {} });
    if (path === "/api/session/active") return json(response, { data: {} });
    if (/^\/api\/session\/[^/]+$/.test(path) && request.method === "GET") return json(response, { data: sessions.get(path.split("/").at(-1)) });
    if (/^\/api\/session\/[^/]+$/.test(path) && request.method === "PATCH") {
      const target = sessions.get(path.split("/").at(-1)); if (target) target.permissions = row.body.permissions;
    }
    if (path.endsWith("/prompt")) { json(response, { data: { id: "inbox-one" } }); prompted.resolve(); return; }
    if (path.endsWith("/interrupt")) return json(response, { interrupted: true });
    response.writeHead(204); response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = OpenCode.make({ baseUrl: `http://127.0.0.1:${server.address().port}` });
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const stream of streams) stream.end();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  t.after(close);
  return { requests, event, prompted: prompted.promise, session, sessions,
    open: async () => ({ client, version: "2.0.28", close, closed: new Promise(() => {}) }),
    endStream: () => { for (const stream of streams) stream.end(); },
    get closed() { return closed; } };
}
const turn = (extra = {}) => ({ sessionID: "native-session", assistantMessageID: "answer-one", ordinal: 0, ...extra });

test("real OpenCode 2 SDK waits for execution terminal, projects tools and uses native approval replies", async (t) => {
  const f = await fixture(t), ctx = context();
  const running = runOpenCode2(input(), ctx, undefined, f.open);
  await f.prompted;
  let finished = false; running.then(() => { finished = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, false, "an inbox receipt must not complete a turn");
  assert.ok(f.requests.findIndex((request) => request.path === "/api/event") < f.requests.findIndex((request) => request.path.endsWith("/prompt")));
  f.event("session.text.started", turn());
  f.event("session.text.delta", turn({ delta: "Working" }));
  f.event("session.text.ended", turn({ text: "Working" }));
  f.event("session.tool.input.started", turn({ id: "tool-one", name: "shell" }));
  f.event("session.tool.called", turn({ id: "tool-one", input: { command: "pwd" } }));
  f.event("permission.asked", { sessionID: "native-session", id: "permission-one", action: "shell", resources: ["pwd"], metadata: { command: "pwd" } });
  f.event("session.tool.success", turn({ id: "tool-one", content: [{ type: "text", text: "/workspace" }] }));
  f.event("session.text.delta", turn({ ordinal: 1, delta: "Answer" }));
  f.event("session.text.ended", turn({ ordinal: 1, text: "Answer" }));
  f.event("session.step.ended", turn({ tokens: { input: 2, output: 3, reasoning: 1, cache: { read: 4, write: 5 } } }));
  f.event("session.execution.succeeded", { sessionID: "other-session" });
  f.event("session.execution.succeeded", { sessionID: "native-session" });
  const result = await running;
  assert.equal(result.status, "completed");
  assert.deepEqual(result.usage, { input_tokens: 11, output_tokens: 4, cache_read_input_tokens: 4, cache_creation_input_tokens: 5, reasoning_output_tokens: 1 });
  assert.deepEqual(ctx.sessions, ["native-session"]);
  assert.deepEqual(ctx.events.filter((event) => event.kind === "text_end").map(({ text, source }) => [text, source]), [["Working", "model_process"], ["Answer", "model_final"]]);
  assert.deepEqual(ctx.events.find((event) => event.kind === "tool_start").args, { command: "pwd" });
  assert.equal(ctx.events.filter((event) => event.kind === "tool_end").length, 1);
  assert.equal(ctx.approvals[0].name, "shell");
  assert.deepEqual(f.requests.find((request) => request.path.endsWith("/permission/permission-one/reply")).body, { decision: "once" });
  assert.equal(f.closed, true);
});

test("native resume applies current model, workspace and permissions before submitting", async (t) => {
  const f = await fixture(t), ctx = context(); f.session.location.directory = "/previous";
  const running = runOpenCode2(input({ session_id: "native-session", spec: { cwd: "/workspace", permission_mode: "plan" } }), ctx, undefined, f.open);
  await f.prompted;
  f.event("session.execution.succeeded", { sessionID: "native-session" });
  await running;
  assert.ok(!f.requests.some((request) => request.path === "/api/session" && request.method === "POST"));
  assert.deepEqual(f.requests.find((request) => request.path.endsWith("/model")).body, { model: { providerID: "native", id: "model" } });
  assert.deepEqual(f.requests.find((request) => request.path.endsWith("/move")).body, { directory: "/workspace" });
  const rules = f.requests.find((request) => request.method === "PATCH").body.permissions;
  assert.ok(rules.some((rule) => rule.action === "edit" && rule.effect === "deny"));
  assert.ok(rules.some((rule) => rule.action === "*" && rule.effect === "deny"));
});

test("OpenCode forms use the existing user-input owner and preserve native option values", async (t) => {
  const f = await fixture(t), ctx = context();
  ctx.approve = async (name, data) => {
    ctx.approvals.push({ name, data });
    return { answers: { color: { answers: ["Blue"] } } };
  };
  const running = runOpenCode2(input({ model: "" }), ctx, undefined, f.open);
  await f.prompted;
  f.event("form.created", { form: { id: "form-one", sessionID: "native-session", title: "Color",
    fields: [{ key: "color", type: "string", title: "Choose", options: [{ value: "blue-id", label: "Blue" }] }] } });
  f.event("session.execution.succeeded", { sessionID: "native-session" });
  await running;
  assert.equal(ctx.approvals[0].name, "request_user_input");
  assert.deepEqual(f.requests.find((request) => request.path.endsWith("/form/form-one/reply")).body, { answer: { color: "blue-id" } });
  assert.equal(f.requests.find((request) => request.path === "/api/session").body.model, undefined);
});

test("cancel awaits native interrupt and closes its borrowed server", async (t) => {
  const f = await fixture(t), ctx = context();
  const running = runOpenCode2(input(), ctx, undefined, f.open);
  await f.prompted;
  await ctx.cancel();
  assert.equal((await running).status, "cancelled");
  assert.equal(f.requests.filter((request) => request.path.endsWith("/interrupt")).length, 1);
  assert.equal(f.closed, true);
});

test("disconnect before terminal fails the run and interrupts native execution", async (t) => {
  const f = await fixture(t), ctx = context();
  const running = runOpenCode2(input(), ctx, undefined, f.open);
  await f.prompted;
  f.endStream();
  await assert.rejects(running, /stream ended/);
  assert.equal(f.requests.filter((request) => request.path.endsWith("/interrupt")).length, 1);
});

test("probe uses native integration status and enabled models without starting a session", async (t) => {
  const f = await fixture(t, ({ path, response, json }) => {
    if (path === "/api/model") { json(response, { data: [{ id: "actual", providerID: "native", name: "Actual", enabled: true }, { id: "hidden", providerID: "native", enabled: false }] }); return true; }
    if (path === "/api/integration") { json(response, { data: [{ name: "Official", connections: [{ type: "credential" }] }] }); return true; }
  });
  const result = await probeOpenCode2(input(), context(), undefined, f.open);
  assert.equal(result.auth.status, "signed_in");
  assert.deepEqual(result.models, [{ id: "native/actual", name: "Actual" }]);
  assert.ok(!f.requests.some((request) => request.path.startsWith("/api/session")));
});

test("owned OpenCode 2 process verifies info with ephemeral native Basic auth", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "minicode-opencode2-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const executable = join(directory, "fixture.mjs");
  await writeFile(executable, `import { createServer } from 'node:http';
const port = Number(process.argv.find(arg => arg.startsWith('--port=')).split('=')[1]);
const expected = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_PASSWORD).toString('base64');
if (process.env.OPENCODE_SERVER_PASSWORD !== undefined || !process.env.OPENCODE_PASSWORD) process.exit(3);
const server = createServer((req, res) => {
  if (req.headers.authorization !== expected) { res.writeHead(401); res.end(); return; }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ version: '2.0.28', pid: process.pid, urls: [], paths: { tmp: '/tmp' } }));
});

server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`);
  const ctx = context();
  const host = await openOpenCode2(input({ spec: { command: process.execPath, args: [executable], cwd: directory,
    env: { ...process.env, OPENCODE_SERVER_PASSWORD: "inherited-1x-password" } } }), ctx);
  t.after(host.close);
  assert.equal(host.version, "2.0.28");
  const info = await host.client.server.info();
  await ctx.cancel();
  await host.closed;
  assert.throws(() => process.kill(info.pid, 0), { code: "ESRCH" });
});

test("native child inherits verified permissions and its approval cannot finish the root early", async (t) => {
  const f = await fixture(t), ctx = context();
  const running = runOpenCode2(input(), ctx, undefined, f.open);
  await f.prompted;
  const child = { id: "native-child", parentID: "native-session", location: { directory: "/workspace" },
    permissions: [{ action: "edit", resource: "/restricted/*", effect: "deny" }] };
  f.sessions.set(child.id, child);
  f.event("session.created", { sessionID: child.id, parentID: child.parentID, permissions: child.permissions });
  f.event("session.execution.started", { sessionID: child.id });
  f.event("session.execution.succeeded", { sessionID: "native-session" });
  f.event("permission.asked", { sessionID: child.id, id: "child-permission", action: "shell", resources: ["pwd"] });
  let finished = false; running.then(() => { finished = true; });
  while (!f.requests.some((request) => request.path.endsWith("/permission/child-permission/reply"))) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.equal(finished, false);
  assert.equal(ctx.approvals[0].data.native_session_id, "native-child");
  assert.ok(child.permissions.some((rule) => rule.action === "*" && rule.effect === "ask"));
  assert.ok(child.permissions.some((rule) => rule.resource === "/restricted/*" && rule.effect === "deny"));
  f.event("session.text.ended", { sessionID: child.id, assistantMessageID: "child-answer", ordinal: 0, text: "Child result" });
  f.event("session.execution.succeeded", { sessionID: child.id });
  assert.equal((await running).status, "completed");
  assert.equal(ctx.events.find((event) => event.kind === "text_end" && event.text === "Child result").source, "model_process");
});

test("cancel interrupts every adopted native child and its root", async (t) => {
  const f = await fixture(t), ctx = context();
  const running = runOpenCode2(input(), ctx, undefined, f.open);
  await f.prompted;
  f.sessions.set("native-child", { id: "native-child", parentID: "native-session", permissions: [] });
  f.event("session.created", { sessionID: "native-child", parentID: "native-session", permissions: [] });
  while (!f.requests.some((request) => request.path === "/api/session/native-child" && request.method === "GET")) await new Promise((resolve) => setTimeout(resolve, 2));
  await ctx.cancel(); await running;
  assert.deepEqual(f.requests.filter((request) => request.path.endsWith("/interrupt")).map((request) => request.path).sort(),
    ["/api/session/native-child/interrupt", "/api/session/native-session/interrupt"]);
});

test("a child permission verification failure closes the execution instead of running with stale rules", async (t) => {
  const f = await fixture(t, ({ path, method, response, json }) => {
    if (path === "/api/session/native-child" && method === "GET") {
      json(response, { data: { id: "native-child", permissions: [] } }); return true;
    }
  }), ctx = context();
  const running = runOpenCode2(input(), ctx, undefined, f.open);
  await f.prompted;
  f.sessions.set("native-child", { id: "native-child", parentID: "native-session", permissions: [] });
  f.event("session.created", { sessionID: "native-child", parentID: "native-session", permissions: [] });
  await assert.rejects(running, /did not apply the session permissions/);
  assert.equal(f.requests.filter((request) => request.path.endsWith("/interrupt")).length, 2);
});

test("refusing an already active native session does not interrupt somebody else's execution", async (t) => {
  const f = await fixture(t, ({ path, response, json }) => {
    if (path === "/api/session/active") { json(response, { data: { "native-session": { type: "running" } } }); return true; }
  });
  await assert.rejects(runOpenCode2(input({ session_id: "native-session" }), context(), undefined, f.open), /already running/);
  assert.ok(!f.requests.some((request) => request.path.endsWith("/interrupt") || request.path.endsWith("/prompt")));
});
