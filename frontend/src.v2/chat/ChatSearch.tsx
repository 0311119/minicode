import { useI18n } from "../i18n";
import { useState, useCallback, useEffect, useRef } from "react";
import { ChevronDown, ChevronUp, X } from "../lib/icons";
import { useAppStore } from "../stores";
import { programmaticScrollBehavior } from "../stores/shared-helpers";
import { loadEarlierConversationMessages, loadEarlierToolItems } from "./historyPagination";

type SearchSpan = { node: Text; start: number; end: number };
type SearchTextStream = { root: Node; text: string; spans: SearchSpan[]; previousBlock: Element | null };
const excludedSearchContent = "script, style, [hidden], [aria-hidden='true'], input, textarea, [contenteditable='true'], .cell-action-btn, .exec-cell-stop-button";
const searchBlock = "p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, td, th, .user-cell-bubble, .assistant-cell-content, .agent-loop-turn, .inline-diff-line";

/** DOM Ranges stay inside one tree root, in the transcript's displayed order. */
function searchTextStreams(container: HTMLElement) {
  const streams: SearchTextStream[] = [];
  const roots: Node[] = [container];
  const visit = (node: Node, block: Element | null) => {
    if (node instanceof Text) {
      // Monaco uses NBSP for displayed spaces; this keeps the UTF-16 offsets.
      const value = node.data.replaceAll("\u00a0", " ");
      if (!value) return;
      const root = node.getRootNode();
      let stream = streams.at(-1);
      if (!stream || stream.root !== root) {
        stream = { root, text: "", spans: [], previousBlock: block };
        streams.push(stream);
      }
      if (stream.spans.length > 0 && block !== stream.previousBlock) stream.text += "\n";
      stream.previousBlock = block;
      stream.spans.push({ node, start: stream.text.length, end: stream.text.length + value.length });
      stream.text += value;
      return;
    }
    let children = node.childNodes;
    if (node instanceof Element) {
      if (node.matches(excludedSearchContent)) return;
      if (node.matches(searchBlock)) block = node;
      if (node.shadowRoot) {
        roots.push(node.shadowRoot);
        children = node.shadowRoot.childNodes;
      } else if (node instanceof HTMLSlotElement) {
        for (const child of node.assignedNodes({ flatten: true })) visit(child, block);
        return;
      }
    }
    for (const child of children) visit(child, block);
  };
  visit(container, null);
  return { streams, roots };
}

interface SearchMatch {
  range: Range;
}

interface ChatSearchProps {
  onClose: () => void;
  containerRef: React.RefObject<HTMLElement>;
  onCompositionChange?: (composing: boolean) => void;
}

