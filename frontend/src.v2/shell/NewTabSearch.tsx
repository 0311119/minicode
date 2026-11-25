import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { Search, Globe2, LoaderCircle } from "../lib/icons";
import { FileTreeIcon } from "../lib/file-tree-icons";
import { normalizeBrowserInput, parseHttpUrl, parseLocalFileUrl } from "../lib/network-target";
import { workspaceRootsEqual } from "../lib/workspace-path";
import { useAppStore } from "../stores";
import { fsSearchFiles, isDesktop } from "../desktop/runtime";
import { searchWorkspaceFiles } from "../protocol/workspace";
import { capabilityFeatureEnabled } from "../protocol/capabilities";

export interface NewTabSearchFile { path: string; name: string }

/** Codex's new-tab address field uses the workspace file and browser owners. */
export function NewTabSearch({ active, onOpenFile, onOpenUrl }: {
  active: boolean;
  onOpenFile: (file: NewTabSearchFile) => void;
  onOpenUrl: (url: string) => void;
}) {
  const { t } = useI18n();
  const workspaceRoot = useAppStore(state => state.workingDirectory);
  const conversationId = useAppStore(state => state.conversationId);
  const pendingOwner = useAppStore(state => state.pendingConversationSwitchId);
  const editorTabs = useAppStore(state => state.editorTabs);
  const filesEnabled = useAppStore(state => capabilityFeatureEnabled(state.runtimeCapabilities, "global_search", true));
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [selection, setSelection] = useState(0);
  const [response, setResponse] = useState<{ query: string; workspaceRoot: string; conversationId: string | null; files: NewTabSearchFile[] }>({ query: "", workspaceRoot: "", conversationId: null, files: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const requestedQuery = query.trim();
  const explicitUrl = parseHttpUrl(requestedQuery) ?? parseLocalFileUrl(requestedQuery);
  const normalizedUrl = normalizeBrowserInput(requestedQuery);
  const url = explicitUrl ?? (!normalizedUrl.startsWith("https://www.bing.com/search?q=") ? parseHttpUrl(normalizedUrl) : null);
  const files = requestedQuery ? response.query === requestedQuery && response.conversationId === conversationId
    && workspaceRootsEqual(response.workspaceRoot, workspaceRoot) ? response.files : []
    : [...editorTabs].sort((left, right) => (right.lastActivated ?? 0) - (left.lastActivated ?? 0))
      .slice(0, 8).map(tab => ({ path: tab.path, name: tab.path.split(/[\\/]/).pop() || tab.path }));
  const suggestions = [...files.map(file => ({ id: file.path, file, url: undefined as string | undefined })),
    ...(url ? [{ id: url.href, file: undefined, url: url.href }] : [])];
  if (explicitUrl && suggestions.length > 1) suggestions.unshift(suggestions.pop()!);
  const expanded = active && focused && !pendingOwner && (suggestions.length > 0 || loading || Boolean(error));
  const ownsSearch = () => {
    const state = useAppStore.getState();
    return active && !state.pendingConversationSwitchId && state.conversationId === conversationId
      && workspaceRootsEqual(state.workingDirectory, workspaceRoot);
  };
  useEffect(() => {
    setQuery(""); setFocused(false); setSelection(0); setError("");
  }, [workspaceRoot, conversationId, pendingOwner]);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setSelection(0); setError(""); setLoading(false);
    if (!active || !focused || pendingOwner || !filesEnabled || !requestedQuery || !workspaceRoot || explicitUrl) return;
    setLoading(true);
    const timer = window.setTimeout(() => {
      const request = isDesktop()
        ? fsSearchFiles(workspaceRoot, requestedQuery, 8, "file", controller.signal)
        : searchWorkspaceFiles(workspaceRoot, requestedQuery, 8, "file", undefined, controller.signal);
      request.then(files => {
        if (!cancelled && ownsSearch()) { setResponse({ query: requestedQuery, workspaceRoot, conversationId, files }); setLoading(false); }
      }).catch(reason => {
        if (!cancelled && ownsSearch()) {
          setError(reason instanceof Error ? reason.message : t("文件搜索失败，请重试。")); setLoading(false);
        }
      });
    }, 150);
    return () => { cancelled = true; window.clearTimeout(timer); controller.abort(); };
  }, [active, focused, pendingOwner, filesEnabled, requestedQuery, workspaceRoot, conversationId, Boolean(explicitUrl), t]);
  const accept = (index: number) => {
    const suggestion = suggestions[index];
    if (!suggestion || !ownsSearch()) return;
    setFocused(false);
    if (suggestion.file) onOpenFile(suggestion.file); else if (suggestion.url) onOpenUrl(suggestion.url);
  };
  const searchPlaceholder = t("搜索文件或输入网址");
  return <div className="mc-new-tab-search" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  }}>
    <div className="mc-new-tab-search-field" data-editing={focused || undefined}>
      <Search size={16} aria-hidden="true" />
      <input ref={input} type="text" role="combobox" autoComplete="off" spellCheck={false}
        aria-label={searchPlaceholder} placeholder={searchPlaceholder}
        aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
        aria-activedescendant={expanded && suggestions[selection] ? `${listId}-${selection}` : undefined}
        value={query} onFocus={() => setFocused(true)} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setFocused(false); input.current?.blur(); }
          else if (event.key === "Enter") { event.preventDefault(); accept(selection); }
          else if (expanded && suggestions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault(); setSelection(current => (current + (event.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
          }
        }} />
    </div>
    {expanded && <div id={listId} role="listbox" className="mc-new-tab-search-results" aria-label={t("文件")}>
      {suggestions.map((suggestion, index) => <button key={suggestion.id} id={`${listId}-${index}`} type="button"
        role="option" aria-selected={selection === index} onMouseDown={event => event.preventDefault()}
        onPointerMove={() => setSelection(index)} onClick={() => accept(index)}>
        {suggestion.file ? <FileTreeIcon name={suggestion.file.name} size={16} /> : <Globe2 size={16} />}
        <span>{suggestion.file?.name ?? suggestion.url}</span>
      </button>)}
      {loading && <span className="mc-new-tab-search-status" role="status"><LoaderCircle size={16} className="animate-spin" /></span>}
      {error && <span className="mc-new-tab-search-status" role="alert">{error}</span>}
    </div>}
  </div>;
}
