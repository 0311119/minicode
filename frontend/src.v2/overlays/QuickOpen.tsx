import { useI18n } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { fileIcon } from "../lib/file-icons";
import { X } from "../lib/icons";
import { useAppStore } from "../stores";
import { isDesktop, fsSearchFiles } from "../desktop/runtime";
import { searchWorkspaceFiles } from "../protocol/workspace";
import { workspaceSearchEmptyReason } from "../protocol/workspace-owner";
import { capabilityFeatureEnabled } from "../protocol/capabilities";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { workspacePathWithin, workspaceRootsEqual } from "../lib/workspace-path";
import "./QuickOpen.css";
import "./UnifiedSearchDialog.css";

const fileNameOf = (path: string) => path.split(/[\\/]/).pop() || path;
const isAbsolutePathQuery = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed.startsWith("/")
    || trimmed === "~"
    || trimmed.startsWith("~/")
    || trimmed.startsWith("~\\")
    || /^[A-Za-z]:[\\/]/.test(trimmed)
    || trimmed.startsWith("\\\\");
};

export const QuickOpen = () => {
  const { t: tr } = useI18n();
  const visible = useAppStore((s) => s.quickOpenVisible);
  const storeResults = useAppStore((s) => s.quickOpenResults);
  const storeLoading = useAppStore((s) => s.quickOpenLoading);
  const editorTabs = useAppStore((s) => s.editorTabs);
  const workingDirectory = useAppStore((s) => s.workingDirectory);
  const conversationId = useAppStore((s) => s.conversationId);
  const runtimeCapabilities = useAppStore((s) => s.runtimeCapabilities);
  const enabled = capabilityFeatureEnabled(runtimeCapabilities, "global_search", true);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [searchError, setSearchError] = useState("");
  const [emptyReason, setEmptyReason] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const immediateSearchRef = useRef(false);
  const keyboardNavigatingRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const dialogRef = useFocusTrap(visible && enabled);

  useEffect(() => {
    if (visible && !enabled) {
      useAppStore.setState({ quickOpenVisible: false, quickOpenResults: [], quickOpenLoading: false });
      return;
    }
    if (visible) {
      immediateSearchRef.current = false;
      keyboardNavigatingRef.current = false;
      lastPointerRef.current = null;
      setQuery("");
      setActiveIdx(0);
      setSearchError("");
      setEmptyReason(null);
      useAppStore.setState({ quickOpenResults: [], quickOpenLoading: false });
    }
  }, [visible, enabled]);

  useEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled
      && useAppStore.getState().quickOpenVisible
      && conversationId === useAppStore.getState().conversationId
      && workspaceRootsEqual(workingDirectory, useAppStore.getState().workingDirectory);
    const immediate = immediateSearchRef.current;
    immediateSearchRef.current = false;
    const requestedQuery = query.trim();
    setSearchError("");
    setEmptyReason(null);
    setActiveIdx(0);
    if (!visible || !enabled || !requestedQuery || !workingDirectory) {
      useAppStore.setState({ quickOpenResults: [], quickOpenLoading: false });
      return;
    }
    useAppStore.setState({ quickOpenResults: [], quickOpenLoading: true });
    const controller = new AbortController();
    const runSearch = () => {
      const request = isDesktop()
        ? fsSearchFiles(workingDirectory, requestedQuery, 20, "file", controller.signal)
        : searchWorkspaceFiles(workingDirectory, requestedQuery, 20, "file", undefined, controller.signal);
      request.then((results) => {
        if (isCurrent()) {
          const reason = workspaceSearchEmptyReason(results)
            ?? (results.length === 0 && isAbsolutePathQuery(requestedQuery) && !requestedQuery.startsWith("~") && !workspacePathWithin(requestedQuery, workingDirectory)
              ? "outside_workspace"
              : null);
          setEmptyReason(reason);
          useAppStore.setState({ quickOpenResults: results, quickOpenLoading: false });
        }
      }).catch((error: unknown) => {
        if (!isCurrent()) return;
        setEmptyReason(null);
        setSearchError(error instanceof Error ? error.message : tr("文件搜索失败，请重试。"));
        useAppStore.setState({ quickOpenResults: [], quickOpenLoading: false });
      });
    };
    const timer = immediate ? undefined : window.setTimeout(runSearch, 200);
    if (immediate) runSearch();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, workingDirectory, conversationId, visible, enabled, retryNonce]);

  const retrySearch = () => {
    if (!query.trim() || !workingDirectory || storeLoading) return;
    immediateSearchRef.current = true;
    setRetryNonce((value) => value + 1);
  };

  const close = () => {
    useAppStore.setState({ quickOpenVisible: false, quickOpenLoading: false });
  };

  const openFile = (file: { path: string; name: string }) => {
    useAppStore.getState().openEditorFile(file.path, file.name, { exact: true });
    close();
  };

  const mentionFile = (file: { path: string; name: string }) => {
    useAppStore.getState().addSelectedMention({
      kind: "file",
      path: file.path,
      name: file.name,
    });
    close();
  };

  // Empty query falls back to the files already open in the editor — a
  // "recents" section without new state, since tabs ARE the recents.
  const showingOpenTabs = !query.trim();
  const results = showingOpenTabs
    ? [...editorTabs].sort((a, b) => (b.lastActivated ?? 0) - (a.lastActivated ?? 0)).map((tab) => ({ path: tab.path, name: fileNameOf(tab.path) }))
    : storeResults;
  const hasRetryOption = !storeLoading && !showingOpenTabs && results.length === 0 && Boolean(searchError);
  const emptyMessage = emptyReason === "outside_workspace"
    ? tr("路径超出当前工作区范围。")
    : emptyReason === "directory"
      ? tr("路径指向目录，请输入文件路径。")
      : tr("未找到文件。");

  useEffect(() => {
    resultsRef.current?.querySelector<HTMLElement>(`#qo-${activeIdx}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, results]);

  const handlePointerMoveOnList = (clientX: number, clientY: number): boolean => {
    const previous = lastPointerRef.current;
    const moved = previous !== null && (clientX !== previous.x || clientY !== previous.y);
    lastPointerRef.current = { x: clientX, y: clientY };
    if (moved) keyboardNavigatingRef.current = false;
    return moved;
  };

  if (!visible || !enabled) return null;

  return (
    <div
      className="overlay-backdrop unified-search-backdrop"
      onClick={close}
    >
      <div
        ref={dialogRef}
        className="quick-open-surface unified-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("快速打开文件")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      >
        <div className="quick-open-header">
        <input
          ref={inputRef}
          className="quick-open-input"
          value={query}
          onChange={(e) => { keyboardNavigatingRef.current = false; setQuery(e.target.value); }}
          role="combobox"
          aria-label={tr("搜索文件")}
          aria-expanded={results.length > 0 || hasRetryOption}
          aria-controls="quick-open-results"
          aria-activedescendant={results[activeIdx] ? `qo-${activeIdx}` : hasRetryOption ? "qo-retry" : undefined}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              keyboardNavigatingRef.current = true;
              setActiveIdx((i) => Math.max(0, Math.min(i + 1, results.length - 1)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              keyboardNavigatingRef.current = true;
              setActiveIdx((i) => Math.max(0, Math.min(i - 1, results.length - 1)));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (hasRetryOption) {
                retrySearch();
                return;
              }
              if (results[activeIdx]) {
                if (e.shiftKey) mentionFile(results[activeIdx]);
                else openFile(results[activeIdx]);
              }
            }
          }}
          placeholder={tr("搜索文件…")}
        />
        <button type="button" className="mc-icon-btn" onClick={close} title={tr("关闭快速打开")} aria-label={tr("关闭快速打开")} style={{ width: 28, height: 28, flexShrink: 0, marginRight: 10 }}>
          <X size={16} />
        </button>
        </div>
        <div ref={resultsRef} id="quick-open-results" className="quick-open-results" role="listbox"
          onMouseMove={(event) => { handlePointerMoveOnList(event.clientX, event.clientY); }}>
          {storeLoading && (
            <div className="quick-open-state">
              {tr("正在搜索…")}</div>
          )}
          {!storeLoading && showingOpenTabs && results.length > 0 && (
            <div aria-hidden="true" className="quick-open-group">
              {tr("打开的文件")}</div>
          )}
          {!storeLoading && showingOpenTabs && results.length === 0 && (
            <div className="quick-open-state">
              {tr("输入关键词搜索工作区文件。")}</div>
          )}
          {!storeLoading && !showingOpenTabs && results.length === 0 && (
            searchError ? (
              <>
                <div className="quick-open-state" role="alert">
                  {searchError}
                </div>
                <button
                  id="qo-retry"
                  className="quick-open-option quick-open-retry-option"
                  role="option"
                  type="button"
                  tabIndex={-1}
                  aria-selected="true"
                  onClick={retrySearch}
                >
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span className="quick-open-option-name">{tr("重试搜索")}</span>
                    <span className="quick-open-option-path">{tr("按 Enter 或点击重新搜索")}</span>
                  </span>
                </button>
              </>
            ) : (
              <div className="quick-open-state">
                {emptyMessage}
              </div>
            )
          )}
          {results.map((file, i) => (
            <button
              key={file.path}
              id={`qo-${i}`}
              className="quick-open-option"
              role="option"
              type="button"
              tabIndex={-1}
              aria-selected={i === activeIdx}
              onClick={() => openFile(file)}
              onMouseMove={(event) => {
                if (handlePointerMoveOnList(event.clientX, event.clientY) || !keyboardNavigatingRef.current) setActiveIdx(i);
              }}
              onMouseEnter={(event) => {
                const previous = lastPointerRef.current;
                const movedFromKnown = previous !== null && (event.clientX !== previous.x || event.clientY !== previous.y);
                if (keyboardNavigatingRef.current && !movedFromKnown) return;
                lastPointerRef.current = { x: event.clientX, y: event.clientY };
                keyboardNavigatingRef.current = false;
                setActiveIdx(i);
              }}
            >
              {fileIcon(file.path, { size: 18, className: "quick-open-file-icon" })}
              <span title={file.path} style={{ flex: 1, minWidth: 0 }}>
                <span className="quick-open-option-name">{file.name}</span>
                <span className="quick-open-option-path">
                  {file.path}
                </span>
              </span>
            </button>
          ))}
        </div>
        <div
          aria-hidden="true"
          className="quick-open-footer"
        >
          <span><kbd className="mc-kbd">↑↓</kbd> {tr("导航")}</span>
          <span><kbd className="mc-kbd">↵</kbd> {tr("打开")}</span>
          <span><kbd className="mc-kbd">⇧↵</kbd> {tr("添加到上下文")}</span>
          <span><kbd className="mc-kbd">Esc</kbd> {tr("关闭")}</span>
        </div>
      </div>
    </div>
  );
};
