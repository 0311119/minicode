import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { ChevronRight, LoaderCircle } from "../../lib/icons";
import { useI18n } from "../../i18n";
import { useFileChangeRevision } from "../../hooks/useFileChangeRevision";
import { fileIcon } from "../../lib/file-icons";
import { workspacePathWithin } from "../../lib/workspace-path";
import { readFileWorkspaceTree, workspaceFileAbsolutePath } from "../../protocol/file-workspace";
import { workspaceRequestPath } from "../../protocol/workspace-request-path";
import type { ConversationBrowserEntry, ConversationBrowserTree } from "../../protocol/conversation-browser";
import type { WorkspaceFileOwner } from "../../stores/types";
import { ROW_HEIGHT } from "../fileTreeTypes";

const NO_ENTRIES: ConversationBrowserEntry[] = [];

export function useConversationFilesTree({ owner, browserRoot, connected, version, activeFilePath, expandSelectedDirectory = false }: {
  owner: WorkspaceFileOwner; browserRoot: string; connected: boolean; version: number; activeFilePath?: string;
  expandSelectedDirectory?: boolean;
}) {
  const basePath = workspaceRequestPath(browserRoot, owner.browserRoot);
  const activeRelativePath = activeFilePath && workspacePathWithin(activeFilePath, browserRoot)
    ? workspaceRequestPath(activeFilePath, browserRoot).replaceAll("\\", "/") : null;
  const activePath = activeRelativePath === null ? null : basePath === "." ? activeRelativePath : `${basePath}/${activeRelativePath}`;
  const activeAncestors = useMemo(() => {
    if (!activeRelativePath) return [];
    const segments = activeRelativePath.split("/");
    return segments.slice(0, expandSelectedDirectory ? segments.length : -1).map((_, index) => {
      const path = segments.slice(0, index + 1).join("/");
      return basePath === "." ? path : `${basePath}/${path}`;
    });
  }, [activeRelativePath, basePath, expandSelectedDirectory]);
  const fileRevision = useFileChangeRevision(owner.executionCwd);
  const [directories, setDirectories] = useState<Record<string, ConversationBrowserTree>>({});
  const [expanded, setExpanded] = useState(() => new Set(activeAncestors));
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const [loading, setLoading] = useState(new Set<string>());
  const [error, setError] = useState<{ path: string; message: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(activePath);
  const controller = useRef<AbortController | null>(null);

  const loadDirectory = async (path: string, signal: AbortSignal) => {
    setLoading((current) => new Set(current).add(path));
    setError(null);
    try {
      const page = await readFileWorkspaceTree(owner, path, signal);
      if (!signal.aborted) setDirectories((current) => ({ ...current, [path]: page }));
    } catch (reason) {
      if (!signal.aborted) setError({ path, message: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      if (!signal.aborted) setLoading((current) => { const next = new Set(current); next.delete(path); return next; });
    }
  };

  useEffect(() => {
    if (!connected || !owner.browserRoot) return;
    const operation = new AbortController();
    controller.current = operation;
    void Promise.all([...new Set([basePath, ...expandedRef.current])].map((path) => loadDirectory(path, operation.signal)));
    return () => { operation.abort(); controller.current = null; };
  }, [owner.conversationId, owner.executionCwd, owner.browserRoot, owner.environmentId, basePath, connected, version, fileRevision]);

  useEffect(() => {
    if (!activePath) return;
    setSelected(activePath);
    const opening = activeAncestors.filter((path) => !expandedRef.current.has(path));
    if (opening.length) {
      setExpanded((current) => new Set([...current, ...opening]));
      const signal = controller.current?.signal;
      if (signal) for (const path of opening) if (!directories[path]) void loadDirectory(path, signal);
    }
  }, [activePath, activeAncestors]);

  const toggle = (entry: ConversationBrowserEntry) => {
    const opening = !expanded.has(entry.path);
    setExpanded((current) => { const next = new Set(current); opening ? next.add(entry.path) : next.delete(entry.path); return next; });
    if (opening && !directories[entry.path]) void loadDirectory(entry.path, controller.current!.signal);
  };

  return { basePath, activePath, fileRevision, directories, expanded, loading, error, setError, selected, setSelected, controller, loadDirectory, toggle };
}

export function ConversationFilesTreeBody({ owner, connected, tree, entries = tree.directories[tree.basePath]?.entries ?? NO_ENTRIES,
  onSelectFile, onKeepFile, onContextMenu, revealBlock = "nearest", consumeNavigation = false, autoFocus = false, preserveFolderSelection = true }: {
  owner: WorkspaceFileOwner; connected: boolean; tree: ReturnType<typeof useConversationFilesTree>; entries?: ConversationBrowserEntry[];
  onSelectFile: (entry: ConversationBrowserEntry) => void; onKeepFile?: (entry: ConversationBrowserEntry) => void;
  onContextMenu?: (entry: ConversationBrowserEntry, event: MouseEvent<HTMLElement>) => void;
  revealBlock?: ScrollLogicalPosition; consumeNavigation?: boolean; autoFocus?: boolean; preserveFolderSelection?: boolean;
}) {
  const { t } = useI18n();
  const treeRef = useRef<HTMLDivElement>(null);
  const revealedPathRef = useRef<string | null>(null);
  const focused = useRef(false);
  useEffect(() => { revealedPathRef.current = null; }, [tree.activePath]);
  useEffect(() => {
    if (!connected || !tree.activePath || revealedPathRef.current === tree.activePath) return;
    const row = treeRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (row?.dataset.browserPath !== tree.activePath) return;
    row.scrollIntoView({ block: revealBlock, inline: "nearest" });
    revealedPathRef.current = tree.activePath;
  }, [tree.activePath, connected, tree.directories, entries, tree.selected, revealBlock]);
  useEffect(() => {
    if (!autoFocus || !connected || focused.current) return;
    const row = treeRef.current!.querySelector<HTMLElement>('[aria-selected="true"]') ?? treeRef.current!.querySelector<HTMLElement>('[role="treeitem"]');
    if (row) { row.focus({ preventScroll: true }); focused.current = true; }
  }, [autoFocus, connected, tree.directories, entries]);

  const renderEntries = (values: ConversationBrowserEntry[], depth = 0): React.ReactNode => values.map((entry) => {
    const open = tree.expanded.has(entry.path);
    const select = () => { if (!entry.is_dir || preserveFolderSelection) tree.setSelected(entry.path); entry.is_dir ? tree.toggle(entry) : onSelectFile(entry); };
    return <div key={entry.path}>
      <div role="treeitem" tabIndex={connected ? 0 : -1} aria-level={depth + 1} aria-expanded={entry.is_dir ? open : undefined}
        aria-selected={tree.selected === entry.path} aria-disabled={!connected} className="tree-node-hover" data-browser-path={entry.path}
        title={workspaceFileAbsolutePath(owner, entry.path)} onClick={() => { if (connected) select(); }}
        onDoubleClick={onKeepFile ? () => { if (connected && !entry.is_dir) onKeepFile(entry); } : undefined}
        onKeyDown={(event) => {
          if (!connected) return;
          if (["Enter", " "].includes(event.key)) { event.preventDefault(); if (consumeNavigation) event.stopPropagation(); select(); return; }
          if (!consumeNavigation) {
            if (entry.is_dir && (event.key === "ArrowRight" && !open || event.key === "ArrowLeft" && open)) { event.preventDefault(); tree.toggle(entry); }
            return;
          }
          if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          const rows = Array.from(treeRef.current!.querySelectorAll<HTMLElement>('[role="treeitem"]'));
          const index = rows.indexOf(event.currentTarget);
          if (event.key === "ArrowRight") {
            if (entry.is_dir && !open) tree.toggle(entry);
            else if (entry.is_dir && rows[index + 1]?.getAttribute("aria-level") === String(depth + 2)) rows[index + 1].focus();
          } else if (event.key === "ArrowLeft") {
            if (entry.is_dir && open) tree.toggle(entry);
            else rows.slice(0, index).reverse().find(row => row.getAttribute("aria-level") === String(depth))?.focus();
          } else {
            const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
              : Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
            rows[next]?.focus();
          }
        }}
        onContextMenu={onContextMenu ? event => { event.preventDefault(); if (connected) onContextMenu(entry, event); } : undefined}
        style={{ display: "flex", alignItems: "center", gap: 6, height: ROW_HEIGHT.compact, margin: "1px 7px", padding: "0 8px", paddingLeft: 8 + depth * 15,
          cursor: "pointer", color: "var(--text-primary)", background: tree.selected === entry.path ? "var(--surface-active)" : "transparent", borderRadius: 8 }}>
        {entry.is_dir
          ? <ChevronRight size={14} aria-hidden="true" style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform var(--transition-fast)" }} />
          : <span aria-hidden="true">{fileIcon(entry.name, { size: 18 })}</span>}
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-ui)", fontSize: "var(--text-sm)", lineHeight: "20px" }}>{entry.name}</span>
        {tree.loading.has(entry.path) && <LoaderCircle size={14} className="animate-spin" aria-label={t("正在加载 {v0}", { v0: entry.name })} />}
      </div>
      {entry.is_dir && open && <div role="group">{renderEntries(tree.directories[entry.path]?.entries ?? NO_ENTRIES, depth + 1)}</div>}
    </div>;
  });
  return <div ref={treeRef} role="tree" aria-label={t("文件")} tabIndex={consumeNavigation ? -1 : undefined}>{renderEntries(entries)}</div>;
}