export function ChatSearch({ onClose, containerRef, onCompositionChange }: ChatSearchProps) {
  const { t: tr } = useI18n();
  const conversationId = useAppStore((state) => state.conversationId);
  const historyPage = useAppStore((state) => conversationId ? state.conversationHistoryPages[conversationId] : undefined);
  const unloadedToolMessageId = useAppStore((state) => state.messages.find((message) => (message.toolPage?.remaining ?? 0) > 0)?.id);
  const [loadingTools, setLoadingTools] = useState(false);
  const [query, setQuery] = useState("");
  const [matchCount, setMatchCount] = useState(0);
  const [currentIndex, setCurrentIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const matchesRef = useRef<SearchMatch[]>([]);
  const currentIndexRef = useRef(0);
  const composingRef = useRef(false);
  const temporarilyOpenedDetailsRef = useRef<Set<HTMLDetailsElement>>(new Set());

  const restoreOpenedDetails = useCallback(() => {
    for (const detail of temporarilyOpenedDetailsRef.current) {
      if (detail.isConnected) detail.open = false;
    }
    temporarilyOpenedDetailsRef.current.clear();
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Clear browser selection and restore any transiently opened <details> on unmount.
  useEffect(() => {
    return () => {
      onCompositionChange?.(false);
      restoreOpenedDetails();
      window.getSelection()?.removeAllRanges();
    };
  }, [onCompositionChange, restoreOpenedDetails]);

  const selectMatch = useCallback((index: number, scroll = true) => {
    const match = matchesRef.current[index];
    if (!match) return;
    // Expand any closed ancestor <details> containing this hit so selection and scroll are visible.
    let node: Node | null = match.range.startContainer;
    while (node && node !== containerRef.current) {
      if (node instanceof HTMLDetailsElement && !node.open) {
        node.open = true;
        temporarilyOpenedDetailsRef.current.add(node);
      }
      node = node.parentNode;
    }
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(match.range);
    const target = match.range.startContainer.parentElement;
    if (scroll) target?.scrollIntoView({ block: "center", inline: "nearest", behavior: programmaticScrollBehavior(useAppStore.getState()) });
    currentIndexRef.current = index + 1;
    setCurrentIndex(index + 1);
  }, [containerRef]);

  const collectMatches = useCallback(
    (text: string, resetSelection = true) => {
      const selectedRange = matchesRef.current[currentIndexRef.current - 1]?.range;
      if (resetSelection) restoreOpenedDetails();
      if (!text || !containerRef.current) {
        matchesRef.current = [];
        currentIndexRef.current = 0;
        setMatchCount(0);
        setCurrentIndex(0);
        window.getSelection()?.removeAllRanges();
        return [];
      }
      const { streams, roots } = searchTextStreams(containerRef.current);
      // Case folding can change UTF-16 length (for example İ). Regex matches
      // retain original offsets, which are the offsets DOM Range requires.
      const pattern = new RegExp(text.replace(/[.*+?^\u0024{}()|[\]\\]/g, "\\$&"), "giu");
      const matches: SearchMatch[] = [];
      for (const { text: combined, spans } of streams) {
        let spanIndex = 0;
        for (const match of combined.matchAll(pattern)) {
          const start = match.index;
          const end = start + match[0].length;
          while (spanIndex < spans.length && start >= spans[spanIndex].end) spanIndex += 1;
          const startSpan = spans[spanIndex];
          let endSpanIndex = spanIndex;
          while (endSpanIndex < spans.length && end > spans[endSpanIndex].end) endSpanIndex += 1;
          const endSpan = spans[endSpanIndex];
          if (startSpan && endSpan && start >= startSpan.start && end > endSpan.start) {
            const range = document.createRange();
            range.setStart(startSpan.node, start - startSpan.start);
            range.setEnd(endSpan.node, end - endSpan.start);
            matches.push({ range });
          }
          spanIndex = endSpanIndex;
        }
      }
      const selectedIndex = !resetSelection && selectedRange
        ? matches.findIndex(({ range }) => range.startContainer === selectedRange.startContainer
          && range.startOffset === selectedRange.startOffset)
        : -1;
      const nextIndex = selectedIndex >= 0 ? selectedIndex
        : Math.min(Math.max(0, resetSelection ? 0 : currentIndexRef.current - 1), matches.length - 1);
      matchesRef.current = matches;
      setMatchCount(matches.length);
      if (matches.length > 0) selectMatch(nextIndex, resetSelection);
      else {
        currentIndexRef.current = 0;
        setCurrentIndex(0);
        window.getSelection()?.removeAllRanges();
      }
      return roots;
    },
    [containerRef, restoreOpenedDetails, selectMatch],
  );

  useEffect(() => {
    const roots = collectMatches(query);
    if (!containerRef.current || !query) return;
    // MutationObserver does not cross ShadowRoot boundaries. Observe each
    // displayed tree and refresh that set when a disclosure mounts or unmounts.
    const observe = (nextRoots: Node[]) => {
      observer.disconnect();
      for (const root of nextRoots) observer.observe(root, { childList: true, characterData: true, subtree: true });
    };
    const observer = new MutationObserver(() => observe(collectMatches(query, false)));
    observe(roots);
    return () => observer.disconnect();
  }, [query, collectMatches]);

  const findNext = useCallback(
    (backwards = false) => {
      if (!query || matchCount === 0) return;
      const current = Math.max(0, currentIndex - 1);
      const next = backwards
        ? (current - 1 + matchCount) % matchCount
        : (current + 1) % matchCount;
      selectMatch(next);
    },
    [query, matchCount, currentIndex, selectMatch],
  );

  useEffect(() => {
    const next = () => findNext();
    const previous = () => findNext(true);
    window.addEventListener("chat:find-next", next);
    window.addEventListener("chat:find-previous", previous);
    return () => {
      window.removeEventListener("chat:find-next", next);
      window.removeEventListener("chat:find-previous", previous);
    };
  }, [findNext]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (
      composingRef.current
      || e.nativeEvent.isComposing
      || (e as unknown as { isComposing?: boolean }).isComposing
      || e.keyCode === 229
    ) {
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      findNext(e.shiftKey);
      return;
    }
  };

  return (
    <div
      role="search"
      aria-label={tr("在对话中搜索")}
      className="chat-pane-search"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "8px",
        padding: "6px 12px",
        background: "var(--surface-page)",
        borderBottom: "1px solid var(--border-subtle)",
        flexShrink: 0,
      }}
    >
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
        }}
        onCompositionStart={() => {
          composingRef.current = true;
          onCompositionChange?.(true);
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
          onCompositionChange?.(false);
        }}
        onKeyDown={handleKeyDown}
        placeholder={tr("在对话中搜索…")}
        aria-label={tr("搜索对话内容")}
        className="chat-search-input"
        style={{
          flex: 1,
          padding: "4px 8px",
          background: "var(--surface-base)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-subtle)",
          borderRadius: "var(--radius-sm, 6px)",
          fontSize: "var(--text-chrome)",
          fontFamily: "inherit",
        }}
      />
      {query && (
        <span
          style={{
            fontSize: "var(--text-xxs)",
            color:
              matchCount > 0
                ? "var(--text-muted)"
                : "var(--state-danger)",
            whiteSpace: "nowrap",
            minWidth: "60px",
            textAlign: "center",
          }}
        >
          {matchCount > 0
            ? `${currentIndex}/${matchCount}`
            : tr("无匹配项")}
        </span>
      )}
      <button
        type="button"
        onClick={() => findNext(true)}
        title={tr("上一个匹配项（Shift + Enter）")}
        aria-label={tr("上一个匹配项")}
        disabled={matchCount === 0}
        style={btnStyle}
        onMouseEnter={(e) =>
          (e.currentTarget.style.background = "var(--surface-hover)")
        }
        onMouseLeave={(e) =>
          (e.currentTarget.style.background = "transparent")
        }
      >
        <ChevronUp size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => findNext(false)}
        title={tr("下一个匹配项（Enter）")}
        aria-label={tr("下一个匹配项")}
        disabled={matchCount === 0}
        style={btnStyle}
        onMouseEnter={(e) =>
          (e.currentTarget.style.background = "var(--surface-hover)")
        }
        onMouseLeave={(e) =>
          (e.currentTarget.style.background = "transparent")
        }
      >
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onClose}
        title={tr("关闭搜索（Escape）")}
        aria-label={tr("关闭搜索")}
        style={btnStyle}
        onMouseEnter={(e) =>
          (e.currentTarget.style.background = "var(--surface-hover)")
        }
        onMouseLeave={(e) =>
          (e.currentTarget.style.background = "transparent")
        }
      >
        <X size={16} aria-hidden="true" />
      </button>
      <div className="chat-search-scope" style={{ flexBasis: "100%", display: "flex", justifyContent: "space-between", gap: 10, fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
        <span>{tr("搜索已加载的正文与工具记录")}{historyPage?.hasMore || unloadedToolMessageId ? tr(" · 还有更早历史未检索") : ""}</span>
        {historyPage?.hasMore && conversationId && <button type="button" disabled={historyPage.loading}
          onClick={() => void loadEarlierConversationMessages(conversationId)}
          style={{ border: 0, background: "transparent", color: "var(--accent-primary)", padding: 0, whiteSpace: "nowrap" }}>
          {historyPage.loading ? tr("正在加载…") : tr("载入更早历史继续搜索")}
        </button>}
        {unloadedToolMessageId && conversationId && <button type="button" disabled={loadingTools} onClick={() => {
          setLoadingTools(true);
          void loadEarlierToolItems(conversationId, unloadedToolMessageId).finally(() => setLoadingTools(false));
        }} style={{ border: 0, background: "transparent", color: "var(--accent-primary)", padding: 0, whiteSpace: "nowrap" }}>{loadingTools ? tr("正在加载…") : tr("载入更早工具记录")}</button>}
      </div>
    </div>
  );
}

const btnStyle: React.CSSProperties = {
  background: "transparent",
  border: "none",
  color: "var(--text-secondary)",
  cursor: "pointer",
  width: 30,
  height: 30,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 0,
  borderRadius: "var(--radius-sm, 6px)",
  lineHeight: 1,
};
