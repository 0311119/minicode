import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { Check, Copy, ExternalLink, LogOut, RefreshCw, Trash2, UserRound } from "../lib/icons";
import { OfficialAccountIcon } from "../components/OfficialAccountIcon";
import { useOfficialAccounts } from "../hooks/useOfficialAccounts";
import { useOfficialAgentSelection } from "../hooks/useOfficialAgentSelection";
import { getWebSocket } from "../hooks/useWebSocket";
import { rememberDefaultOfficialAccount } from "../lib/new-conversation";
import { openPreferredWebLink } from "../lib/open-preferred-target";
import { visitNavigationRoot } from "../lib/page-navigation";
import { pushToast } from "../overlays/ToastContainer";
import { isOfficialAccountReady, type OfficialAgentConnection, type OfficialAgentProvider } from "../protocol/official-agents";
import { useAppStore } from "../stores";
import { editConversationDraftOfficialAccount } from "../stores/conversation-drafts";
import "./AccountMenu.css";

const FALLBACK_PROVIDERS: OfficialAgentProvider[] = [
  { id: "codex", name: "Codex", login_mode: "browser" },
  { id: "claude", name: "Claude Code", login_mode: "terminal", login_command: "claude auth login" },
  { id: "cursor", name: "Cursor", login_mode: "browser" },
  { id: "antigravity", name: "Antigravity", login_mode: "browser" },
  { id: "grok", name: "Grok Build", login_mode: "terminal", login_command: "grok login" },
  { id: "kiro", name: "Kiro", login_mode: "terminal", login_command: "kiro-cli login" },
  { id: "opencode", name: "OpenCode", login_mode: "terminal", login_command: "opencode auth login" },
  { id: "pi", name: "Pi", login_mode: "terminal" },
  { id: "muse", name: "Muse Code", login_mode: "terminal", login_command: "muse login" },
  { id: "fx", name: "fx", login_mode: "terminal", login_command: "fx login" },
];

function preferredConnectionForProvider(connections: OfficialAgentConnection[], providerId: string) {
  const matches = connections.filter(row => row.provider === providerId);
  if (matches.length === 0) return undefined;
  return matches.find(isOfficialAccountReady)
    ?? matches.find(row => row.operation?.status === "pending")
    ?? matches.find(row => row.enabled)
    ?? matches[0];
}

function chipStatus(connection: OfficialAgentConnection | undefined, pendingIntent: boolean): "ready" | "checking" | "error" | "signed_out" {
  if (pendingIntent || connection?.operation?.status === "pending" || connection?.state === "checking") return "checking";
  if (connection && isOfficialAccountReady(connection)) return "ready";
  if (connection?.state === "error" || connection?.auth.status === "error" || connection?.operation?.status === "error") return "error";
  return "signed_out";
}

export function AccountRailAvatar({ size = 20 }: { size?: number }) {
  const isConnected = useAppStore(state => Boolean(state.isConnected));
  const conversationId = useAppStore(state => state.conversationId);
  const activeDraftId = useAppStore(state => state.activeConversationDraftId);
  const draftOfficial = useAppStore(state =>
    !state.conversationId && state.activeConversationDraftId
      ? state.conversationDrafts[state.activeConversationDraftId]?.officialAccount
      : undefined
  );
  const accounts = useOfficialAccounts(isConnected);
  const selection = useOfficialAgentSelection(isConnected && Boolean(conversationId) && !activeDraftId);

  const readyConnections = useMemo(
    () => accounts.connections.filter(isOfficialAccountReady),
    [accounts.connections]
  );
  const activeProvider = draftOfficial?.provider
    ?? selection.selection?.binding?.provider
    ?? readyConnections[0]?.provider;
  const activeName = draftOfficial?.label
    ?? selection.selection?.binding?.label
    ?? readyConnections[0]?.name;

  if (!activeProvider) {
    return <span className="mc-account-rail-avatar" data-signed-in="false">
      <UserRound size={size} />
    </span>;
  }

  return <span className="mc-account-rail-avatar" data-signed-in="true" style={{ width: size + 4, height: size + 4 }}>
    <OfficialAccountIcon provider={activeProvider} name={activeName} size={Math.max(14, size - 2)} />
    <span className="mc-account-rail-dot" aria-hidden="true" />
    {readyConnections.length > 1 && <span className="mc-account-rail-badge" aria-hidden="true">{readyConnections.length}</span>}
  </span>;
}

