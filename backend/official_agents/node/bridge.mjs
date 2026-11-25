// Private JSON-RPC host for the official SDKs. stdout belongs to the protocol.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { runCursor, probeCursor, cursorAuth } from "./cursor.mjs";
import { runMuse, probeMuse } from "./muse.mjs";
import { runOpenCode, probeOpenCode } from "./opencode.mjs";

export const fullAccess = (spec) => ["bypass", "full_access", "bypassPermissions"].includes(spec.permission_mode);
export const asObject = (value) => {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string") { try { return asObject(JSON.parse(value)); } catch { return { input: value }; } }
  return value == null ? {} : { input: value };
};
export const asText = (value) => typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
export const terminalStatus = (status) => status === "cancelled" ? "cancelled" : ["completed", "finished"].includes(status) ? "completed" : "failed";
export class BridgeError extends Error { constructor(message) { super(message); this.name = "BridgeError"; } }

export function createProjection(emit) {
  const texts = new Map(), tools = new Set(), ended = new Set(), thoughts = new Set();
  return {
    text(id, text, { delta = false, done = false, source = "model_final", status = "completed" } = {}) {
      if (ended.has(id)) return;
      const previous = texts.get(id) ?? "";
      if (!texts.has(id)) emit({ kind: "text_start", id });
      const value = delta ? previous + text : text;
      const addition = delta ? text : value.startsWith(previous) ? value.slice(previous.length) : "";
      if (addition) emit({ kind: "text_delta", id, text: addition });
      texts.set(id, value);
      if (done) {
        emit({ kind: "text_end", id, text: value, source, status });
        ended.add(id);
      }
    },
    thinking(id, text = "", done = false) {
      if (!thoughts.has(id)) { emit({ kind: "thinking", id, text: "", lifecycle: "start" }); thoughts.add(id); }
      if (text) emit({ kind: "thinking", id, text, lifecycle: "delta" });
      if (done) { emit({ kind: "thinking", id, text: "", lifecycle: "end" }); thoughts.delete(id); }
    },
    tool(id, name, args, result, status = "running") {
      if (!tools.has(id)) { emit({ kind: "tool_start", id, name, args: asObject(args) }); tools.add(id); }
      if (status !== "running" && !ended.has(`tool:${id}`)) {
        emit({ kind: "tool_end", id, text: asText(result), status });
        ended.add(`tool:${id}`);
      }
    },
    closeText(id, source = "model_final", status = "completed") {
      if (texts.has(id)) this.text(id, texts.get(id), { done: true, source, status });
    },
    finish(status) {
      for (const id of texts.keys()) this.closeText(id, "model_final", status);
      for (const id of thoughts) this.thinking(id, "", true);
      for (const id of tools) if (!ended.has(`tool:${id}`)) this.tool(id, "tool", {}, "", status === "completed" ? "failed" : status);
    },
  };
}

export async function main() {
  delete process.env.ELECTRON_RUN_AS_NODE;
  const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
  const notify = (method, params) => write({ jsonrpc: "2.0", method, params });
  // Some SDK builds log through console; preserve protocol framing even then.
  console.log = console.info = (...args) => console.error(...args);
  const pending = new Map();
  let started = false, cancel = async () => {}, counter = 0;
  const context = {
    emit: (row) => notify("bridge/event", row),
    session: (id) => notify("bridge/session", { id }),
    url: (url) => notify("bridge/url", { url }),
    onCancel: (callback) => { cancel = callback; },
    approve: (name, data) => new Promise((resolve, reject) => {
      const id = String(++counter);
      pending.set(id, { resolve, reject });
      write({ jsonrpc: "2.0", id, method: "bridge/approve", params: { ...data, name } });
    }),
  };
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    for (const request of pending.values()) request.resolve({ action: "reject" });
    pending.clear();
    try { await cancel(); } finally { process.exit(0); }
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on("close", stop);
  input.on("line", (line) => {
    let row;
    try { row = JSON.parse(line); } catch { notify("bridge/error", { message: "Invalid SDK host input" }); return; }
    if (row.id != null && !row.method) {
      const request = pending.get(String(row.id));
      pending.delete(String(row.id));
      request?.resolve(row.result ?? { action: "reject" });
      return;
    }
    if (row.method === "cancel") { void stop(); return; }
    if (row.method !== "start" || started) return;
    started = true;
    void (async () => {
      const input = row.params;
      let result;
      if (input.provider === "cursor") {
        result = input.action === "run" ? await runCursor(input, context)
          : input.action === "probe" ? await probeCursor(input)
          : await cursorAuth(input, context);
      } else if (input.provider === "muse") {
        result = input.action === "run" ? await runMuse(input, context) : await probeMuse(input, context);
      } else if (input.provider === "opencode") {
        result = input.action === "run" ? await runOpenCode(input, context) : await probeOpenCode(input, context);
      } else throw new Error("Unsupported official SDK provider");
      notify("bridge/done", result);
    })().catch((error) => {
      // Do not expose arbitrary SDK error text: HTTP errors can include credentials.
      const safe = error instanceof BridgeError;
      notify("bridge/error", { message: safe ? error.message : `Official ${row.params.provider} SDK failed (${error?.name || "Error"})`, safe });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
