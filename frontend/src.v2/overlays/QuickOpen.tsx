import { useI18n } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { fileIcon } from "../lib/file-icons";
import { X } from "../lib/icons";
import { useAppStore } from "../stores";
import { isDesktop, fsSearchFiles } from "../desktop/runtime";
import { searchWorkspaceFiles } from "../protocol/workspace";
import { capabilityFeatureEnabled } from "../protocol/capabilities";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { workspaceRootsEqual } from "../lib/workspace-path";
import "./QuickOpen.css";

const fileNameOf = (path: string) => path.split(/[\\/]/).pop() || path;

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
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const dialogRef = useFocusTrap(visible && enabled);

  useEffect(() => {
    if (visible && !enabled) {
      useAppStore.setState({ quickOpenVisible: false, quickOpenResults: [], quickOpenLoading: false });
      return;
    }
    if (visible) {
      setQuery("");
      setActiveIdx(0);
      setSearchError("");
      useAppStore.setState({ quickOpenResults: [], quickOpenLoading: false });
    }
  }, [visible, enabled]);

  useEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled
      && useAppStore.getState().quickOpenVisible
      && conversationId === useAppStore.getState().conversationId
      && workspaceRootsEqual(workingDirectory, useAppStore.getState().workingDirectory);
    const requestedQuery = query.trim();
    setSearchError("");
    setActiveIdx(0);
    if (!visible || !enabled || !requestedQuery || !workingDirectory) {
      useAppStore.setState({ quickOpenResults: [], quickOpenLoading: false });
      return;
    }
    useAppStore.setState({ quickOpenResults: [], quickOpenLoading: true });
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const request = isDesktop()
        ? fsSearchFiles(workingDirectory, requestedQuery, 20, "file", controller.signal)
        : searchWorkspaceFiles(workingDirectory, requestedQuery, 20, "file", undefined, controller.signal);
      request.then((results) => {
        if (isCurrent()) {
          useAppStore.setState({ quickOpenResults: results, quickOpenLoading: false });
        }
      }).catch((error: unknown) => {
        if (!isCurrent()) return;
        setSearchError(error instanceof Error ? error.message : tr("文件搜索失败，请重试。"));
        useAppStore.setState({ quickOpenResults: [], quickOpenLoading: false });
      });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, workingDirectory, conversationId, visible, enabled]);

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

  useEffect(() => {
    resultsRef.current?.querySelector<HTMLElement>(`#qo-${activeIdx}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, results]);

  if (!visible || !enabled) return null;

  return (
    <div
      className="overlay-backdrop"
      onClick={close}
      style={{
        position: "fixed",
        inset: 0,
        background: "var(--backdrop-overlay)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        padding: "10vh 16px 16px",
        zIndex: "var(--z-modal)",
        pointerEvents: "auto",
      }}
    >
      <div
        ref={dialogRef}
        className="quick-open-surface"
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
          onChange={(e) => setQuery(e.target.value)}
          role="combobox"
          aria-label={tr("搜索文件")}
          aria-expanded={results.length > 0}
          aria-controls="quick-open-results"
          aria-activedescendant={results[activeIdx] ? `qo-${activeIdx}` : undefined}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIdx((i) => Math.max(0, Math.min(i + 1, results.length - 1)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIdx((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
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
        <div ref={resultsRef} id="quick-open-results" className="quick-open-results" role="listbox">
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
            <div className="quick-open-state" role={searchError ? "alert" : undefined}>
              {searchError || tr("未找到文件。")}
            </div>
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
              onMouseEnter={() => setActiveIdx(i)}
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
