import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createProjection, fullAccess, terminalStatus, BridgeError } from "./bridge.mjs";

const require = createRequire(import.meta.url);
const loadSdk = () => require("@cursor/sdk"); // Official CJS loader preserves adjacent native chunks.
const CURSOR_DASHBOARD_ENDPOINT = "https://api2.cursor.sh/aiserver.v1.DashboardService/";

function credentialStore(input, sdk) {
  if (!input.spec.profile_path) throw new BridgeError("Cursor instance profile is required");
  return new sdk.FileCredentialStore(join(input.spec.profile_path, "cursor-auth.json"));
}

async function readConnectionAccessToken(input, credentials) {
  if (typeof credentials?.accessToken === "string" && credentials.accessToken.trim()) {
    return credentials.accessToken.trim();
  }
  try {
    const raw = JSON.parse(await readFile(join(input.spec.profile_path, "cursor-auth.json"), "utf8"));
    return typeof raw?.accessToken === "string" && raw.accessToken.trim() ? raw.accessToken.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function fetchCursorQuotaRaw(accessToken) {
  if (!accessToken) return null;
  try {
    const signal = AbortSignal.timeout(5000);
    const post = async (method) => {
      const response = await fetch(`${CURSOR_DASHBOARD_ENDPOINT}${method}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
        },
        body: "{}",
        signal,
      });
      return response.ok ? response.json() : null;
    };
    const [usage, plan] = await Promise.all([
      post("GetCurrentPeriodUsage").catch(() => null),
      post("GetPlanInfo").catch(() => null),
    ]);
    return usage ? { usage, plan } : null;
  } catch {
    return null;
  }
}

const NETWORK_ERROR_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

function isRateLimitError(error) {
  return error?.status === 429 || error?.statusCode === 429 || error?.name === "RateLimitError";
}

function isNetworkError(error) {
  const code = error?.code || error?.cause?.code;
  return error?.name === "NetworkError"
    || NETWORK_ERROR_CODES.has(code)
    || /fetch failed/i.test(String(error?.message || ""));
}

function isPlanRequiredError(error) {
  const status = error?.status ?? error?.statusCode;
  return error?.code === "plan_required"
    || (status === 403 && /plan_required|free users|upgrade to pro/i.test(String(error?.message || "")));
}

function describeCursorError(error, { cancelled = false } = {}) {
  const status = error?.status ?? error?.statusCode;
  if (cancelled || error?.name === "AbortError"
    || (error?.name === "AuthenticationError" && /cancel/i.test(String(error?.message || "")))) {
    return { authStatus: "error", message: "Cursor 登录已取消。" };
  }
  if (status === 401 || error?.name === "AuthenticationError") {
    return { authStatus: "signed_out", message: "Cursor 授权未完成或已失效，请重新登录。" };
  }
  if (isPlanRequiredError(error)) {
    return {
      authStatus: "error",
      message: "该 Cursor 账号为免费版，官方 SDK 需要 Cursor Pro 或更高付费订阅。请升级套餐，或退出登录后切换付费账号。",
    };
  }
  if (status === 403) {
    return {
      authStatus: "error",
      message: "当前 Cursor 账号无权访问官方 SDK 接口（HTTP 403），请检查账号订阅或团队权限。",
    };
  }
  if (isRateLimitError(error)) {
    return { authStatus: "error", message: "Cursor 接口请求过于频繁（HTTP 429），请稍后重试。" };
  }
  if (isNetworkError(error) || error?.name === "TimeoutError") {
    return { authStatus: "error", message: "无法连接 Cursor 官方服务，请检查网络或代理设置后重试。" };
  }
  return null;
}

export async function probeCursor(input, sdk = loadSdk()) {
  const store = credentialStore(input, sdk);
  const status = await sdk.Cursor.auth.status({ store });
  const credentials = status.status === "logged-in" ? await store.load() : undefined;
  const apiKey = credentials?.apiKey;
  if (!apiKey) {
    return { auth: { status: "signed_out" }, models: [], version: "1.4.2" };
  }
  const identityLabel = status.email || credentials?.email || "Cursor";
  try {
    const options = apiKey ? { apiKey } : undefined;
    const accessToken = await readConnectionAccessToken(input, credentials);
    const [user, models, quotaRaw] = await Promise.all([
      sdk.Cursor.me(options),
      sdk.Cursor.models.list(options),
      fetchCursorQuotaRaw(accessToken),
    ]);
    return {
      auth: { status: "signed_in", label: user.userEmail || identityLabel },
      models: models.map((model) => ({ id: model.id, name: model.displayName || model.id, description: model.description,
        // These opaque catalog parameters have no standard reasoning semantic.
        parameters: model.parameters, variants: model.variants })),
      ...(quotaRaw ? { quota_raw: quotaRaw } : {}),
      version: "1.4.2",
    };
  } catch (error) {
    const described = describeCursorError(error);
    if (described?.authStatus === "signed_out") {
      return { auth: { status: "signed_out" }, models: [], version: "1.4.2" };
    }
    if (described) {
      return {
        auth: { status: "error", label: identityLabel, message: described.message },
        models: [],
        version: "1.4.2",
      };
    }
    throw error;
  }
}

export async function cursorAuth(input, context, sdk = loadSdk()) {
  if (input.action === "logout") {
    await sdk.Cursor.auth.logout({ store: credentialStore(input, sdk) });
    return { auth: { status: "signed_out" }, models: [], version: "1.4.2" };
  }
  if (input.action !== "login") throw new BridgeError("Unsupported Cursor auth action");
  const controller = new AbortController();
  context.onCancel(async () => controller.abort());
  try {
    await sdk.Cursor.auth.login({
      openBrowser: false, onLoginUrl: context.url, apiKeyName: "MiniCode",
      signal: controller.signal, store: credentialStore(input, sdk),
    });
  } catch (error) {
    const described = describeCursorError(error, { cancelled: controller.signal.aborted });
    if (described) throw new BridgeError(described.message);
    throw error;
  }
  return await probeCursor(input, sdk);
}

export async function runCursor(input, context, sdk = loadSdk()) {
  const { spec } = input;
  const full = fullAccess(spec);
  const store = credentialStore(input, sdk);
  const authStatus = await sdk.Cursor.auth.status({ store });
  const credentials = authStatus.status === "logged-in" ? await store.load() : undefined;
  if (!credentials?.apiKey) throw new BridgeError("Cursor instance is not signed in");
  const projection = createProjection(context.emit);
  const turnKey = randomUUID();
  let agent, run, index = 0, thinkIndex = 0, current = "", thinking = "", streamed = false;
  context.onCancel(async () => { try { await run?.cancel(); } finally { agent?.close(); } });
  try {
    const modelId = input.model || (await sdk.Cursor.models.list({ apiKey: credentials.apiKey }))[0]?.id;
    if (!modelId) throw new BridgeError("Cursor account has no available model");
    const options = {
      model: { id: modelId },
      apiKey: credentials.apiKey,
      local: {
        cwd: spec.cwd,
        store: new sdk.JsonlLocalAgentStore(join(spec.profile_path, "cursor-sessions")),
        autoReview: !full,
        sandboxOptions: { enabled: !full && process.platform !== "win32" },
      },
    };
    if (spec.permission_mode === "plan") {
      options.mode = "plan";
      options.tools = ["read", "grep", "glob", "ls"];
    }
    agent = input.session_id ? await sdk.Agent.resume(input.session_id, options) : await sdk.Agent.create(options);
    context.session(agent.agentId);
    current = `${turnKey}:message:${++index}`;
    thinking = `${turnKey}:thinking:${++thinkIndex}`;
    run = await agent.send(input.prompt, { onDelta: async ({ update }) => {
      if (update.type === "text-delta") {
        streamed = true;
        projection.text(current, update.text, { delta: true });
      } else if (update.type === "tool-call-started") {
        projection.closeText(current, "model_process");
        current = `${turnKey}:message:${++index}`;
      } else if (update.type === "thinking-delta") projection.thinking(thinking, update.text);
      else if (update.type === "thinking-completed") { projection.thinking(thinking, "", true); thinking = `${turnKey}:thinking:${++thinkIndex}`; }
    } });
    for await (const event of run.stream()) {
      if (event.type === "tool_call") {
        projection.tool(event.call_id, event.name, event.args, event.result,
          event.status === "running" ? "running" : event.status === "completed" ? "completed" : "failed");
      }
    }
    const result = await run.wait();
    const status = terminalStatus(result.status);
    if (!streamed && result.result) projection.text(current, result.result);
    projection.finish(status);
    const describedResultError = result.error ? describeCursorError(result.error)?.message : "";
    return {
      status,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.error ? { reason: describedResultError || "Cursor SDK run failed" } : {}),
    };
  } catch (error) {
    projection.finish("failed");
    const described = describeCursorError(error);
    if (described) throw new BridgeError(described.message);
    throw error;
  } finally { agent?.close(); }
}
