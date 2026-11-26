import { useI18n } from "../i18n";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle } from "../lib/icons";
import { MessageList } from "./MessageList";
import { OrdinaryVisualizationSurface } from "./visualizations/OrdinaryVisualizationSurface";
import { Composer } from "../composer/Composer";
import { ChatSearch } from "./ChatSearch";
import { SafeBoundary } from "../shell/ChunkErrorBoundary";
import { ComposerErrorFallback } from "../components/ComposerErrorFallback";
import { ChatErrorFallback } from "../components/ChatErrorFallback";
import { ChatContextCard } from "./ChatContextCard";
import { TurnChangeSummary } from "./TurnChangeSummary";
import { useAppStore } from "../stores";
import { hasActiveFocusTrap } from "../hooks/useFocusTrap";
import { TranscriptSearchContext } from "./TranscriptSearchContext";
import { threadSummaryDisplayMode, type ThreadSummaryDisplayMode } from "./thread-summary-layout";
import { selectPendingDraftUserMessage } from "../stores/conversation-drafts";
import { useComposerOverlayHeight } from "./ScrollToBottomButton";

const ThreadSummary = ({ pane }: { pane: HTMLDivElement }) => {
  const [displayMode, setDisplayMode] = useState<ThreadSummaryDisplayMode>(() => (
    pane.clientWidth > 0 ? threadSummaryDisplayMode(pane.clientWidth) : "overlay"
  ));
  useLayoutEffect(() => {
    let previous: ThreadSummaryDisplayMode | null = pane.clientWidth > 0
      ? threadSummaryDisplayMode(pane.clientWidth)
      : null;
    if (previous !== null) {
      setDisplayMode(previous);
      const store = useAppStore.getState();
      if (previous === "overlay" && store.contextCardPinned) store.setContextCardCollapsed(true);
    }
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      // Hidden mounted panes (display: none while Settings/Projects/Plugins are open)
      // report 0 width. Ignore hidden measurements so returning to the visible width
      // preserves the user's pinned summary state.
      if (width <= 0) return;
      const next = threadSummaryDisplayMode(width);
      // A pinned sidebar becoming a popover must not cover the conversation
      // without a click. Keep the pin preference and only close this surface.
      if (next === "overlay" && previous !== "overlay" && (previous !== null || useAppStore.getState().contextCardPinned)) {
        useAppStore.getState().setContextCardCollapsed(true);
      }
      previous = next;
      setDisplayMode(next);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [pane]);
  return <ChatContextCard displayMode={displayMode} />;
};

export const ChatPane = memo(function ChatPane({ active = true }: { active?: boolean }) {
  const { t: tr } = useI18n();
  const [showSearch, setShowSearch] = useState(false);
  const showSearchRef = useRef(showSearch);
  showSearchRef.current = showSearch;
  const activeRef = useRef(active);
  activeRef.current = active;
  const searchComposingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  const attachPane = useCallback((element: HTMLDivElement | null) => {
    containerRef.current = element;
    setPane(element);
  }, []);
  const messageContainerRef = useRef<HTMLDivElement>(null);
  const [chatMainEl, setChatMainEl] = useState<HTMLDivElement | null>(null);
  const [composerRegionEl, setComposerRegionEl] = useState<HTMLDivElement | null>(null);
  useComposerOverlayHeight(composerRegionEl, chatMainEl);
  const conversationId = useAppStore((state) => state.conversationId);
  const pendingConversationSwitchId = useAppStore((state) => state.pendingConversationSwitchId);
  const floating = useAppStore((state) => state.rightPanelExpanded && state.rightPanelOpen);
  useEffect(() => { if (messageContainerRef.current) messageContainerRef.current.inert = floating; }, [floating]);
  const isHydrating = useAppStore((state) => Boolean(
    conversationId && state.conversationHydration[conversationId]?.isHydrating,
  ));
  const hasMessages = useAppStore((state) => state.messages.length > 0);
  const pendingDraftMessage = useAppStore(selectPendingDraftUserMessage);
  const hasCachedTarget = useAppStore(state => Boolean(state.pendingConversationSwitchId
    && state.conversationMessages[state.pendingConversationSwitchId]?.length));
  const previewConversationId = !pendingDraftMessage && hasCachedTarget ? pendingConversationSwitchId ?? undefined : undefined;
  useLayoutEffect(() => {
    const host = composerRegionEl?.closest<HTMLElement>(".workbench-stage")
      ?? (typeof document !== "undefined" ? document.documentElement : null);
    if (!host) return;
    if (!floating || !composerRegionEl || previewConversationId) {
      host.style.removeProperty("--right-panel-composer-overlay-height");
      return;
    }
    const syncHeight = () => {
      const height = Math.ceil(composerRegionEl.getBoundingClientRect().height);
      host.style.setProperty("--right-panel-composer-overlay-height", `${height}px`);
    };
    syncHeight();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(syncHeight) : null;
    observer?.observe(composerRegionEl);
    window.addEventListener("resize", syncHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncHeight);
      host.style.removeProperty("--right-panel-composer-overlay-height");
    };
  }, [floating, composerRegionEl, previewConversationId]);
  const showLoading = !pendingDraftMessage && !previewConversationId && (Boolean(pendingConversationSwitchId) || (isHydrating && !hasMessages));
  const switching = showLoading || Boolean(previewConversationId);

  const handleCloseSearch = useCallback(() => {
    setShowSearch(false);
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    searchComposingRef.current = false;
    setShowSearch(false);
  }, [conversationId, pendingConversationSwitchId]);

  useEffect(() => {
    const onCaptureKeyDown = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (e.key.toLowerCase() === "f" && (e.ctrlKey || e.metaKey)) {
        if (e.target instanceof Node && e.target !== document && e.target !== document.body && !containerRef.current?.contains(e.target)) return;
        const state = useAppStore.getState();
        if (state.appMode === "code" && state.panelSlots.find((slot) => slot.focused)?.kind === "editor") return;
        e.preventDefault();
        e.stopPropagation();
        setShowSearch((current) => !current);
      }
    };

    const onEscapeKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !activeRef.current || !showSearchRef.current) return;
      if (e.isComposing || e.keyCode === 229 || searchComposingRef.current) return;
      if (hasActiveFocusTrap()) return;
      if (e.target instanceof Element && e.target.closest('[role="dialog"][aria-modal="true"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      if (
        e.target instanceof Node
        && e.target !== document
        && e.target !== document.body
        && e.target !== document.documentElement
        && !containerRef.current?.contains(e.target)
      ) {
        return;
      }
      window.getSelection()?.removeAllRanges();
      setShowSearch(false);
    };

    const onRequestSearch = () => setShowSearch(true);

    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onEscapeKeyDown, false);
    window.addEventListener("chat:request-search", onRequestSearch);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onEscapeKeyDown, false);
      window.removeEventListener("chat:request-search", onRequestSearch);
    };
  }, []);

  return (
    <div
      ref={attachPane}
      className="chat-pane flex-1 min-h-0 overflow-hidden w-full"
      data-search-active={showSearch || undefined}
      data-switching={switching ? "true" : "false"}
      aria-busy={switching}
      style={{
        position: "relative",
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: "minmax(0, 1fr)",
        flex: 1,
        minHeight: 0,
        overflow: "hidden",
        width: "100%",
        background: "var(--surface-base)",
      }}
    >
        {switching && (
          <div role="status" aria-live="polite" className="chat-pane-switch-status" data-preview={Boolean(previewConversationId) || undefined}>
            <LoaderCircle size={20} className="animate-spin" aria-hidden="true" />
            <span className="sr-only">{tr("正在打开会话…")}</span>
          </div>
        )}
        <div className="chat-pane-layout" aria-hidden={showLoading || undefined} style={showLoading ? { visibility: "hidden" } : undefined}>
        <div ref={setChatMainEl} className="chat-pane-main">
          {showSearch && (
            <ChatSearch
              onClose={handleCloseSearch}
              containerRef={messageContainerRef}
              onCompositionChange={(composing) => { searchComposingRef.current = composing; }}
            />
          )}
          {isHydrating && hasMessages && !pendingConversationSwitchId && (
            <div
              className="chat-pane-hydration-status"
              role="status"
              aria-live="polite"
              style={{
                position: "absolute",
                width: 1,
                height: 1,
                margin: -1,
                padding: 0,
                overflow: "hidden",
                clip: "rect(0 0 0 0)",
                clipPath: "inset(50%)",
                whiteSpace: "nowrap",
                border: 0,
              }}
            >
              {tr("正在恢复会话上下文、运行状态和工具记录…")}</div>
          )}
          <div ref={messageContainerRef} className="chat-pane-message-transition" data-hydrating={isHydrating ? "true" : "false"}>
            <SafeBoundary fallback={<ChatErrorFallback />}>
              <TranscriptSearchContext.Provider value={showSearch}>
              <OrdinaryVisualizationSurface id="main-chat" threadId={previewConversationId ?? conversationId}
                active={active && !switching && !floating}>
                <MessageList searchActive={showSearch} previewConversationId={previewConversationId} />
              </OrdinaryVisualizationSurface>
              </TranscriptSearchContext.Provider>
            </SafeBoundary>
          </div>
          <div className="chat-pane-composer-region" ref={node => { setComposerRegionEl(node); if (node) node.inert = Boolean(previewConversationId); }}
            aria-hidden={Boolean(previewConversationId) || undefined} style={previewConversationId ? { visibility: "hidden" } : undefined}>
            <TurnChangeSummary />
            <SafeBoundary fallback={<ComposerErrorFallback />}>
              <Composer />
            </SafeBoundary>
          </div>
        </div>
        {pane && !previewConversationId && <ThreadSummary pane={pane} />}
        </div>
    </div>
  );
});
