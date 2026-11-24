import { useI18n } from "../i18n";
import { Copy, ExternalLink, LockKeyhole, LogIn, LogOut, RefreshCw, SlidersHorizontal, Trash2, UserRound, XCircle } from "../lib/icons";
import { MenuSourceIcon } from "../lib/menu-source-icons";
import { openPreferredWebLink } from "../lib/open-preferred-target";
import { visitNavigationRoot } from "../lib/page-navigation";
import { pushToast } from "../overlays/ToastContainer";
import { OfficialAccountIcon } from "../components/OfficialAccountIcon";
import type { ContextMenuItem } from "../components/ContextMenu";
import { useOfficialAccounts } from "../hooks/useOfficialAccounts";
import { isOfficialAccountReady, type OfficialAgentConnection, type OfficialAgentProvider } from "../protocol/official-agents";
import { useAppStore } from "../stores";
import "./AccountMenu.css";

type AccountEntry = {
  id: string;
  name: string;
  provider?: OfficialAgentProvider;
  connection?: OfficialAgentConnection;
};

function useActiveOfficialConnection() {
  const isConnected = useAppStore(state => Boolean(state.isConnected));
  const draftProvider = useAppStore(state =>
    state.activeConversationDraftId ? state.conversationDrafts[state.activeConversationDraftId]?.officialAccount?.provider : undefined,
  );
  const currentProvider = useAppStore(state => state.currentProvider);
  const accounts = useOfficialAccounts(isConnected);
  const ready = accounts.connections.filter(isOfficialAccountReady);
  const activeConnection =
    (draftProvider ? ready.find(row => row.provider === draftProvider) : undefined)
    ?? (currentProvider ? ready.find(row => row.provider === currentProvider) : undefined)
    ?? ready[0]
    ?? null;
  return { ...accounts, activeConnection };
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

/** Rail/footer account icon: crisp active provider icon when signed in, settings gear otherwise. */
export function AccountRailAvatar({ size = 20 }: { size?: number }) {
  const { activeConnection } = useActiveOfficialConnection();
  if (!activeConnection) return <MenuSourceIcon kind="settings" />;
  return (
    <span className="mc-account-rail-avatar" aria-hidden="true">
      <OfficialAccountIcon provider={activeConnection.provider} name={activeConnection.name} size={size} />
    </span>
  );
}

/** Native Codex context-menu item for managing official subscriptions without card overlays. */
export function useAccountSubscriptionMenuItems(onCloseMenu: () => void): ContextMenuItem[] {
  const { t } = useI18n();
  const {
    connections,
    providers,
    busyConnectionIds,
    activeConnection,
    refresh,
    login,
    verify,
    logout,
    remove,
    respondLogin,
    cancelLogin,
  } = useActiveOfficialConnection();

  const openModelsPage = () => {
    onCloseMenu();
    visitNavigationRoot("models");
  };

  const copyCommand = (command: string) => {
    void navigator.clipboard?.writeText(command).then(() => {
      pushToast(t("已复制登录命令"), "success");
    }).catch(() => {});
    onCloseMenu();
  };

  const providerItems: ContextMenuItem[] = buildAccountEntries(providers, connections).map((entry) => {
    const { id, name, provider, connection } = entry;
    const ready = Boolean(connection && isOfficialAccountReady(connection));
    const busy = Boolean(connection && busyConnectionIds.includes(connection.id));
    const op = connection?.operation;
    const isPending = op?.status === "pending";
    const isLoginPending = isPending && op?.type === "login";
    const requiresConsent = Boolean(isLoginPending && op?.requires_consent && op?.interaction_id);
    const notInstalled = connection?.state === "not_installed" || connection?.runtime?.available === false;
    const hasError = !ready && !notInstalled && !isPending
      && (connection?.state === "error" || connection?.auth.status === "error" || Boolean(connection?.error));
    const terminalCommand = connection?.auth.methods?.find(m => m.type === "terminal")?.command
      || connection?.auth.login_command
      || provider?.login_command
      || "";
    const supportsBrowserLogin = !notInstalled && provider?.login_mode !== "terminal";
    const installUrl = connection?.runtime.installation_url || provider?.installation_url;

    const statusBadge = ready ? (
      <>
        <span className="mc-account-menu-dot is-ready" aria-hidden="true" />
        <span className="mc-account-menu-status is-ready">{t("已登录")}</span>
      </>
    ) : isPending ? (
      <>
        <span className="mc-account-menu-dot is-pending" aria-hidden="true" />
        <span className="mc-account-menu-status is-warning">{t(isLoginPending ? "等待授权" : "正在验证")}</span>
      </>
    ) : notInstalled ? (
      <span className="mc-account-menu-status">{t("未安装")}</span>
    ) : hasError ? (
      <>
        <span className="mc-account-menu-dot is-error" aria-hidden="true" />
        <span className="mc-account-menu-status is-error">{t("失败")}</span>
      </>
    ) : (
      <span className="mc-account-menu-status">{t(supportsBrowserLogin ? "登录" : "未登录")}</span>
    );

    const rowContent = (
      <span className="mc-account-menu-row">
        <span className="mc-account-menu-name">{name}</span>
        <span className="mc-account-menu-trailing">{statusBadge}</span>
      </span>
    );

    const baseItem: ContextMenuItem = {
      label: name,
      content: rowContent,
      icon: <OfficialAccountIcon provider={id} name={name} size={16} />,
      tooltip: connection?.error || connection?.auth.label || provider?.description,
    };

    if (!ready && !isPending && !notInstalled && !hasError && supportsBrowserLogin) {
      return {
        ...baseItem,
        disabled: busy,
        onClick: () => {
          void login(id);
          onCloseMenu();
        },
      };
    }

    const actions: ContextMenuItem[] = [];
    if (ready && connection) {
      const summary = connection.auth.label || (connection.models.length > 0 ? t("{count} 个模型", { count: connection.models.length }) : "");
      if (summary) {
        actions.push({ label: summary, disabled: true });
        actions.push({ label: "", separator: true });
      }
      actions.push({
        label: t("刷新模型"),
        icon: <RefreshCw size={15} />,
        disabled: busy,
        onClick: () => {
          void verify(connection.id);
          onCloseMenu();
        },
      });
      if (connection.auth.supports_logout !== false) {
        actions.push({
          label: t("退出登录"),
          icon: <LogOut size={15} />,
          disabled: busy,
          onClick: () => {
            void logout(connection.id);
            onCloseMenu();
          },
        });
      }
      actions.push({
        label: t("移除"),
        icon: <Trash2 size={15} />,
        danger: true,
        disabled: busy,
        onClick: () => {
          void remove(connection.id);
          onCloseMenu();
        },
      });
    } else if (isPending && connection && op) {
      if (requiresConsent && op.interaction_id) {
        actions.push({
          label: t("打开并继续"),
          icon: <ExternalLink size={15} />,
          onClick: () => {
            void respondLogin(connection.id, op.id, op.interaction_id!, "accept");
            onCloseMenu();
          },
        });
        actions.push({
          label: t("拒绝"),
          icon: <XCircle size={15} />,
          danger: true,
          onClick: () => {
            void respondLogin(connection.id, op.id, op.interaction_id!, "decline");
            onCloseMenu();
          },
        });
      } else if (op.authorization_url) {
        actions.push({
          label: t("打开登录页面"),
          icon: <ExternalLink size={15} />,
          onClick: () => {
            void openPreferredWebLink(op.authorization_url!);
            onCloseMenu();
          },
        });
      }
      if (op.requires_code) {
        actions.push({
          label: t("授权代码"),
          icon: <LockKeyhole size={15} />,
          onClick: openModelsPage,
        });
      }
      actions.push({
        label: t("验证连接"),
        icon: <RefreshCw size={15} />,
        disabled: busy,
        onClick: () => {
          void verify(connection.id);
          onCloseMenu();
        },
      });
      if (isLoginPending) {
        actions.push({
          label: t("取消登录"),
          icon: <XCircle size={15} />,
          danger: true,
          onClick: () => {
            void cancelLogin(connection.id, op.id);
            onCloseMenu();
          },
        });
      }
    } else if (notInstalled) {
      if (installUrl) {
        actions.push({
          label: t("安装指南"),
          icon: <ExternalLink size={15} />,
          onClick: () => {
            void openPreferredWebLink(installUrl);
            onCloseMenu();
          },
        });
      }
      actions.push({
        label: t("验证连接"),
        icon: <RefreshCw size={15} />,
        disabled: busy,
        onClick: () => {
          if (connection) void verify(connection.id);
          else refresh();
          onCloseMenu();
        },
      });
      actions.push({
        label: t("配置说明"),
        icon: <SlidersHorizontal size={15} />,
        onClick: openModelsPage,
      });
    } else {
      if (supportsBrowserLogin) {
        actions.push({
          label: t("授权登录"),
          icon: <LogIn size={15} />,
          disabled: busy,
          onClick: () => {
            void login(id);
            onCloseMenu();
          },
        });
      }
      if (terminalCommand) {
        actions.push({
          label: t("复制命令"),
          icon: <Copy size={15} />,
          onClick: () => copyCommand(terminalCommand),
        });
      }
      actions.push({
        label: t("验证连接"),
        icon: <RefreshCw size={15} />,
        disabled: busy,
        onClick: () => {
          if (connection) void verify(connection.id);
          else refresh();
          onCloseMenu();
        },
      });
      actions.push({
        label: t("配置说明"),
        icon: <SlidersHorizontal size={15} />,
        onClick: openModelsPage,
      });
      if (connection && hasError) {
        actions.push({
          label: t("移除"),
          icon: <Trash2 size={15} />,
          danger: true,
          disabled: busy,
          onClick: () => {
            void remove(connection.id);
            onCloseMenu();
          },
        });
      }
    }

    return {
      ...baseItem,
      submenuClassName: "mc-profile-help-menu mc-account-action-submenu",
      submenu: actions,
    };
  });

  const footerItems: ContextMenuItem[] = [
    ...(providerItems.length > 0 ? [{ label: "", separator: true }] : []),
    {
      label: t("刷新账号列表"),
      icon: <RefreshCw size={15} />,
      onClick: () => {
        void refresh();
      },
    },
    {
      label: t("管理全部账号与 API 服务…"),
      icon: <SlidersHorizontal size={15} />,
      onClick: openModelsPage,
    },
  ];

  return [
    {
      label: t("订阅账号"),
      icon: activeConnection
        ? <span className="mc-account-rail-avatar" aria-hidden="true"><OfficialAccountIcon provider={activeConnection.provider} name={activeConnection.name} size={16} /></span>
        : <UserRound size={16} />,
      alignToParentBottom: true,
      submenuClassName: "mc-profile-help-menu mc-account-submenu",
      submenuMaxHeight: 440,
      submenu: [...providerItems, ...footerItems],
    },
  ];
}
