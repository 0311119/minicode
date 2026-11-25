import { useI18n } from "../i18n";
import {
  GitBranch,
  MessageCirclePlus,
  SquarePlus,
  ListChecks,
} from "../lib/icons";
import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { AgentAvatar } from "../components/AgentAvatar";
import { BrandIcon } from "../components/BrandIcon";
import { RollingNumber } from "../components/RollingNumber";
import {
  embeddedBrowserActivate,
  embeddedBrowserList,
  isDesktop,
  onEmbeddedBrowserEvent,
  type EmbeddedBrowserState,
} from "../desktop/runtime";
import { agentStatusSummary, projectAgentViews } from "../lib/agent-view-model";
import { useAppStore } from "../stores";
import { useTurnChanges } from "./useTurnChanges";
import { useConversationResources } from "./useConversationResources";
import { ConversationResourcesSection } from "./ConversationResourcesSection";
import { threadSummaryDisplayMode, threadSummarySurface } from "./thread-summary-layout";
import { openNewSideChat } from "./openSideChat";
import "./ChatContextCard.css";

const SUMMARY_MOTION = {
  visible: { opacity: 1, transform: "translateX(0%)" },
  hidden: { opacity: 0, transform: "translateX(100%)" },
};

const ContextCardSurface = ({ surface, displayMode, label, children }: {
  surface: "inline" | "popover";
  displayMode: ReturnType<typeof threadSummaryDisplayMode>;
  label: string;
  children: React.ReactNode;
}) => {
  const present = useIsPresent();
  const reducedMotion = useAppStore(state => state.reducedMotion);
  return <motion.aside
    id="thread-summary-panel"
    className="mc-chat-context-card"
    role={surface === "popover" ? "dialog" : undefined}
    data-surface={surface}
    data-display-mode={displayMode}
    data-state={present ? "visible" : "hidden"}
    data-collapsed={!present}
    aria-label={label}
    aria-hidden={!present || undefined}
    {...(!present ? { inert: "" } : {})}
    variants={SUMMARY_MOTION}
    initial={reducedMotion ? false : "hidden"}
    animate="visible"
    exit="hidden"
    transition={{ type: "spring", duration: reducedMotion ? 0 : 0.3, bounce: 0.01 }}
  >{children}</motion.aside>;
};

const shortPath = (path: string): string => {
  const normalized = path.replace(/[\\/]+$/, "");
  return normalized.split(/[\\/]/).filter(Boolean).at(-1) || path || "未选择工作区";
};

const sourceLabel = (value: string): string => {
  try {
    const url = new URL(value);
    return url.hostname.replace(/^www\./, "") || value;
  } catch {
    return shortPath(value);
  }
};