export function AccountSubscriptionPanel({ onCloseMenu }: { onCloseMenu: () => void }) {
  const { t: tr } = useI18n();
  const isConnected = useAppStore(state => Boolean(state.isConnected));
  const conversationId = useAppStore(state => state.conversationId);
  const activeDraftId = useAppStore(state => state.activeConversationDraftId);
  const draftOfficial = useAppStore(state =>
    !state.conversationId && state.activeConversationDraftId
      ? state.conversationDrafts[state.activeConversationDraftId]?.officialAccount
      : undefined
  );
  const isStreaming = useAppStore(state => Boolean(state.isStreaming || state.pendingConversationSwitchId));
  const accounts = useOfficialAccounts(isConnected);
  const selection = useOfficialAgentSelection(isConnected && Boolean(conversationId));
  const activeBinding = selection.selection?.binding;

  const providers = useMemo(() => {
    const source = accounts.providers.length > 0 ? accounts.providers : FALLBACK_PROVIDERS;
    return source.filter(item => item.id !== "acp");
  }, [accounts.providers]);

  const readyCount = useMemo(
    () => accounts.connections.filter(isOfficialAccountReady).length,
    [accounts.connections]
  );

  const activeConnectionId = draftOfficial?.connectionId ?? activeBinding?.connection_id ?? "";
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(() =>
    draftOfficial?.provider ?? activeBinding?.provider ?? null
  );
  const [codeValue, setCodeValue] = useState("");
  const [copiedCommand, setCopiedCommand] = useState(false);

  useEffect(() => {
    if (selectedProviderId) return;
    const defaultProvider = draftOfficial?.provider
      ?? activeBinding?.provider
      ?? accounts.connections.find(isOfficialAccountReady)?.provider;
    if (defaultProvider) setSelectedProviderId(defaultProvider);
  }, [selectedProviderId, draftOfficial?.provider, activeBinding?.provider, accounts.connections]);

  const selectedProvider = providers.find(item => item.id === selectedProviderId) ?? null;
  const selectedConnection = selectedProvider
    ? preferredConnectionForProvider(accounts.connections, selectedProvider.id)
    : undefined;
  const operation = selectedConnection?.operation;
  const operationPending = operation?.status === "pending";
  const connBusy = Boolean(
    selectedConnection && accounts.busyConnectionIds.includes(selectedConnection.id)
  ) || Boolean(accounts.loginIntent?.provider === selectedProvider?.id && accounts.loginIntent?.busy);
  const locked = connBusy || selection.busy || isStreaming;
  const isReady = Boolean(selectedConnection && isOfficialAccountReady(selectedConnection));
  const isCurrentChatUsingSelected = Boolean(selectedConnection && selectedConnection.id === activeConnectionId);

  const handleAvatarClick = (provider: OfficialAgentProvider) => {
    setSelectedProviderId(provider.id);
    setCodeValue("");
    setCopiedCommand(false);
    if (!isConnected) return;
    const existing = preferredConnectionForProvider(accounts.connections, provider.id);
    if (!existing || (!isOfficialAccountReady(existing) && existing.operation?.status !== "pending")) {
      void accounts.login(provider.id);
    }
  };

  const applyToCurrentChat = async (connection: OfficialAgentConnection) => {
    const firstModel = connection.models[0];
    const model = firstModel?.id || "";
    if (conversationId) {
      const ok = await selection.rebind(connection.id, model);
      if (ok) onCloseMenu();
      return;
    }
    const targetDraftId = activeDraftId || useAppStore.getState().activeConversationDraftId;
    if (targetDraftId && editConversationDraftOfficialAccount({
      connectionId: connection.id,
      provider: connection.provider,
      label: connection.name || connection.provider,
      model,
    }, targetDraftId)) {
      onCloseMenu();
    }
  };

  const unbindFromCurrentChat = async () => {
    if (conversationId) {
      const ok = await selection.unbind();
      if (ok) onCloseMenu();
      return;
    }
    const targetDraftId = activeDraftId || useAppStore.getState().activeConversationDraftId;
    if (targetDraftId && editConversationDraftOfficialAccount(null, targetDraftId)) {
      rememberDefaultOfficialAccount(null);
      onCloseMenu();
    }
  };

  const handleRemoveConnection = async (connection: OfficialAgentConnection) => {
    if (conversationId && activeBinding?.connection_id === connection.id) {
      await selection.unbind();
    } else if (draftOfficial?.connectionId === connection.id) {
      const targetDraftId = activeDraftId || useAppStore.getState().activeConversationDraftId;
      if (targetDraftId) editConversationDraftOfficialAccount(null, targetDraftId);
    }
    rememberDefaultOfficialAccount(null);
    await accounts.remove(connection.id);
  };

  const statusText = (conn: OfficialAgentConnection | undefined, provider: OfficialAgentProvider) => {
    if (conn?.operation?.status === "pending") return tr("正在验证");
    if (!conn) return accounts.loginIntent?.provider === provider.id && accounts.loginIntent.busy ? tr("正在验证") : tr("点击授权登录");
    if (!conn.enabled) return tr("已停用");
    if (conn.state === "not_installed") return tr("未安装");
    if (isOfficialAccountReady(conn)) return tr("已登录");
    if (conn.state === "signed_out" || conn.auth.status === "signed_out") return tr("未登录");
    if (conn.state === "error" || conn.auth.status === "error") return tr("登录验证失败");
    return tr("尚未验证");
  };

  const detailError = operation?.status === "error"
    ? operation.message || selectedConnection?.error || selectedConnection?.auth.message
    : selectedProvider?.id && accounts.loginIntent?.provider === selectedProvider.id && accounts.loginIntent.error
      ? accounts.loginIntent.error
      : selectedConnection?.error || (selectedConnection?.auth.status === "error" ? selectedConnection.auth.message : "");

  const installationUrl = selectedConnection?.runtime.installation_url || selectedProvider?.installation_url;
  const loginCommand = selectedConnection?.auth.login_command || selectedProvider?.login_command;

  return <div className="mc-account-menu-panel">
    <div className="mc-account-menu-header">
      <div className="mc-account-menu-title-wrap">
        <span className="mc-account-menu-title">{tr("订阅账号")}</span>
        {readyCount > 0 && <span className="mc-account-menu-count">{readyCount} {tr("已登录")}</span>}
      </div>
      <button type="button" className="mc-account-menu-icon-btn" aria-label={tr("刷新账号列表")}
        disabled={!isConnected || accounts.loading} onClick={() => void accounts.refresh()}>
        <RefreshCw size={13} />
      </button>
    </div>

    <div className="mc-account-avatar-grid" role="group" aria-label={tr("订阅账号")}>
      {providers.map(provider => {
        const conn = preferredConnectionForProvider(accounts.connections, provider.id);
        const pendingIntent = accounts.loginIntent?.provider === provider.id && accounts.loginIntent.busy;
        const st = chipStatus(conn, pendingIntent);
        const isSelected = selectedProviderId === provider.id;
        const isActiveInChat = Boolean(conn && conn.id === activeConnectionId);
        return <button key={provider.id} type="button" className="mc-account-avatar-chip"
          title={`${provider.name} · ${statusText(conn, provider)}`}
          aria-label={provider.name}
          aria-pressed={isSelected}
          data-state={conn?.state ?? (conn ? "unverified" : "signed_out")}
          data-selected={isSelected || undefined}
          data-active-in-chat={isActiveInChat || undefined}
          onClick={() => handleAvatarClick(provider)}>
          <OfficialAccountIcon provider={provider.id} name={provider.name} size={18} />
          <span className="mc-account-avatar-name">{provider.name}</span>
          {st !== "signed_out" && <span className="mc-account-avatar-status" data-status={st} aria-hidden="true" />}
        </button>;
      })}
    </div>

    {!isConnected && <p className="mc-account-menu-hint">{tr("连接后端后可管理各家订阅授权")}</p>}
    {isConnected && !selectedProvider && <p className="mc-account-menu-hint">{tr("点击头像授权登录或切换订阅")}</p>}

    {isConnected && selectedProvider && <div className="mc-account-detail-card">
      <div className="mc-account-detail-head">
        <span className="mc-account-detail-identity">
          <OfficialAccountIcon provider={selectedProvider.id} name={selectedProvider.name} size={15} />
          <span className="truncate">{selectedConnection?.name || selectedProvider.name}</span>
        </span>
        <span className="mc-account-avatar-name">{statusText(selectedConnection, selectedProvider)}</span>
      </div>

      {(selectedConnection?.auth.label || isReady) && <div className="mc-account-detail-meta">
        {selectedConnection?.auth.label && <span>{selectedConnection.auth.label}</span>}
        {selectedConnection && selectedConnection.models.length > 0 && <span>{tr("{count} 个模型", { count: selectedConnection.models.length })}</span>}
      </div>}

      {operationPending && operation && <div className="mc-account-detail-meta">
        <span>{operation.message || tr(operation.type === "login" ? "正在等待官方账号登录…" : "正在验证连接…")}</span>
        {operation.user_code && <code className="mc-account-detail-code">{tr("设备代码")}: {operation.user_code}</code>}
        <div className="mc-account-detail-actions">
          {operation.requires_consent && operation.interaction_id ? <>
            <button type="button" className="mc-account-btn" data-primary="true" disabled={connBusy || !operation.authorization_url}
              onClick={() => {
                if (selectedConnection) void accounts.respondLogin(selectedConnection.id, operation.id, operation.interaction_id!, "accept");
              }}>{tr("打开并继续")}</button>
            <button type="button" className="mc-account-btn" disabled={connBusy}
              onClick={() => {
                if (selectedConnection) void accounts.respondLogin(selectedConnection.id, operation.id, operation.interaction_id!, "decline");
              }}>{tr("拒绝")}</button>
          </> : operation.authorization_url && <button type="button" className="mc-account-btn" data-primary="true"
            onClick={() => void openPreferredWebLink(operation.authorization_url!)}>
            <ExternalLink size={11} />{tr("打开登录页面")}
          </button>}
          {operation.type === "login" && selectedConnection && <button type="button" className="mc-account-btn" disabled={connBusy}
            onClick={() => void accounts.cancelLogin(selectedConnection.id, operation.id)}>{tr("取消登录")}</button>}
        </div>
        {operation.requires_code && selectedConnection && <form className="mc-account-code-form" onSubmit={event => {
          event.preventDefault();
          if (codeValue.trim()) {
            void accounts.submitCode(selectedConnection.id, operation.id, codeValue.trim());
            setCodeValue("");
          }
        }}>
          <input className="mc-account-code-input" aria-label={tr("授权代码")} placeholder={tr("授权代码")} autoComplete="off"
            value={codeValue} disabled={connBusy} onChange={event => setCodeValue(event.target.value)} />
          <button type="submit" className="mc-account-btn" data-primary="true" disabled={connBusy || !codeValue.trim()}>{tr("提交")}</button>
        </form>}
      </div>}

      {!operationPending && selectedConnection?.state === "not_installed" && installationUrl && <div className="mc-account-detail-actions">
        <button type="button" className="mc-account-btn" onClick={() => void openPreferredWebLink(installationUrl)}>
          <ExternalLink size={11} />{tr("安装指南")}
        </button>
        <button type="button" className="mc-account-btn" disabled={connBusy} onClick={() => void accounts.verify(selectedConnection.id)}>{tr("验证连接")}</button>
      </div>}

      {!operationPending && !isReady && selectedConnection?.state !== "not_installed" && loginCommand && selectedProvider.login_mode === "terminal" && <div className="mc-account-detail-meta">
        <span>{tr("在终端运行以下命令，然后验证连接。")}</span>
        <code className="mc-account-detail-code">{loginCommand}</code>
      </div>}

      {!operationPending && !isReady && selectedConnection?.auth.methods?.map(method => <div key={method.id} className="mc-account-detail-meta">
        <span>{method.name}</span>
        {method.type === "agent" && <button type="button" className="mc-account-btn" data-primary="true" disabled={connBusy}
          onClick={() => void accounts.loginWithMethod(selectedConnection.id, method.id)}>{tr("登录")}</button>}
        {method.type === "terminal" && method.command && <code className="mc-account-detail-code">{method.command}</code>}
        {method.type === "env_var" && method.env_var_names?.length ? <code className="mc-account-detail-code">{method.env_var_names.join(", ")}</code> : null}
      </div>)}

      <div className="mc-account-detail-actions">
        {isReady && selectedConnection && !isCurrentChatUsingSelected && (conversationId ? Boolean(getWebSocket()?.sessionId) : Boolean(activeDraftId || useAppStore.getState().activeConversationDraftId)) && (
          <button type="button" className="mc-account-btn" data-primary="true" disabled={locked} onClick={() => void applyToCurrentChat(selectedConnection)}>
            <Check size={11} />{tr("切换至当前对话")}
          </button>
        )}
        {isCurrentChatUsingSelected && (
          <button type="button" className="mc-account-btn" disabled={locked} onClick={() => void unbindFromCurrentChat()}>
            {tr("解绑切回 API")}
          </button>
        )}
        {!isReady && !operationPending && (!selectedConnection || selectedProvider.login_mode !== "terminal") && (
          <button type="button" className="mc-account-btn" data-primary="true" disabled={connBusy} onClick={() => void accounts.login(selectedProvider.id)}>
            {tr("授权登录")}
          </button>
        )}
        {!isReady && !operationPending && loginCommand && selectedProvider.login_mode === "terminal" && (
          <button type="button" className="mc-account-btn" onClick={() => {
            void navigator.clipboard?.writeText(loginCommand).then(() => {
              setCopiedCommand(true);
              pushToast(tr("已复制登录命令"), "success");
            }).catch(() => {});
          }}>
            <Copy size={11} />{copiedCommand ? tr("已复制登录命令") : tr("复制命令")}
          </button>
        )}
        {selectedConnection && !operationPending && <button type="button" className="mc-account-btn" disabled={connBusy} onClick={() => void accounts.verify(selectedConnection.id)}>
          <RefreshCw size={11} />{isReady ? tr("刷新模型") : tr("验证连接")}
        </button>}
        {isReady && selectedConnection && (selectedProvider.login_mode !== "terminal" || selectedConnection.auth.supports_logout) && (
          <button type="button" className="mc-account-btn" disabled={connBusy} onClick={() => void accounts.logout(selectedConnection.id)}>
            <LogOut size={11} />{tr("退出登录")}
          </button>
        )}
        {selectedConnection && <button type="button" className="mc-account-btn" data-danger="true" disabled={locked}
          onClick={() => void handleRemoveConnection(selectedConnection)}>
          <Trash2 size={11} />{tr("解绑移除")}
        </button>}
      </div>

      {!operationPending && detailError && <p className="mc-account-menu-error" role="alert">{detailError}</p>}
    </div>}

    {accounts.error && <p className="mc-account-menu-error" role="alert">{accounts.error}</p>}

    <button type="button" className="mc-account-manage-link" onClick={() => {
      onCloseMenu();
      visitNavigationRoot("models");
    }}>
      <span>{tr("管理全部账号与 API 服务…")}</span>
    </button>
  </div>;
}
