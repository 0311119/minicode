import {
  useEffect, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import type { DesktopPetState } from "../desktop/runtime";
import { desktop } from "../desktop/runtime";
import {
  ChevronLeft, ChevronRight, Copy, ExternalLink, LockKeyhole, LogIn,
  LogOut, RefreshCw, SlidersHorizontal, Trash2, UserRound, XCircle,
} from "../lib/icons";
import { MenuSourceIcon } from "../lib/menu-source-icons";
import { formatShortcutForDisplay } from "../lib/keyboard-shortcuts";
import { openPreferredWebLink } from "../lib/open-preferred-target";
import { visitNavigationRoot } from "../lib/page-navigation";
import { OfficialAccountIcon } from "../components/OfficialAccountIcon";
import { useOfficialAccounts } from "../hooks/useOfficialAccounts";
import { useOfficialAgentSelection } from "../hooks/useOfficialAgentSelection";
import { isOfficialAccountReady, type OfficialAgentConnection, type OfficialAgentProvider } from "../protocol/official-agents";
import { pushToast } from "../overlays/ToastContainer";
import { SourcePetIcon } from "../pets/SourcePetIcon";
import { useAppStore } from "../stores";
import { usePanelVisible } from "./panelVisibility";
import "./AccountMenu.css";

type AccountEntry = {
  id: string;
  name: string;
  provider?: OfficialAgentProvider;
  connection?: OfficialAgentConnection;
};

type MenuView =
  | { kind: "root" }
  | { kind: "accounts" }
  | { kind: "detail"; providerId: string }
  | { kind: "help" };

function useActiveOfficialConnection(trackSelection = false) {
  const isConnected = useAppStore(state => Boolean(state.isConnected));
  const conversationId = useAppStore(state => state.conversationId);
  const draftConnectionId = useAppStore(state =>
    state.activeConversationDraftId ? state.conversationDrafts[state.activeConversationDraftId]?.officialAccount?.connectionId : undefined,
  );
  const draftProvider = useAppStore(state =>
    state.activeConversationDraftId ? state.conversationDrafts[state.activeConversationDraftId]?.officialAccount?.provider : undefined,
  );
  const currentProvider = useAppStore(state => state.currentProvider);
  const accounts = useOfficialAccounts(isConnected);
  const officialSelection = useOfficialAgentSelection(trackSelection && isConnected && Boolean(conversationId));
  const ready = accounts.connections.filter(isOfficialAccountReady);
  const activeConnectionId = !conversationId
    ? (draftConnectionId ?? null)
    : (officialSelection.selection?.binding?.connection_id ?? null);
  const activeConnection =
    (activeConnectionId ? ready.find(row => row.id === activeConnectionId) : undefined)
    ?? (draftProvider ? ready.find(row => row.provider === draftProvider) : undefined)
    ?? (currentProvider ? ready.find(row => row.provider === currentProvider) : undefined)
    ?? ready[0]
    ?? null;
  return { ...accounts, activeConnection, activeConnectionId, readyConnections: ready };
}

function buildAccountEntries(providers: OfficialAgentProvider[], connections: OfficialAgentConnection[]): AccountEntry[] {
  const seen = new Set<string>();
  const entries: AccountEntry[] = [];
  for (const provider of providers) {
    seen.add(provider.id);
    const connection = connections.find(row => row.provider === provider.id);
    entries.push({ id: provider.id, name: connection?.name || provider.name || provider.id, provider, connection });
  }
  for (const connection of connections) {
    if (seen.has(connection.provider)) continue;
    seen.add(connection.provider);
    entries.push({ id: connection.provider, name: connection.name || connection.provider, connection });
  }
  return entries;
}

/** Rail/footer account icon: active official provider icon when ready, settings gear otherwise. */
export function AccountRailAvatar({ size = 20 }: { size?: number }) {
  const { activeConnection } = useActiveOfficialConnection(false);
  if (!activeConnection) return <MenuSourceIcon kind="settings" />;
  return (
    <span className="mc-account-rail-avatar" aria-hidden="true">
      <OfficialAccountIcon provider={activeConnection.provider} name={activeConnection.name} size={size} />
    </span>
  );
}

type DesktopPetsApi = NonNullable<ReturnType<typeof desktop>>["pets"];

export interface ProfileAccountMenuProps {
  position: { x: number; y: number };
  anchor?: HTMLElement;
  returnFocusTo?: HTMLElement;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "end";
  alignOffset?: number;
  style?: CSSProperties;
  pets?: DesktopPetsApi;
  petState?: DesktopPetState;
  onOpenSettings: () => void;
  onClose: () => void;
}

const menuSurfaceBaseStyle: CSSProperties = {
  position: "fixed",
  zIndex: "var(--z-context-menu)",
  maxWidth: "calc(100vw - 16px)",
  maxHeight: "calc(100dvh - 16px)",
  overflowY: "auto",
  padding: "4px",
  outline: "none",
};

export function ProfileAccountMenu({
  position,
  anchor,
  returnFocusTo,
  side = "right",
  align = "end",
  alignOffset = 0,
  style,
  pets,
  petState,
  onOpenSettings,
  onClose,
}: ProfileAccountMenuProps) {
  const { t } = useI18n();
  const visible = usePanelVisible();
  const settingsShortcut = useAppStore(state => state.shortcutBindings.settings);
  const {
    connections,
    providers,
    loading,
    busyConnectionIds,
    activeConnection,
    activeConnectionId,
    readyConnections,
    refresh,
    login,
    loginWithMethod,
    verify,
    logout,
    remove,
    submitCode,
    respondLogin,
    cancelLogin,
  } = useActiveOfficialConnection(true);

  const surfaceRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  const triggerRef = useRef(returnFocusTo ?? (document.activeElement as HTMLElement | null));
  const pendingFocusRef = useRef<"first" | "surface" | { providerId: string } | { rootItem: "accounts" | "help" }>("surface");

  const [view, setView] = useState<MenuView>({ kind: "root" });
  const [placed, setPlaced] = useState(position);
  const [codes, setCodes] = useState<Record<string, string>>({});

  const closeMenu = (restoreFocus = false) => {
    if (closingRef.current) return;
    closingRef.current = true;
    onClose();
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!visible) closeMenu(false);
  }, [visible]);

  // Dismiss when clicking or moving focus outside the anchor and menu surface.
  useEffect(() => {
    if (!visible) return;
    const isInside = (event: Event) => {
      const surface = surfaceRef.current;
      const path = event.composedPath();
      return (anchor != null && path.includes(anchor)) || (surface != null && path.includes(surface));
    };
    const handleMouseDown = (event: MouseEvent) => {
      if (!isInside(event)) closeMenu(false);
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!isInside(event)) closeMenu(false);
    };
    const timer = window.setTimeout(() => {
      window.addEventListener("mousedown", handleMouseDown);
      window.addEventListener("focusin", handleFocusIn);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("focusin", handleFocusIn);
    };
  }, [anchor, visible]);

  const entries = buildAccountEntries(providers, connections);

  // Keep menu clamped inside the viewport across drill-down height/width changes.
  useLayoutEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const place = () => {
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      const triggerRect = anchor?.getBoundingClientRect();
      const rawX = triggerRect
        ? side === "right" ? triggerRect.right + 4
          : side === "left" ? triggerRect.left - width - 4
          : align === "start" ? triggerRect.left + alignOffset
          : triggerRect.right - width - alignOffset
        : position.x;
      const rawY = triggerRect
        ? side === "top" ? triggerRect.top - height - 6
          : side === "bottom" ? triggerRect.bottom + 6
          : align === "start" ? triggerRect.top + alignOffset
          : triggerRect.bottom - height - alignOffset
        : position.y;
      setPlaced({
        x: Math.max(8, Math.min(rawX, window.innerWidth - width - 8)),
        y: Math.max(8, Math.min(rawY, window.innerHeight - height - 8)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [position, anchor, side, align, alignOffset, view.kind, entries.length]);

  useLayoutEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const targetMode = pendingFocusRef.current;
    pendingFocusRef.current = "surface";
    if (targetMode === "first") {
      (el.querySelector<HTMLElement>('button[role^="menuitem"]:not(:disabled)') ?? el).focus({ preventScroll: true });
    } else if (typeof targetMode === "object" && "rootItem" in targetMode) {
      el.querySelector<HTMLElement>(`[data-root-item="${targetMode.rootItem}"]`)?.focus({ preventScroll: true });
    } else if (typeof targetMode === "object" && "providerId" in targetMode) {
      Array.from(el.querySelectorAll<HTMLElement>("[data-provider-row]"))
        .find(node => node.dataset.providerRow === targetMode.providerId)
        ?.focus({ preventScroll: true });
    } else if (!el.contains(document.activeElement)) {
      el.focus({ preventScroll: true });
    }
  }, [view]);

  if (!visible) return null;

  const enterAccounts = (focusFirst = true) => {
    pendingFocusRef.current = focusFirst ? "first" : "surface";
    setView({ kind: "accounts" });
  };
  const enterHelp = (focusFirst = true) => {
    pendingFocusRef.current = focusFirst ? "first" : "surface";
    setView({ kind: "help" });
  };
  const enterDetail = (providerId: string, focusFirst = true) => {
    pendingFocusRef.current = focusFirst ? "first" : "surface";
    setView({ kind: "detail", providerId });
  };
  const goBack = () => {
    if (view.kind === "detail") {
      pendingFocusRef.current = { providerId: view.providerId };
      setView({ kind: "accounts" });
      return;
    }
    if (view.kind === "help") {
      pendingFocusRef.current = { rootItem: "help" };
      setView({ kind: "root" });
      return;
    }
    if (view.kind === "accounts") {
      pendingFocusRef.current = { rootItem: "accounts" };
      setView({ kind: "root" });
    }
  };

  const openModelsPage = () => {
    closeMenu(false);
    visitNavigationRoot("models");
  };

  const copyText = (text: string, messageKey: "已复制登录命令" | "已复制设备代码") => {
    void navigator.clipboard?.writeText(text).then(() => {
      pushToast(t(messageKey), "success");
    }).catch(() => {});
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const isInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (isInput) return;
    if (event.key === "ArrowLeft" && view.kind !== "root") {
      event.preventDefault();
      event.stopPropagation();
      goBack();
      return;
    }
    if (event.key === "ArrowRight" && view.kind === "root") {
      const rootKey = (document.activeElement as HTMLElement | null)?.dataset.rootItem ?? target.dataset.rootItem;
      if (rootKey === "accounts") { event.preventDefault(); event.stopPropagation(); enterAccounts(true); }
      else if (rootKey === "help") { event.preventDefault(); event.stopPropagation(); enterHelp(true); }
      return;
    }
    if (event.key === "Tab") {
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)'));
    const current = buttons.findIndex(button => button === document.activeElement);
    const next = event.key === "Home" ? 0
      : event.key === "End" ? buttons.length - 1
      : current < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1)
      : Math.max(0, Math.min(buttons.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
    buttons[next]?.focus();
  };

  const renderSeparator = (key: string) => <div key={key} role="separator" className="mc-account-separator" />;

  const renderRoot = () => (
    <>
      <button type="button" tabIndex={-1} role="menuitem" data-root-item="accounts" aria-label={t("订阅账号")} className="mc-menu-item mc-account-nav-row"
        onClick={() => enterAccounts(true)}>
        <span className="mc-menu-content">
          <span aria-hidden="true" className="mc-menu-leading-icon shrink-0" style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
            {activeConnection
              ? <span className="mc-account-rail-avatar"><OfficialAccountIcon provider={activeConnection.provider} name={activeConnection.name} size={16} /></span>
              : <UserRound size={16} />}
          </span>
          <span className="flex-fill truncate">{t("订阅账号")}</span>
        </span>
        {readyConnections.length > 0 && (
          <span className="mc-account-count-pill">{t("{count} 已登录", { count: readyConnections.length })}</span>
        )}
        <MenuSourceIcon kind="submenu" />
      </button>
      {renderSeparator("sep-root-1")}
      {pets && petState && (
        <button type="button" tabIndex={-1} role="menuitem" className="mc-menu-item mc-account-nav-row"
          onClick={() => {
            closeMenu(false);
            void pets.update({ petVisible: !petState.miniOpen }).catch(error => pushToast(String(error), "error"));
          }}>
          <span className="mc-menu-content">
            <span aria-hidden="true" className="mc-menu-leading-icon shrink-0" style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
              <SourcePetIcon active={petState.miniOpen} />
            </span>
            <span className="flex-fill truncate">{t(petState.miniOpen ? "隐藏虚拟宠物" : "显示虚拟宠物")}</span>
          </span>
        </button>
      )}
      <button type="button" tabIndex={-1} role="menuitem" className="mc-menu-item mc-account-nav-row"
        onClick={() => { closeMenu(false); onOpenSettings(); }}>
        <span className="mc-menu-content">
          <span aria-hidden="true" className="mc-menu-leading-icon shrink-0" style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
            <MenuSourceIcon kind="settings" />
          </span>
          <span className="flex-fill truncate">{t("设置")}</span>
        </span>
        {formatShortcutForDisplay(settingsShortcut) && (
          <span aria-hidden="true" className="mc-menu-shortcut shrink-0"
            style={{ color: "var(--text-muted)", marginLeft: 8, fontFamily: "var(--font-ui)", fontSize: "var(--mc-font-caption)" }}>
            {formatShortcutForDisplay(settingsShortcut)}
          </span>
        )}
      </button>
      {renderSeparator("sep-root-2")}
      <button type="button" tabIndex={-1} role="menuitem" data-root-item="help" aria-haspopup="menu" className="mc-menu-item mc-account-nav-row"
        onClick={() => enterHelp(true)}>
        <span className="mc-menu-content">
          <span aria-hidden="true" className="mc-menu-leading-icon shrink-0" style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
            <MenuSourceIcon kind="help" />
          </span>
          <span className="flex-fill truncate">{t("帮助")}</span>
        </span>
        <MenuSourceIcon kind="submenu" />
      </button>
    </>
  );

  const renderHelp = () => (
    <>
      <div className="mc-account-header">
        <button type="button" className="mc-account-back-btn" aria-label={t("返回上一级")} onClick={goBack}>
          <ChevronLeft size={15} aria-hidden="true" />
          <span className="mc-account-header-title">{t("帮助")}</span>
        </button>
      </div>
      {renderSeparator("sep-help-top")}
      <button type="button" tabIndex={-1} role="menuitem" className="mc-menu-item mc-account-nav-row"
        onClick={() => { closeMenu(false); void openPreferredWebLink("https://developers.openai.com/codex/changelog"); }}>
        <span className="mc-menu-content">
          <span aria-hidden="true" className="mc-menu-leading-icon shrink-0" style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
            <MenuSourceIcon kind="whats-new" />
          </span>
          <span className="flex-fill truncate">{t("新增内容")}</span>
        </span>
      </button>
      {renderSeparator("sep-help-mid")}
      <button type="button" tabIndex={-1} role="menuitem" className="mc-menu-item mc-account-nav-row"
        onClick={() => { closeMenu(false); useAppStore.getState().toggleShortcutsHelp(); }}>
        <span className="mc-menu-content">
          <span aria-hidden="true" className="mc-menu-leading-icon shrink-0" style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
            <MenuSourceIcon kind="shortcuts" />
          </span>
          <span className="flex-fill truncate">{t("键盘快捷键")}</span>
        </span>
      </button>
      <button type="button" tabIndex={-1} role="menuitem" className="mc-menu-item mc-account-nav-row"
        onClick={() => { closeMenu(false); void openPreferredWebLink("https://learn.chatgpt.com/docs/quickstart"); }}>
        <span className="mc-menu-content">
          <span aria-hidden="true" className="mc-menu-leading-icon shrink-0" style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
            <MenuSourceIcon kind="guide" />
          </span>
          <span className="flex-fill truncate">{t("使用指南")}</span>
        </span>
      </button>
    </>
  );

  const renderAccounts = () => (
    <>
      <div className="mc-account-header">
        <button type="button" className="mc-account-back-btn" aria-label={t("返回上一级")} onClick={goBack}>
          <ChevronLeft size={15} aria-hidden="true" />
          <span className="mc-account-header-title">{t("订阅账号")}</span>
        </button>
        <button type="button" className="mc-account-refresh-btn" aria-label={t("刷新账号列表")} title={t("刷新账号列表")}
          disabled={loading} onClick={() => void refresh()}>
          <RefreshCw size={14} className={loading ? "is-spinning" : undefined} aria-hidden="true" />
        </button>
      </div>
      {renderSeparator("sep-accounts-top")}
      <div className="mc-account-list">
        {entries.length === 0 ? (
          <div className="mc-account-empty-note">{t(loading ? "正在连接后端…" : "连接后端后可管理各家订阅授权")}</div>
        ) : entries.map((entry) => {
          const { id, name, provider, connection } = entry;
          const ready = Boolean(connection && isOfficialAccountReady(connection));
          const isCurrent = Boolean(connection && activeConnectionId && connection.id === activeConnectionId)
            || (!activeConnectionId && ready && activeConnection?.id === connection?.id);
          const op = connection?.operation;
          const isPending = op?.status === "pending" || op?.status === "requires_action";
          const isLoginPending = isPending && op?.type === "login";
          const notInstalled = connection?.state === "not_installed" || connection?.runtime?.available === false;
          const hasError = !ready && !notInstalled && !isPending
            && (connection?.state === "error" || connection?.auth.status === "error" || Boolean(connection?.error));
          const isDirectBrowserOAuth = !ready && !isPending && !notInstalled && !hasError && provider?.login_mode === "browser";

          return (
            <button
              key={id}
              type="button"
              tabIndex={-1}
              role="menuitem"
              data-provider-row={id}
              title={connection?.error || connection?.auth.label || provider?.description}
              className="mc-menu-item mc-account-nav-row"
              onClick={() => {
                if (isDirectBrowserOAuth) void login(id);
                enterDetail(id, true);
              }}
            >
              <span className="mc-menu-content">
                <span aria-hidden="true" className="mc-menu-leading-icon mc-account-leading-brand shrink-0"
                  style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
                  <OfficialAccountIcon provider={id} name={name} size={16} />
                </span>
                <span className="mc-account-menu-name">{name}</span>
              </span>
              <span className="mc-account-menu-trailing">
                {ready ? (
                  <>
                    <span className="mc-account-menu-dot is-ready" aria-hidden="true" />
                    <span className="mc-account-menu-status is-ready">{t(isCurrent ? "当前使用" : "已登录")}</span>
                    <ChevronRight size={14} className="mc-account-chevron" aria-hidden="true" />
                  </>
                ) : isPending ? (
                  <>
                    <span className="mc-account-menu-dot is-pending" aria-hidden="true" />
                    <span className="mc-account-menu-status is-warning">{t(isLoginPending ? "等待授权" : "正在验证")}</span>
                    <ChevronRight size={14} className="mc-account-chevron" aria-hidden="true" />
                  </>
                ) : notInstalled ? (
                  <>
                    <span className="mc-account-menu-status">{t("未安装")}</span>
                    <ChevronRight size={14} className="mc-account-chevron" aria-hidden="true" />
                  </>
                ) : hasError ? (
                  <>
                    <span className="mc-account-menu-dot is-error" aria-hidden="true" />
                    <span className="mc-account-menu-status is-error">{t("失败")}</span>
                    <ChevronRight size={14} className="mc-account-chevron" aria-hidden="true" />
                  </>
                ) : isDirectBrowserOAuth ? (
                  <span className="mc-account-login-pill">{t("授权登录")}</span>
                ) : (
                  <>
                    <span className="mc-account-menu-status">{t("未登录")}</span>
                    <ChevronRight size={14} className="mc-account-chevron" aria-hidden="true" />
                  </>
                )}
              </span>
            </button>
          );
        })}
      </div>
      {renderSeparator("sep-accounts-bottom")}
      <button type="button" tabIndex={-1} role="menuitem" className="mc-menu-item mc-account-nav-row" onClick={openModelsPage}>
        <span className="mc-menu-content">
          <span aria-hidden="true" className="mc-menu-leading-icon shrink-0" style={{ display: "inline-flex", width: 16, alignItems: "center", justifyContent: "center" }}>
            <SlidersHorizontal size={15} />
          </span>
          <span className="flex-fill truncate">{t("管理全部账号与 API 服务…")}</span>
        </span>
      </button>
    </>
  );

  const renderDetail = (providerId: string) => {
    const entry = entries.find(row => row.id === providerId);
    const name = entry?.name || providerId;
    const provider = entry?.provider;
    const connection = entry?.connection;
    const ready = Boolean(connection && isOfficialAccountReady(connection));
    const isCurrent = Boolean(connection && activeConnectionId && connection.id === activeConnectionId)
      || (!activeConnectionId && ready && activeConnection?.id === connection?.id);
    const busy = Boolean(connection && busyConnectionIds.includes(connection.id));
    const op = connection?.operation;
    const isPending = op?.status === "pending" || op?.status === "requires_action";
    const isLoginPending = isPending && op?.type === "login";
    const requiresConsent = Boolean(isLoginPending && op?.requires_consent && op?.interaction_id);
    const notInstalled = connection?.state === "not_installed" || connection?.runtime?.available === false;
    const hasError = !ready && !notInstalled && !isPending
      && (connection?.state === "error" || connection?.auth.status === "error" || Boolean(connection?.error));
    const connectionError = op?.status === "error"
      ? (op.message || connection?.error || connection?.auth.message)
      : (connection?.error || (connection?.auth.status === "error" ? connection?.auth.message : ""));
    const terminalCommand = connection?.auth.methods?.find(method => method.type === "terminal")?.command
      || connection?.auth.login_command
      || provider?.login_command
      || "";
    const agentMethods = connection?.auth.methods?.filter(method => method.type === "agent") ?? [];
    const installUrl = connection?.runtime.installation_url || provider?.installation_url;
    const opKey = connection && op ? `${connection.id}:${op.id}` : providerId;
    const codeValue = codes[opKey] ?? "";

    return (
      <>
        <div className="mc-account-header">
          <button type="button" className="mc-account-back-btn" aria-label={t("返回订阅账号")} onClick={goBack}>
            <ChevronLeft size={15} aria-hidden="true" />
            <span className="mc-account-leading-brand" aria-hidden="true">
              <OfficialAccountIcon provider={providerId} name={name} size={15} />
            </span>
            <span className="mc-account-header-title">{name}</span>
          </button>
        </div>
        {renderSeparator("sep-detail-top")}
        <div className="mc-account-detail-body">
          {isPending && connection && op ? (
            <>
              <div className="mc-account-detail-status">
                <span className="mc-account-menu-dot is-pending" aria-hidden="true" />
                <span className="mc-account-menu-status is-warning">{t(isLoginPending ? "等待授权" : "正在验证")}</span>
              </div>
              <p className="mc-account-detail-note">
                {op.message || t(isLoginPending ? "正在等待官方账号登录…" : "正在验证连接…")}
              </p>
              {requiresConsent && op.interaction_id ? (
                <div className="mc-account-inline-actions">
                  <button type="button" role="menuitem" className="mc-account-inline-btn is-primary"
                    disabled={busy || !op.authorization_url}
                    onClick={() => void respondLogin(connection.id, op.id, op.interaction_id!, "accept")}>
                    <ExternalLink size={13} aria-hidden="true" />
                    <span>{t("打开并继续")}</span>
                  </button>
                  <button type="button" role="menuitem" className="mc-account-inline-btn is-danger"
                    disabled={busy}
                    onClick={() => void respondLogin(connection.id, op.id, op.interaction_id!, "decline")}>
                    <span>{t("拒绝")}</span>
                  </button>
                </div>
              ) : op.authorization_url ? (
                <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row"
                  onClick={() => void openPreferredWebLink(op.authorization_url!)}>
                  <span className="mc-menu-content">
                    <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><ExternalLink size={15} /></span>
                    <span className="flex-fill truncate">{t("打开授权页面")}</span>
                  </span>
                </button>
              ) : null}
              {op.user_code && (
                <div className="mc-account-code-box">
                  <span className="mc-account-code-label">{t("设备代码")}</span>
                  <button type="button" className="mc-account-code-copy" title={t("复制命令")}
                    onClick={() => copyText(op.user_code!, "已复制设备代码")}>
                    <code>{op.user_code}</code>
                    <Copy size={12} aria-hidden="true" />
                  </button>
                </div>
              )}
              {op.requires_code && (
                <form className="mc-account-code-form" onSubmit={(event) => {
                  event.preventDefault();
                  if (!codeValue.trim()) return;
                  void submitCode(connection.id, op.id, codeValue.trim()).then(ok => {
                    if (ok) setCodes(prev => { const next = { ...prev }; delete next[opKey]; return next; });
                  });
                }}>
                  <input type="text" className="mc-account-code-input" autoComplete="off"
                    aria-label={t("授权代码")} placeholder={t("粘贴授权代码")}
                    value={codeValue} disabled={busy}
                    onChange={event => setCodes(prev => ({ ...prev, [opKey]: event.target.value }))} />
                  <button type="submit" className="mc-account-inline-btn is-primary" disabled={busy || !codeValue.trim()}>
                    <LockKeyhole size={12} aria-hidden="true" />
                    <span>{t("提交")}</span>
                  </button>
                </form>
              )}
              <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" disabled={busy}
                onClick={() => void verify(connection.id)}>
                <span className="mc-menu-content">
                  <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><RefreshCw size={15} /></span>
                  <span className="flex-fill truncate">{t("验证连接")}</span>
                </span>
              </button>
              {isLoginPending && (
                <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" style={{ color: "var(--state-danger)" }}
                  disabled={busy} onClick={() => void cancelLogin(connection.id, op.id)}>
                  <span className="mc-menu-content">
                    <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><XCircle size={15} /></span>
                    <span className="flex-fill truncate">{t("取消登录")}</span>
                  </span>
                </button>
              )}
            </>
          ) : ready && connection ? (
            <>
              <div className="mc-account-detail-status">
                <span className="mc-account-menu-dot is-ready" aria-hidden="true" />
                <span className="mc-account-menu-status is-ready">{t(isCurrent ? "当前使用" : "已登录")}</span>
                {connection.models.length > 0 && (
                  <span className="mc-account-detail-models">{t("{count} 个模型", { count: connection.models.length })}</span>
                )}
              </div>
              {connection.auth.label && <p className="mc-account-detail-identity">{connection.auth.label}</p>}
              <p className="mc-account-detail-note">{t("可在输入框模型栏直接切换该账号的模型。")}</p>
              <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" disabled={busy}
                onClick={() => void verify(connection.id)}>
                <span className="mc-menu-content">
                  <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><RefreshCw size={15} /></span>
                  <span className="flex-fill truncate">{t("刷新模型")}</span>
                </span>
              </button>
              {connection.auth.supports_logout !== false && (
                <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" disabled={busy}
                  onClick={() => void logout(connection.id)}>
                  <span className="mc-menu-content">
                    <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><LogOut size={15} /></span>
                    <span className="flex-fill truncate">{t("退出登录")}</span>
                  </span>
                </button>
              )}
              <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" style={{ color: "var(--state-danger)" }}
                disabled={busy} onClick={() => void remove(connection.id).then(() => goBack())}>
                <span className="mc-menu-content">
                  <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><Trash2 size={15} /></span>
                  <span className="flex-fill truncate">{t("移除连接")}</span>
                </span>
              </button>
            </>
          ) : notInstalled ? (
            <>
              <div className="mc-account-detail-status">
                <span className="mc-account-menu-status">{t("未安装")}</span>
              </div>
              <p className="mc-account-detail-note">{t("本机未检测到 CLI，安装后点击重新检测即可。")}</p>
              {installUrl && (
                <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row"
                  onClick={() => void openPreferredWebLink(installUrl)}>
                  <span className="mc-menu-content">
                    <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><ExternalLink size={15} /></span>
                    <span className="flex-fill truncate">{t("安装指南")}</span>
                  </span>
                </button>
              )}
              <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" disabled={busy}
                onClick={() => { if (connection) void verify(connection.id); else void refresh(); }}>
                <span className="mc-menu-content">
                  <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><RefreshCw size={15} /></span>
                  <span className="flex-fill truncate">{t("重新检测")}</span>
                </span>
              </button>
            </>
          ) : (
            <>
              <div className="mc-account-detail-status">
                {hasError && <span className="mc-account-menu-dot is-error" aria-hidden="true" />}
                <span className={hasError ? "mc-account-menu-status is-error" : "mc-account-menu-status"}>
                  {t(hasError ? "失败" : "未登录")}
                </span>
              </div>
              {connectionError && <p className="mc-account-detail-error" role="alert">{connectionError}</p>}
              {providerId === "acp" && !connection ? (
                <>
                  <p className="mc-account-detail-note">{t("需先配置 ACP 智能体的启动命令。")}</p>
                  <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" onClick={openModelsPage}>
                    <span className="mc-menu-content">
                      <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><SlidersHorizontal size={15} /></span>
                      <span className="flex-fill truncate">{t("前往配置 ACP…")}</span>
                    </span>
                  </button>
                </>
              ) : (
                <>
                  {provider?.login_mode === "browser" && (
                    <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" disabled={busy}
                      onClick={() => void login(providerId)}>
                      <span className="mc-menu-content">
                        <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><LogIn size={15} /></span>
                        <span className="flex-fill truncate">{t("授权登录")}</span>
                      </span>
                    </button>
                  )}
                  {connection && agentMethods.map(method => (
                    <button key={method.id} type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" disabled={busy}
                      onClick={() => void loginWithMethod(connection.id, method.id)}>
                      <span className="mc-menu-content">
                        <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><LogIn size={15} /></span>
                        <span className="flex-fill truncate">{method.name || t("授权登录")}</span>
                      </span>
                    </button>
                  ))}
                  {terminalCommand && (
                    <div className="mc-account-terminal-box">
                      <p className="mc-account-detail-note">{t("在终端执行以下命令登录，完成后点击验证连接：")}</p>
                      <code className="mc-account-command-code">{terminalCommand}</code>
                      <div className="mc-account-inline-actions">
                        <button type="button" role="menuitem" className="mc-account-inline-btn"
                          onClick={() => copyText(terminalCommand, "已复制登录命令")}>
                          <Copy size={12} aria-hidden="true" />
                          <span>{t("复制命令")}</span>
                        </button>
                        <button type="button" role="menuitem" className="mc-account-inline-btn is-primary" disabled={busy}
                          onClick={() => { if (connection) void verify(connection.id); else void login(providerId); }}>
                          <RefreshCw size={12} aria-hidden="true" />
                          <span>{t("检测本机登录")}</span>
                        </button>
                      </div>
                    </div>
                  )}
                  {!terminalCommand && provider?.login_mode !== "browser" && (
                    <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" disabled={busy}
                      onClick={() => { if (connection) void verify(connection.id); else void login(providerId); }}>
                      <span className="mc-menu-content">
                        <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><RefreshCw size={15} /></span>
                        <span className="flex-fill truncate">{t("验证连接")}</span>
                      </span>
                    </button>
                  )}
                  {connection && (
                    <button type="button" role="menuitem" className="mc-menu-item mc-account-nav-row" style={{ color: "var(--state-danger)" }}
                      disabled={busy} onClick={() => void remove(connection.id).then(() => goBack())}>
                      <span className="mc-menu-content">
                        <span aria-hidden="true" className="mc-menu-leading-icon shrink-0"><Trash2 size={15} /></span>
                        <span className="flex-fill truncate">{t("移除连接")}</span>
                      </span>
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </>
    );
  };

  const viewWidthClass = view.kind === "accounts"
    ? "mc-account-view-accounts"
    : view.kind === "detail"
      ? "mc-account-view-detail"
      : view.kind === "help"
        ? "mc-profile-help-menu"
        : "mc-profile-menu-rail";

  const surfaceAriaLabel = view.kind === "accounts"
    ? t("订阅账号")
    : view.kind === "help"
      ? t("帮助")
      : view.kind === "detail"
        ? (entries.find(row => row.id === view.providerId)?.name || view.providerId)
        : anchor?.textContent ?? t("打开个人资料菜单");

  return createPortal(
    <div
      ref={surfaceRef}
      role="menu"
      tabIndex={-1}
      aria-label={surfaceAriaLabel}
      className={`context-menu-surface mc-account-drilldown-menu ${viewWidthClass}`}
      onKeyDown={handleKeyDown}
      style={{
        ...menuSurfaceBaseStyle,
        ...style,
        left: placed.x,
        top: placed.y,
      }}
    >
      {view.kind === "root" && renderRoot()}
      {view.kind === "accounts" && renderAccounts()}
      {view.kind === "detail" && renderDetail(view.providerId)}
      {view.kind === "help" && renderHelp()}
    </div>,
    document.body,
  );
}