export const ChatContextCard = ({ displayMode = threadSummaryDisplayMode(window.innerWidth) }: {
  displayMode?: ReturnType<typeof threadSummaryDisplayMode>;
} = {}) => {
  const { t: tr } = useI18n();
  const subagents = useAppStore((state) => state.subagents);
  const backgroundTasks = useAppStore((state) => state.backgroundTasks);
  const conversationId = useAppStore((state) => state.conversationId);
  const workingDirectory = useAppStore((state) => state.workingDirectory);
  const permissionMode = useAppStore((state) => state.permissionMode);
  const workspaceGit = useAppStore((state) => state.workspaceGit);
  const { summary: changes, openReview } = useTurnChanges();
  const collapsed = useAppStore((state) => state.contextCardCollapsed);
  const setCollapsed = useAppStore((state) => state.setContextCardCollapsed);
  const pinned = useAppStore((state) => state.contextCardPinned);
  const setRightStackTab = useAppStore((state) => state.setRightStackTab);
  const setFocusedSubagentId = useAppStore((state) => state.setFocusedSubagentId);
  const [browserTargets, setBrowserTargets] = useState<EmbeddedBrowserState[]>([]);
  const surface = threadSummarySurface(displayMode, pinned, !collapsed);
  const popover = surface === "popover";
  useEffect(() => {
    if (!popover) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!target.closest('#thread-summary-panel, [aria-controls="thread-summary-panel"], #workbench-right-sidebar, [aria-controls="workbench-right-sidebar"], #right-panel-drawer, [aria-controls="right-panel-drawer"], .context-menu-surface')) setCollapsed(true);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setCollapsed(true);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [popover, setCollapsed]);
  const agentViews = useMemo(() => projectAgentViews(subagents), [subagents]);
  const { sources, outputs } = useConversationResources(conversationId, surface !== null);

  useEffect(() => {
    if (!isDesktop()) return;
    setBrowserTargets([]);
    let cancelled = false;
    const refresh = () => {
      if (!conversationId) return;
      void Promise.resolve(embeddedBrowserList(conversationId)).then((targets) => {
        if (!cancelled && Array.isArray(targets)) {
          setBrowserTargets(targets.filter((target) => target.url && target.url !== "about:blank"));
        }
      });
    };
    refresh();
    const unsubscribe = onEmbeddedBrowserEvent((event) => {
      if (event.conversationId !== conversationId) return;
      if (event.type === "closed") {
        setBrowserTargets((current) => current.filter((target) => target.id !== event.id));
        return;
      }
      if (!event.url || event.url === "about:blank" || event.type === "new-tab-request"
        || event.type === "numbered-shortcut" || event.type === "external-link-request") return;
      setBrowserTargets((current) => {
        const existing = current.find((target) => target.id === event.id);
        // The native producer marks background tabs explicitly and sends loading
        // updates without changing the active view; only an activated target may
        // demote the others.
        const active = typeof event.active === "boolean" ? event.active : existing?.active ?? false;
        const nextTarget = { ...event, active };
        return existing
          ? current.map((target) => target.id === event.id ? nextTarget : active ? { ...target, active: false } : target)
          : [nextTarget, ...(active ? current.map((target) => ({ ...target, active: false })) : current)];
      });
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [conversationId]);

  useEffect(() => {
    let cancelled = false;
    if (!collapsed && isDesktop()) {
      if (!conversationId) return;
      void Promise.resolve(embeddedBrowserList(conversationId)).then((targets) => {
        if (!cancelled && Array.isArray(targets)) {
          setBrowserTargets(targets.filter((target) => target.url && target.url !== "about:blank"));
        }
      });
    }
    return () => { cancelled = true; };
  }, [conversationId, collapsed]);

  const agentSummary = agentStatusSummary(agentViews);
  const activeAgentViews = agentViews.filter(agent => !["done", "partial", "cancelled", "error"].includes(agent.effectiveStatus));
  const terminalAgentViews = agentViews.filter(agent => ["done", "partial", "cancelled", "error"].includes(agent.effectiveStatus));
  const avatarViews = [...activeAgentViews, ...terminalAgentViews];
  const scopedBackgroundTasks = backgroundTasks.filter((task) =>
    Boolean(conversationId) && task.conversationId === conversationId
  );
  const stalledBackgroundTasks = scopedBackgroundTasks.filter((task) => task.status === "stalled").length;
  const runningBackgroundTasks = scopedBackgroundTasks.filter((task) => task.status === "running").length;
  const failedBackgroundTasks = scopedBackgroundTasks.filter((task) => task.status === "failed").length;
  const cancelledBackgroundTasks = scopedBackgroundTasks.filter((task) => task.status === "cancelled").length;
  const backgroundTaskSummary = stalledBackgroundTasks > 0
    ? tr("{v0} 个等待输入", { v0: stalledBackgroundTasks })
    : runningBackgroundTasks > 0
      ? tr("{v0} 个运行中", { v0: runningBackgroundTasks })
      : failedBackgroundTasks > 0
        ? tr("{v0} 个失败", { v0: failedBackgroundTasks })
        : cancelledBackgroundTasks > 0
          ? tr("已取消")
          : tr("已完成");
  const hasBackgroundTasks = scopedBackgroundTasks.length > 0;
  const contextCount = outputs.length + sources.length + browserTargets.length + agentViews.length + (hasBackgroundTasks ? 1 : 0) + (changes ? 1 : 0);
  const hasEnvironment = Boolean(changes || workspaceGit?.branch || conversationId);
  const isProjectless = !workingDirectory.trim();
  const hasSummaryContent = contextCount > 0 || hasEnvironment;

  const openAgent = (agentId?: string) => {
    setFocusedSubagentId(agentId ?? null);
    setRightStackTab("subagents");
  };
  const openBrowserTarget = (target?: EmbeddedBrowserState) => {
    if (target?.id && conversationId) void embeddedBrowserActivate(conversationId, target.id);
    setRightStackTab("browser");
  };
  const openBackgroundTasks = () => useAppStore.getState().setRightStackTab("tasks");

  return (
    <AnimatePresence initial={false}>
    {hasSummaryContent && surface !== null && <ContextCardSurface
      surface={surface}
      displayMode={displayMode}
      label={tr("工作区上下文摘要")}
    >
      <div className="mc-chat-context-card-scroll">
      <div className="mc-chat-context-card-body">
        {(changes || workspaceGit?.branch || conversationId) && <section className="mc-chat-context-card-section" aria-label={tr("环境信息")}>
          <div className="mc-chat-context-section-content">
          {changes ? <button type="button" className="mc-chat-context-environment-row" onClick={() => openReview()} title={tr("审阅本轮文件更改")}>
            <SquarePlus size={16} aria-hidden="true" />
            <span>{tr("变更")}</span>
            <span className="mc-chat-context-change-stats"><RollingNumber className="chat-change-added" prefix="+" value={changes.additions} /><RollingNumber className="chat-change-deleted" prefix="-" value={changes.deletions} /></span>
          </button> : workspaceGit?.branch ? <button type="button" className="mc-chat-context-environment-row" onClick={() => setRightStackTab("diff")} title={tr("变更")}>
            <GitBranch size={16} aria-hidden="true" />
            <span>{workspaceGit.branch}</span>
          </button> : null}
          {conversationId && <button type="button" className="mc-chat-context-environment-row" onClick={() => openNewSideChat({ conversationId, workspaceRoot: workingDirectory, permissionMode })} title={tr("侧边聊天")}>
            <MessageCirclePlus size={16} aria-hidden="true" />
            <span>{tr("侧边聊天")}</span>
          </button>}
          </div>
        </section>}
        {agentViews.length > 0 && <section className="mc-chat-context-card-section" aria-label={tr("子智能体摘要")}>
          <header className="mc-chat-context-section-header">
          <button type="button" className="mc-chat-context-section-title" onClick={() => openAgent()}>
            <span>{tr("子智能体")}</span>
          </button>
          </header>
          <div className="mc-chat-context-section-content">
          <div className="mc-chat-context-agents" aria-label={tr("最近的子智能体")}>
            {avatarViews.slice(0, 4).map((agent) => (
              <button
                key={agent.id}
                type="button"
                className="mc-chat-context-agent"
                aria-label={tr("打开子智能体：{v0}", { v0: agent.title })}
                title={`${agent.teammateName ? `${agent.teammateName} · ` : ""}${agent.title}\n${agent.statusLabel}${agent.summary && agent.summary !== agent.title ? ` · ${agent.summary}` : ""}`}
                onClick={() => openAgent(agent.id)}
              >
                <AgentAvatar identityKey={agent.avatarSeed} status={agent.status} showStatus={false} size="small" />
              </button>
            ))}
            <button type="button" className="mc-chat-context-agent-summary" aria-label={agentSummary} title={agentSummary} onClick={() => openAgent()}>
              {activeAgentViews.length > 0 && <span>{agentStatusSummary(activeAgentViews)}</span>}
              {terminalAgentViews.length > 0 && <span className="mc-chat-context-agent-finished">{agentStatusSummary(terminalAgentViews)}</span>}
            </button>
          </div>
          </div>
        </section>}

        <ConversationResourcesSection key={`outputs:${conversationId}`} section="outputs" items={outputs} conversationId={conversationId} />
        <ConversationResourcesSection
          key={`sources:${conversationId}`}
          section="sources"
          items={sources}
          conversationId={conversationId}
          showEmpty={Boolean(conversationId) && isProjectless}
        />

        {browserTargets.length > 0 && (
          <section className="mc-chat-context-card-section" aria-label={tr("浏览器摘要")}>
            <header className="mc-chat-context-section-header">
            <button
              type="button"
              className="mc-chat-context-section-title"
              onClick={() => openBrowserTarget(browserTargets.find((target) => target.active) ?? browserTargets[0])}
            >
              <span>{tr("浏览器")}</span>
              <small>{browserTargets.length}</small>
            </button>
            </header>
            <div className="mc-chat-context-section-content">
            {browserTargets.slice(0, 2).map((target) => (
              <button
                key={target.id}
                type="button"
                className="mc-chat-context-source"
                title={target.url}
                onClick={() => openBrowserTarget(target)}
              >
                <span>
                  <BrandIcon
                    value={`${target.title || ""} ${target.url}`}
                    iconUrl={target.faviconUrl}
                    websiteUrl={target.url}
                    fallback="web"
                    size={18}
                  />
                </span>
                <span className="mc-chat-context-source-content">
                  <span>{target.title || sourceLabel(target.url)}</span>
                  <small>{sourceLabel(target.url)}</small>
                </span>
              </button>
            ))}
            </div>
          </section>
        )}

        {hasBackgroundTasks && (
          <section className="mc-chat-context-card-section" aria-label={tr("后台任务摘要")}>
            <header className="mc-chat-context-section-header">
            <button type="button" className="mc-chat-context-section-title" onClick={openBackgroundTasks}>
              <span>{tr("后台任务")}</span>
              <small>{backgroundTaskSummary}</small>
            </button>
            </header>
            <div className="mc-chat-context-section-content">
            <button type="button" className="mc-chat-context-task-row" onClick={openBackgroundTasks}>
              <ListChecks size={16} /> {tr("查看后台任务")}</button>
            </div>
          </section>
        )}
      </div>
      </div>
    </ContextCardSurface>}
    </AnimatePresence>
  );
};
