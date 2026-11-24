import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, RefreshCw, Trash2 } from "../lib/icons";
import { useI18n } from "../i18n";
import { useAppStore } from "../stores";
import { type OfficialAgentConnectionState, notifyOfficialAgentsChanged } from "../hooks/useOfficialAgentSelection";
import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "../protocol/api";
import { openPreferredWebLink } from "../lib/open-preferred-target";
import { SelectMenu } from "../components/SelectMenu";
import { OfficialAccountIcon } from "../components/OfficialAccountIcon";
import { showConfirm } from "./DialogService";
import { OfficialAgentRegistry } from "./OfficialAgentRegistry";
import "./OfficialAgentsSettings.css";

type Provider = { id: string; name: string; description?: string; installation_url?: string; login_mode?: "browser" | "terminal" | "native"; login_command?: string };
type AuthMethod = { id: string; name: string; description?: string; type: "agent" | "terminal" | "env_var";
  command?: string; env_var_names?: string[]; link?: string };
export type OfficialAgentConnection = {
  id: string; provider: string; name: string; binary_path: string; arguments?: string[]; enabled: boolean; can_run: boolean;
  state?: OfficialAgentConnectionState;
  runtime: { available: boolean; version?: string; path?: string; installation_url?: string };
  auth: { status: "unknown" | "signed_out" | "signed_in" | "error"; label?: string; message?: string; login_command?: string; methods?: AuthMethod[]; supports_logout?: boolean };
  models: { id: string; name: string; description?: string; reasoning_efforts?: string[] }[];
  operation?: { id: string; type: "login" | "refresh"; status: "pending" | "completed" | "cancelled" | "error";
    authorization_url?: string; user_code?: string; message?: string; requires_code?: boolean; requires_consent?: boolean; interaction_id?: string } | null;
  error?: string;
};
type Draft = { name: string; binary_path: string; arguments: string };
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function OfficialAgentsSettings({ active, currentConnectionId }: { active: boolean; currentConnectionId?: string }) {
  const { t: tr } = useI18n();
  const connected = useAppStore(state => state.isConnected);
  const [connections, setConnections] = useState<OfficialAgentConnection[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [editor, setEditor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const detailsId = useId();
  const [registryOpen, setRegistryOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const activeRef = useRef(active);
  const readOperation = useRef<AbortController>();
  const writeOperation = useRef<{ id: symbol; controller: AbortController }>();
  const readVersion = useRef(0);
  const request = async <T,>(path: string, options: RequestInit = {}): Promise<T> => {
    const response = await fetchWithTimeout(new URL(`/api/official-agents${path}`, apiBase()), {
      ...options, headers: authHeaders({ "content-type": "application/json" }), cache: "no-store",
    });
    if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
    return response.json() as Promise<T>;
  };
  const refresh = useCallback(async () => {
    if (!activeRef.current || writeOperation.current) return;
    readOperation.current?.abort();
    const controller = readOperation.current = new AbortController(), version = ++readVersion.current;
    setLoading(true);
    try {
      const result = await request<{ connections: OfficialAgentConnection[]; providers: Provider[] }>("", { signal: controller.signal });
      if (!controller.signal.aborted && version === readVersion.current) { setConnections(result.connections); setProviders(result.providers); setError(""); notifyOfficialAgentsChanged(); }
    } catch (reason) { if (!controller.signal.aborted && version === readVersion.current) setError(messageOf(reason)); }
    finally { if (!controller.signal.aborted && version === readVersion.current) setLoading(false); }
  }, []);
  useEffect(() => {
    activeRef.current = active; setBusy(null); writeOperation.current = undefined;
    if (active) void refresh();
    return () => {
      activeRef.current = false; ++readVersion.current;
      readOperation.current?.abort(); writeOperation.current?.controller.abort(); writeOperation.current = undefined;
    };
  }, [active, refresh]);
  const pending = connections.some(connection => connection.operation?.status === "pending");
  useEffect(() => {
    if (!active || !pending) return;
    const timer = window.setInterval(() => { if (!readOperation.current || readOperation.current.signal.aborted || !loading) void refresh(); }, 1500);
    return () => window.clearInterval(timer);
  }, [active, pending, loading, refresh]);
  const operate = async (key: string, run: (signal: AbortSignal, current: () => boolean) => Promise<void>) => {
    if (!activeRef.current || writeOperation.current) return;
    readOperation.current?.abort(); ++readVersion.current; setLoading(false);
    const operation = writeOperation.current = { id: Symbol(), controller: new AbortController() };
    const current = () => activeRef.current && writeOperation.current === operation && !operation.controller.signal.aborted;
    setBusy(key); setError("");
    try { await run(operation.controller.signal, current); }
    catch (reason) { if (current()) setError(messageOf(reason)); }
    finally { if (current()) { writeOperation.current = undefined; setBusy(null); } }
  };
  const saveConnection = (id: string, path: string, body?: unknown, method = "POST", clearDraft = false) => operate(id, async (signal, current) => {
    const result = await request<{ connection: OfficialAgentConnection }>(path, { method, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (current()) {
      setConnections(rows => rows.some(row => row.id === result.connection.id)
        ? rows.map(row => row.id === result.connection.id ? result.connection : row) : [...rows, result.connection]);
      if (id === "add") setExpanded(rows => ({ ...rows, [result.connection.id]: true }));
      if (clearDraft) { setEditor(null); setDrafts(rows => { const next = { ...rows }; delete next[id]; return next; }); }
      notifyOfficialAgentsChanged();
    }
  });
  const remove = (connection: OfficialAgentConnection) => operate(connection.id, async (signal, current) => {
    const confirmed = await showConfirm({ title: tr("移除官方智能体账号？"), message: tr("移除“{name}”的连接配置并停止其运行会话？已有对话记录和本机登录资料会保留。", { name: connection.name }), confirmLabel: tr("移除"), danger: true });
    if (!current() || !confirmed) return;
    const result = await request<{ removed: boolean }>(`/${encodeURIComponent(connection.id)}`, { method: "DELETE", signal });
    if (current() && result.removed) {
      setConnections(rows => rows.filter(row => row.id !== connection.id));
      setEditor(value => value === connection.id ? null : value);
      setDrafts(rows => { const next = { ...rows }; delete next[connection.id]; return next; });
      notifyOfficialAgentsChanged();
    }
  });
  const link = async (url: string) => { try { await openPreferredWebLink(url); } catch (reason) { if (activeRef.current) setError(messageOf(reason)); } };
  const installed = (connection: OfficialAgentConnection) => {
    readOperation.current?.abort(); ++readVersion.current; setLoading(false);
    setConnections(rows => [...rows.filter(row => row.id !== connection.id), connection]);
    setExpanded(rows => ({ ...rows, [connection.id]: true }));
    notifyOfficialAgentsChanged();
  };
  const consent = (connection: OfficialAgentConnection, action: "accept" | "decline") => {
    const operation = connection.operation;
    if (!operation?.requires_consent || !operation.interaction_id) return;
    return operate(connection.id, async (signal, current) => {
      if (action === "accept") {
        if (!operation.authorization_url) return;
        await openPreferredWebLink(operation.authorization_url);
        if (!current()) return;
      }
      const result = await request<{ connection: OfficialAgentConnection }>(`/${encodeURIComponent(connection.id)}/login/${encodeURIComponent(operation.id)}/respond`,
        { method: "POST", signal, body: JSON.stringify({ interaction_id: operation.interaction_id, action }) });
      if (current()) {
        setConnections(rows => rows.map(row => row.id === connection.id ? result.connection : row));
        notifyOfficialAgentsChanged();
      }
    });
  };
  return <div className="official-agents-settings">
    <div className="settings-section-heading settings-section-heading-row"><p className="settings-section-description">{tr("连接官方智能体账号，使用其已登录身份和可用模型。")}</p>
      <div className="official-agents-toolbar"><button type="button" className="settings-action-button" aria-expanded={registryOpen} onClick={() => setRegistryOpen(value => !value)}>{tr("智能体目录")}</button><button type="button" className="settings-icon-button" aria-label={tr("刷新账号列表")} disabled={loading || Boolean(busy)} onClick={() => void refresh()}><RefreshCw size={16} /></button>
        <SelectMenu ariaLabel={tr("添加官方智能体账号")} value="" className="settings-select" align="end" disabled={Boolean(busy) || providers.length === 0} onValueChange={value => { if (value) void saveConnection("add", "", { provider: value }); }}>
          <option value="" disabled>{tr("添加账号")}</option>{providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
        </SelectMenu></div>
    </div>
    <OfficialAgentRegistry active={active && registryOpen} onInstalled={installed} />
    {error && <p className="official-agents-error" role="alert">{error}</p>}
    {loading && connections.length === 0 && <p className="settings-page-note" role="status">{tr("正在读取官方智能体账号…")}</p>}
    {!loading && connections.length === 0 && !error && <div className="settings-card official-agents-empty"><p className="settings-page-note">{tr("尚未添加官方智能体账号。")}</p></div>}
    <div className="official-agents-list">{connections.map(connection => {
      const endpoint = `/${encodeURIComponent(connection.id)}`, operation = connection.operation;
      const provider = providers.find(item => item.id === connection.provider), providerName = provider?.name ?? connection.provider;
      const installationUrl = connection.runtime.installation_url || provider?.installation_url;
      const loginCommand = connection.auth.login_command || provider?.login_command;
      const modelSummary = connection.models.length > 0 ? tr("{count} 个模型", { count: connection.models.length }) : "";
      const operationPending = operation?.status === "pending", locked = Boolean(busy) || operationPending;
      const authenticated = connection.auth.status === "signed_in";
      const state = connection.state ?? (!connection.enabled ? "disabled" : operationPending ? "checking"
        : !connection.runtime.available ? "unverified" : authenticated ? "ready"
        : connection.auth.status === "signed_out" ? "signed_out" : connection.auth.status === "error" ? "error" : "unverified");
      const status = tr(state === "disabled" ? "已停用" : state === "checking" ? "正在验证" : state === "not_installed" ? "未安装"
        : state === "ready" ? authenticated ? "已登录" : "已就绪" : state === "signed_out" ? "未登录" : state === "error" ? "登录验证失败" : "尚未验证");
      const draft = drafts[connection.id] ?? { name: connection.name, binary_path: connection.binary_path || "", arguments: (connection.arguments ?? []).join("\n") };
      const operationKey = operation ? `${connection.id}:${operation.id}` : "";
      const isExpanded = expanded[connection.id] === true;
      const panelId = `${detailsId}-${encodeURIComponent(connection.id)}`;
      const connectionError = operation?.status === "error" ? operation.message || connection.error || connection.auth.message : connection.error || (connection.auth.status === "error" ? connection.auth.message : "");
      return <section key={connection.id} className="settings-group official-agent-card" aria-label={connection.name}>
        <div className="official-agent-summary">
          <button type="button" className="official-agent-disclosure" aria-label={connection.name} aria-expanded={isExpanded} aria-controls={panelId} disabled={busy === connection.id}
            onClick={() => setExpanded(rows => ({ ...rows, [connection.id]: !isExpanded }))}>
            <OfficialAccountIcon provider={connection.provider} name={connection.name} size={16} />
            <span className="official-agent-name">{connection.name}</span>
            {currentConnectionId === connection.id && <span className="official-agent-status">{tr("当前对话")}</span>}
            <span className="official-agent-status">{status}</span>
            {modelSummary && <span className="official-agent-selected-model">{modelSummary}</span>}
            <ChevronDown className="official-agent-chevron" size={16} aria-hidden="true" />
          </button>
          <button type="button" role="switch" className="settings-toggle" aria-label={tr("启用 {name}", { name: connection.name })} aria-checked={connection.enabled} data-active={connection.enabled} disabled={locked} onClick={() => void saveConnection(connection.id, endpoint, { enabled: !connection.enabled }, "PUT")}><span /></button>
          <button type="button" className="settings-icon-button official-agent-delete" aria-label={tr("移除 {name}", { name: connection.name })} title={tr("移除官方智能体账号")}
            disabled={Boolean(busy)} onClick={() => void remove(connection)}><Trash2 size={14} /></button>
        </div>
        <div id={panelId} className="official-agent-details" hidden={!isExpanded}>
          <div className="settings-row"><div className="settings-row-copy"><div className="settings-row-title">{providerName}{connection.runtime.version ? ` · ${connection.runtime.version}` : ""}</div><div className="settings-row-description">{connection.auth.label || connection.auth.message}</div></div>
            <div className="official-agent-actions">
              {state === "not_installed" && installationUrl && <button type="button" className="settings-action-button" onClick={() => void link(installationUrl!)}>{tr("安装指南")}</button>}
              {connection.runtime.available && provider?.login_mode !== "terminal" && provider?.login_mode !== "native" && <button type="button" className="settings-action-button" disabled={locked} onClick={() => void saveConnection(connection.id, `${endpoint}/${authenticated ? "logout" : "login"}`)}>{tr(authenticated ? "退出登录" : "登录")}</button>}
              {connection.runtime.available && authenticated && provider?.login_mode === "native" && connection.auth.supports_logout && <button type="button" className="settings-action-button" disabled={locked} onClick={() => void saveConnection(connection.id, `${endpoint}/logout`)}>{tr("退出登录")}</button>}
              <button type="button" className="settings-action-button" disabled={locked} onClick={() => void saveConnection(connection.id, `${endpoint}/refresh`)}>{tr("验证连接")}</button>
              <button type="button" className="settings-action-button" disabled={locked} onClick={() => setEditor(editor === connection.id ? null : connection.id)}>{tr("编辑")}</button>
            </div></div>
          {connection.runtime.available && !authenticated && provider?.login_mode === "terminal" && loginCommand && <div className="official-agent-operation"><p>{tr("在终端运行以下命令，然后验证连接。")}</p><code>{loginCommand}</code></div>}
          {connection.runtime.available && !authenticated && connection.auth.methods?.map(method => <div key={method.id} className="official-agent-operation">
            <div className="settings-row-title">{method.name}</div>{method.description && <p>{method.description}</p>}
            {method.type === "agent" && <button type="button" className="settings-action-button" disabled={locked} onClick={() => void saveConnection(connection.id, `${endpoint}/login`, { method_id: method.id })}>{tr("登录")}</button>}
            {method.type === "terminal" && <><p>{tr("在终端运行以下命令，然后验证连接。")}</p><code>{method.command}</code></>}
            {method.type === "env_var" && <><p>{tr("配置以下环境变量，然后验证连接。")}</p><code>{method.env_var_names?.join(", ")}</code>{method.link && <button type="button" className="settings-action-button" onClick={() => void link(method.link!)}>{tr("配置说明")}</button>}</>}
          </div>)}
          {editor === connection.id && <form className="official-agent-editor" onSubmit={event => { event.preventDefault(); void saveConnection(connection.id, endpoint, { name: draft.name, binary_path: draft.binary_path,
            ...(connection.provider === "acp" ? { arguments: draft.arguments.split(/\r?\n/).filter(value => value.length > 0) } : {}) }, "PUT", true); }}>
            <label><span>{tr("名称")}</span><input className="settings-input" aria-label={tr("账号名称")} value={draft.name} disabled={locked} onChange={event => setDrafts(previous => ({ ...previous, [connection.id]: { ...draft, name: event.target.value } }))} /></label>
            <label><span>{tr("可执行文件路径")}</span><input className="settings-input" aria-label={tr("可执行文件路径")} placeholder={connection.runtime.path || providerName} value={draft.binary_path} disabled={locked} onChange={event => setDrafts(previous => ({ ...previous, [connection.id]: { ...draft, binary_path: event.target.value } }))} /></label>
            {connection.provider === "acp" && <label><span>{tr("启动参数（每行一个）")}</span><textarea className="settings-input" aria-label={tr("启动参数（每行一个）")} rows={3} value={draft.arguments} disabled={locked} onChange={event => setDrafts(previous => ({ ...previous, [connection.id]: { ...draft, arguments: event.target.value } }))} /></label>}
            <div className="official-agent-actions"><button type="submit" className="settings-action-button" disabled={locked || !draft.name.trim()}>{tr("保存")}</button><button type="button" className="settings-action-button" disabled={locked} onClick={() => { setEditor(null); setDrafts(previous => { const next = { ...previous }; delete next[connection.id]; return next; }); }}>{tr("取消")}</button></div>
          </form>}
          {connection.models.length > 0 && <details className="official-agent-models"><summary>{tr("可用模型")} · {connection.models.length}</summary>{connection.models.map(model => <div key={model.id} className="official-agent-model"><strong>{model.name || model.id}</strong><code>{model.id}</code>{model.description && <span>{model.description}</span>}{Boolean(model.reasoning_efforts?.length) && <span>{tr("推理强度")} · {model.reasoning_efforts!.join(" · ")}</span>}</div>)}</details>}
        </div>
          {operationPending && <div className="official-agent-operation" role="status"><p>{operation.message || tr(operation.type === "login" ? "正在等待官方账号登录…" : "正在验证连接…")}</p>
            {operation.requires_consent ? <div className="official-agent-actions"><button type="button" className="settings-action-button" disabled={Boolean(busy) || !operation.authorization_url || !operation.interaction_id} onClick={() => void consent(connection, "accept")}>{tr("打开并继续")}</button><button type="button" className="settings-action-button" disabled={Boolean(busy) || !operation.interaction_id} onClick={() => void consent(connection, "decline")}>{tr("拒绝")}</button></div>
              : operation.authorization_url && <button type="button" className="settings-action-button" onClick={() => void link(operation.authorization_url!)}>{tr("打开登录页面")}</button>}
            {operation.user_code && <p>{tr("设备代码")} <code>{operation.user_code}</code></p>}
            {operation.requires_code && <form className="official-agent-code" onSubmit={event => { event.preventDefault(); if (codes[operationKey]?.trim()) void saveConnection(connection.id, `${endpoint}/login/${encodeURIComponent(operation.id)}/submit`, { code: codes[operationKey].trim() }); }}>
              <input className="settings-input" aria-label={tr("授权代码")} autoComplete="off" value={codes[operationKey] ?? ""} disabled={Boolean(busy)} onChange={event => setCodes(previous => ({ ...previous, [operationKey]: event.target.value }))} />
              <button type="submit" className="settings-action-button" disabled={Boolean(busy) || !codes[operationKey]?.trim()}>{tr("提交")}</button>
            </form>}
            {operation.type === "login" && <button type="button" className="settings-action-button" disabled={Boolean(busy)} onClick={() => void saveConnection(connection.id, `${endpoint}/login/${encodeURIComponent(operation.id)}/cancel`)}>{tr("取消登录")}</button>}
          </div>}
          {!operationPending && connectionError && <p className="official-agents-error" role="alert">{connectionError}</p>}
      </section>;
    })}</div>
  </div>;
}
