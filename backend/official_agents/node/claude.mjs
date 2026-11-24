// Official Claude Agent SDK. Native authentication and sessions remain in Claude.
import readline from "node:readline";
import { query } from "@anthropic-ai/claude-agent-sdk";

const input = readline.createInterface({ input: process.stdin });
const pending = new Map();
const abort = new AbortController();
let activeQuery;
let active = false;
let nextId = 0;
const write = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const notify = (method, params) => write({ jsonrpc: "2.0", method, params });

function approval(tool, args) {
  const id = `claude-approval-${++nextId}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    write({ jsonrpc: "2.0", id, method: "sdk/approval", params: { tool, args } });
  });
}

async function stop() {
  abort.abort();
  for (const request of pending.values()) request.reject(new Error("Session stopped"));
  pending.clear();
  activeQuery?.close();
}
process.on("SIGTERM", () => { void stop(); });
process.on("SIGINT", () => { void stop(); });

async function handle(request) {
  if (!request.method && request.id != null) {
    const waiter = pending.get(String(request.id));
    if (waiter) {
      pending.delete(String(request.id));
      waiter.resolve(request.result ?? { action: "reject" });
    }
    return;
  }
  if (active || !["probe", "run"].includes(request.method)) {
    write({ id: request.id, error: { code: -32600, message: "Invalid Claude operation" } });
    return;
  }
  active = true;
  const params = request.params ?? {};
  const probe = request.method === "probe";
  async function* prompts() {
    if (!probe) yield { type: "user", message: { role: "user", content: params.prompt }, parent_tool_use_id: null, session_id: params.session_id ?? "" };
    await new Promise(resolve => abort.signal.addEventListener("abort", resolve, { once: true }));
  }
  try {
    const options = {
      pathToClaudeCodeExecutable: params.command,
      cwd: params.cwd,
      env: process.env,
      abortController: abort,
      settingSources: ["user", "project", "local"],
      includePartialMessages: !probe,
      permissionMode: probe ? "default" : params.permission_mode === "plan" ? "plan"
        : ["bypass", "full_access", "bypassPermissions"].includes(params.permission_mode) ? "bypassPermissions" : "default",
      ...(!probe && ["bypass", "full_access", "bypassPermissions"].includes(params.permission_mode) ? { allowDangerouslySkipPermissions: true } : {}),
      persistSession: !probe,
      stderr: () => {},
      ...(params.model ? { model: params.model } : {}),
      ...(!probe && params.effort !== undefined ? { effort: params.effort } : {}),
      ...(params.session_id ? { resume: params.session_id } : {}),
      ...(probe ? { settings: { disableAllHooks: true }, allowedTools: [], mcpServers: {}, strictMcpConfig: true,
        env: { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_AUTO_CONNECT_IDE: "0", CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1" } } : {}),
      canUseTool: async (name, args) => {
        if (probe) return { behavior: "deny", message: "Provider checks do not execute tools" };
        const result = await approval(name, args);
        return ["approve", "allow", "approve_once"].includes(result.action)
          ? { behavior: "allow", updatedInput: args }
          : { behavior: "deny", message: "Declined in MiniCode" };
      },
    };
    activeQuery = query({ prompt: prompts(), options });
    if (probe) {
      const initialized = await activeQuery.initializationResult();
      const account = initialized.account ?? {};
      const noKey = !account.apiKeySource || account.apiKeySource === "none";
      const signedOut = account.tokenSource === "none" && noKey && !account.email && !account.subscriptionType;
      const authenticated = Boolean(account.email || account.subscriptionType || (account.tokenSource && account.tokenSource !== "none") || !noKey);
      let usageRaw = null;
      if (authenticated && typeof activeQuery.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET === "function") {
        let timer;
        try {
          usageRaw = await Promise.race([
            activeQuery.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
            new Promise(resolve => { timer = setTimeout(() => resolve(null), 5000); }),
          ]);
        } catch {
          usageRaw = null;
        } finally {
          clearTimeout(timer);
        }
      }
      const models = (initialized.models ?? []).map(model => ({ id: model.value, name: model.displayName ?? model.value,
        description: model.description ?? "", reasoning_efforts: model.supportedEffortLevels ?? [] }));
      write({ id: request.id, result: { auth: { status: signedOut ? "signed_out" : authenticated ? "signed_in" : "unknown",
        ...(account.email ? { label: account.email } : {}),
        ...(account.subscriptionType ? { subscription_type: account.subscriptionType } : {}) },
        models,
        ...(usageRaw ? { usage_raw: usageRaw } : {}),
        ...(account.subscriptionType ? { account_raw: { subscriptionType: account.subscriptionType } } : {}) } });
    } else {
      let final;
      for await (const message of activeQuery) {
        notify("sdk/message", message);
        if (message.type === "result") { final = message; break; }
      }
      if (!final) throw new Error("Claude closed without a result");
      write({ id: request.id, result: { status: final.is_error ? "failed" : "completed", usage: final.usage ?? {},
        reason: final.is_error ? "Claude reported a failed turn" : "" } });
    }
  } catch {
    write({ id: request.id, error: { code: -32000, message: "Claude native operation failed" } });
  } finally {
    await stop();
    input.close();
  }
}
input.on("line", line => {
  try { void handle(JSON.parse(line)); }
  catch { void stop(); }
});
input.on("close", () => { if (!active) void stop(); });
