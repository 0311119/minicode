// OpenCode 2.0.28 Promise SDK and native event schema. Its prompt reply is an
// inbox receipt; only session.execution.* closes the borrowed execution.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createProjection, fullAccess, asText, BridgeError } from "./bridge.mjs";

const timeout = (milliseconds = 10000) => ({ signal: AbortSignal.timeout(milliseconds) });
const modelRef = (value) => {
  if (!value) return undefined;
  const separator = value.indexOf("/");
  if (separator < 1 || separator === value.length - 1) throw new BridgeError("OpenCode model must include a provider ID");
  return { providerID: value.slice(0, separator), id: value.slice(separator + 1) };
};

export function openCode2Permissions(spec) {
  const plan = spec.permission_mode === "plan";
  return [
    { action: "*", resource: "*", effect: plan ? "deny" : fullAccess(spec) ? "allow" : "ask" },
    ...["read", "glob", "grep", "list"].map((action) => ({ action, resource: "*", effect: "allow" })),
    ...(plan ? [{ action: "edit", resource: "*", effect: "deny" }] : []),
    ...(!fullAccess(spec) ? [
      { action: "read", resource: "*.env", effect: "ask" },
      { action: "read", resource: "*.env.*", effect: "ask" },
      { action: "read", resource: "*.env.example", effect: "allow" },
    ] : []),
  ];
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function openOpenCode2(input, context, sdk) {
  sdk ??= await import("@opencode/client");
  const port = await freePort(), password = randomBytes(32).toString("hex");
  const env = { ...(input.spec.env ?? process.env), OPENCODE_PASSWORD: password };
  delete env.OPENCODE_SERVER_PASSWORD;
  const child = spawn(input.spec.command, [...(input.spec.args ?? []), "serve", "--hostname=127.0.0.1", `--port=${port}`], {
    cwd: input.spec.cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  let spawnError, closing;
  child.once("error", (error) => { spawnError = error; });
  const closed = new Promise((resolve) => child.once("exit", resolve));
  const close = () => closing ??= (async () => {
    if (child.exitCode != null || child.signalCode != null || spawnError) return;
    child.kill("SIGTERM");
    await Promise.race([closed, delay(500)]);
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
    await Promise.race([closed, delay(500)]);
  })();
  context.onCancel(close);
  const baseUrl = `http://127.0.0.1:${port}`;
  const headers = { Authorization: `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}` };
  const client = sdk.OpenCode.make({ baseUrl, headers });
  try {
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (child.exitCode != null || child.signalCode != null) throw new BridgeError("OpenCode 2 exited before startup");
      let info;
      try { info = await client.server.info(timeout(1000)); } catch { /* Owned server is starting. */ }
      if (info) {
        if (!/^2\./.test(info.version)) throw new BridgeError("This host requires the OpenCode 2 protocol");
        return { client, close, closed, version: info.version };
      }
      await delay(100);
    }
    throw new BridgeError("OpenCode 2 startup timed out");
  } catch (error) { await close(); throw error; }
}

export async function probeOpenCode2(input, context, sdk, open = openOpenCode2) {
  const host = await open(input, context, sdk);
  try {
    const location = { directory: input.spec.cwd };
    const [catalog, integrations] = await Promise.all([
      host.client.model.list({ location }, timeout()),
      host.client.integration.list({ location }, timeout()),
    ]);
    const connected = integrations.data.filter((integration) => integration.connections.some((connection) => !connection.status));
    const models = catalog.data.filter((model) => model.enabled).map((model) => ({
      id: `${model.providerID}/${model.id}`, name: model.name || model.id,
    }));
    return { auth: { status: connected.length ? "signed_in" : models.length ? "unknown" : "signed_out",
      label: connected.map((integration) => integration.name).join(", ") }, models, version: host.version };
  } finally { await host.close(); }
}

async function answerForm(client, form, context) {
  const fields = form.fields;
  if (fields.some((field) => !["string", "multiselect"].includes(field.type) || field.hidden || field.when?.length)) {
    await client.session.form.cancel({ sessionID: form.sessionID, formID: form.id,
      message: "This client cannot display the requested form." }, timeout());
    throw new BridgeError("OpenCode requested an unsupported input form");
  }
  const questions = fields.map((field, index) => ({ id: field.key, header: field.title || `Question ${index + 1}`,
    question: field.description || field.title || form.title, multiSelect: field.type === "multiselect",
    allowCustomAnswer: field.custom === true || !field.options?.length,
    options: (field.options ?? []).map((option) => ({ label: option.label || option.value,
      description: option.description || option.label || option.value })) }));
  const response = await context.approve("request_user_input", { questions });
  const answer = {};
  for (const field of fields) {
    const raw = response.answers?.[field.key];
    const values = (Array.isArray(raw) ? raw : raw?.answers ?? [raw]).filter((value) => typeof value === "string" && value.trim());
    const resolved = values.map((value) => field.options?.find((option) => (option.label || option.value) === value)?.value ?? value);
    if (resolved.length) answer[field.key] = field.type === "multiselect" ? resolved : resolved.join(", ");
  }
  if (!Object.keys(answer).length) await client.session.form.cancel({ sessionID: form.sessionID, formID: form.id }, timeout());
  else await client.session.form.reply({ sessionID: form.sessionID, formID: form.id, answer }, timeout());
}

export async function runOpenCode2(input, context, sdk, open = openOpenCode2) {
  const host = await open(input, context, sdk), client = host.client;
  const projection = createProjection(context.emit), abort = new AbortController();
  const thoughts = new Map(), tools = new Map(), textIDs = new Set(), requests = new Set(), eventIDs = new Set();
  const owned = new Map(), runningChildren = new Set();
  let rootResult;
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_output_tokens: 0 };
  const ready = Promise.withResolvers(), terminal = Promise.withResolvers();
  // A stream or process failure may precede the prompt's admission reply.
  terminal.promise.catch(() => {});
  let sessionID, streamTask, watchdog, stopping = false, accepted = false;
  const fail = (error) => terminal.reject(error);
  const pauseWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = null;
  };
  const activity = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => fail(new BridgeError("OpenCode 2 stopped sending events")), 45000);
    watchdog.unref?.();
  };
  const interrupt = async () => {
    if (!accepted) return;
    await Promise.allSettled([...owned.keys()].map((sessionID) => client.session.interrupt({ sessionID }, timeout(1000))));
  };
  const sameRule = (left, right) => left.action === right.action && left.resource === right.resource && left.effect === right.effect;
  const installPermissions = async (id, permissions) => {
    await client.session.update({ sessionID: id, permissions }, timeout());
    const verified = await client.session.get({ sessionID: id }, timeout());
    if (verified.permissions?.length !== permissions.length || !permissions.every((rule, index) => sameRule(rule, verified.permissions[index]))) {
      throw new BridgeError("OpenCode 2 did not apply the session permissions");
    }
    return verified;
  };
  const adoptChild = async (child, previousParent = []) => {
    const id = child.id ?? child.sessionID;
    if (owned.has(id)) return;
    const parent = owned.get(child.parentID);
    if (!parent) return;
    const inherited = [...parent, ...previousParent];
    const restrictions = (child.permissions ?? []).filter((rule) => rule.effect !== "allow" && !inherited.some((entry) => sameRule(entry, rule)));
    const permissions = [...parent, ...restrictions];
    // Record the child before awaiting the update so failure cleanup still
    // interrupts the exact execution whose policy could not be installed.
    owned.set(id, permissions);
    await installPermissions(id, permissions);
  };
  const adoptExistingChildren = async (parentID, previousParent) => {
    let cursor;
    do {
      const page = await client.session.list({ parentID, ...(cursor ? { cursor } : {}) }, timeout());
      for (const child of page.data) {
        if (child.parentID !== parentID) continue;
        await adoptChild(child, previousParent);
        await adoptExistingChildren(child.id, child.permissions ?? []);
      }
      cursor = page.cursor?.next;
    } while (cursor);
  };
  const settle = () => { if (rootResult && !runningChildren.size) terminal.resolve(rootResult); };
  context.onCancel(async () => {
    stopping = true;
    try { await interrupt(); }
    finally {
      terminal.resolve({ status: "cancelled", reason: "user_cancelled", usage });
      abort.abort();
      await host.close();
    }
  });
  const onEvent = async (event) => {
    if (event.type === "server.connected") { ready.resolve(); return; }
    const data = event.data ?? {};
    if (!accepted) return;
    if (event.type === "session.created" && owned.has(data.parentID)) {
      runningChildren.add(data.sessionID);
      await adoptChild(data);
      return;
    }
    const nativeID = data.sessionID ?? data.form?.sessionID;
    if (!owned.has(nativeID)) return;
    if (event.id) { if (eventIDs.has(event.id)) return; eventIDs.add(event.id); }
    const id = `${nativeID}:${data.assistantMessageID}:${data.ordinal}`;
    if (event.type.startsWith("session.text.")) {
      textIDs.add(id);
      if (event.type.endsWith(".delta")) projection.text(id, data.delta, { delta: true });
      else if (event.type.endsWith(".ended")) projection.text(id, data.text,
        nativeID === sessionID ? {} : { done: true, source: "model_process" });
      else projection.text(id, "");
    } else if (event.type.startsWith("session.reasoning.")) {
      const key = `reasoning:${id}`, previous = thoughts.get(key) ?? "";
      const next = event.type.endsWith(".delta") ? previous + data.delta : data.text ?? previous;
      projection.thinking(key, next.startsWith(previous) ? next.slice(previous.length) : "", event.type.endsWith(".ended"));
      thoughts.set(key, next);
    } else if (event.type === "session.tool.input.started") {
      for (const key of textIDs) if (key.startsWith(`${nativeID}:`)) projection.closeText(key, "model_process");
      tools.set(`${nativeID}:${data.id}`, { name: data.name, args: {} });
    } else if (event.type === "session.tool.called") {
      const key = `${nativeID}:${data.id}`, tool = tools.get(key) ?? { name: "tool" };
      tool.args = data.input; tools.set(key, tool);
      projection.tool(key, tool.name, data.input, "");
    } else if (event.type === "session.tool.success" || event.type === "session.tool.failed") {
      const key = `${nativeID}:${data.id}`, tool = tools.get(key) ?? { name: "tool", args: {} };
      if (data.metadata?.status === "running" && data.metadata?.sessionID && owned.has(data.metadata.sessionID)) runningChildren.add(data.metadata.sessionID);
      const output = (data.content ?? []).map((part) => part.type === "text" ? part.text : asText(part)).join("\n");
      projection.tool(key, tool.name, tool.args, output || data.error?.message || "",
        event.type.endsWith(".success") ? "completed" : data.error?.type === "aborted" ? "cancelled" : "failed");
    } else if (event.type === "permission.asked" && !requests.has(data.id)) {
      requests.add(data.id);
      pauseWatchdog();
      try {
        const answer = await context.approve(data.action, { id: data.id, args: data.metadata ?? {}, resources: data.resources, native_session_id: nativeID });
        const approved = ["approve", "allow", "approve_once"].includes(answer?.action);
        await client.permission.reply({ sessionID: nativeID, requestID: data.id,
          decision: approved ? "once" : "reject",
          ...(approved ? {} : { message: "The user declined this request." }) }, timeout());
      } finally {
        if (!stopping) activity();
      }
    } else if (event.type === "form.created" && !requests.has(data.form.id)) {
      requests.add(data.form.id);
      pauseWatchdog();
      try {
        await answerForm(client, data.form, context);
      } finally {
        if (!stopping) activity();
      }
    } else if (["session.step.ended", "session.step.failed"].includes(event.type) && data.tokens) {
      const tokens = data.tokens;
      usage.input_tokens += tokens.input + tokens.cache.read + tokens.cache.write;
      usage.output_tokens += tokens.output + tokens.reasoning;
      usage.cache_read_input_tokens += tokens.cache.read;
      usage.cache_creation_input_tokens += tokens.cache.write;
      usage.reasoning_output_tokens += tokens.reasoning;
    } else if (event.type === "session.execution.started") {
      if (nativeID !== sessionID) runningChildren.add(nativeID);
      else rootResult = undefined;
    } else if (["session.execution.succeeded", "session.execution.interrupted", "session.execution.failed"].includes(event.type)) {
      if (nativeID === sessionID) rootResult = { status: event.type.endsWith("succeeded") ? "completed" : event.type.endsWith("interrupted") ? "cancelled" : "failed",
        ...(event.type.endsWith("failed") ? { reason: "OpenCode 2 execution failed" } : {}), usage };
      else {
        runningChildren.delete(nativeID);
        for (const key of textIDs) if (key.startsWith(`${nativeID}:`)) projection.closeText(key, "model_process",
          event.type.endsWith("succeeded") ? "completed" : "partial");
      }
      settle();
    }
  };
  let readinessTimer;
  try {
    const permissions = openCode2Permissions(input.spec), model = modelRef(input.model);
    const session = input.session_id ? await client.session.get({ sessionID: input.session_id }, timeout())
      : await client.session.create({ location: { directory: input.spec.cwd }, permissions, ...(model ? { model } : {}) }, timeout());
    sessionID = session.id;
    owned.set(sessionID, permissions);
    if (input.session_id) {
      const active = await client.session.active(timeout());
      if (active[sessionID]) throw new BridgeError("The native OpenCode session is already running");
      await installPermissions(sessionID, permissions);
      await adoptExistingChildren(sessionID, session.permissions ?? []);
      if (session.location.directory !== input.spec.cwd) await client.session.move({ sessionID, directory: input.spec.cwd }, timeout());
      if (model) await client.session.switchModel({ sessionID, model }, timeout());
    }
    context.session(sessionID);
    streamTask = (async () => {
      for await (const event of client.event.subscribe({ signal: abort.signal, onActivity: activity })) await onEvent(event);
      if (!stopping) throw new BridgeError("OpenCode 2 event stream ended during execution");
    })();
    streamTask.catch(fail);
    host.closed.then(() => { if (!stopping) fail(new BridgeError("OpenCode 2 server exited during execution")); });
    readinessTimer = setTimeout(() => fail(new BridgeError("OpenCode 2 event subscription timed out")), 10000);
    await Promise.race([ready.promise, terminal.promise]);
    clearTimeout(readinessTimer);
    accepted = true;
    // The SDK only acknowledges the enqueued input. Keep observing its native
    // execution until success/failure/interruption, even after prompt returns.
    await Promise.race([client.session.prompt({ sessionID, text: input.prompt }, { signal: abort.signal }), terminal.promise]);
    const result = await terminal.promise;
    projection.finish(result.status);
    return result;
  } catch (error) {
    stopping = true;
    try { await interrupt(); } catch { /* The owned server may already be gone. */ }
    projection.finish("failed");
    throw error;
  } finally {
    stopping = true;
    clearTimeout(readinessTimer); clearTimeout(watchdog);
    abort.abort();
    if (streamTask) await Promise.race([streamTask.catch(() => {}), delay(1000)]);
    await host.close();
  }
}
