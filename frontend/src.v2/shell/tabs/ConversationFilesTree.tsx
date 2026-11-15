import { useEffect, useState } from "react";
import { ChevronDown, LoaderCircle, FileDiff, Search } from "../../lib/icons";
import { ContextMenu } from "../../components/ContextMenu";
import { uploadComposerFiles } from "../../composer/uploads";
import { useDesktopPreferences } from "../../hooks/useDesktopPreferences";
import { useDesktopPreferenceTargets } from "../../hooks/useDesktopPreferenceTargets";
import { desktop, pickWorkspaceDirectory, type FileOpenTargetId } from "../../desktop/runtime";
import { FileOpenTargetIcon } from "../../components/FileOpenTargetIcon";
import { isNativeExternalFile, preferredFileTargetForWorkspace } from "../../lib/open-preferred-target";
import { useI18n } from "../../i18n";
import { copyText } from "../../lib/clipboard";
import { folderIcon } from "../../lib/file-icons";
import { workspacePathWithin, workspaceRootsEqual } from "../../lib/workspace-path";
import { isTextMediaType } from "../../lib/media-types";
import { saveBlobFile } from "../../lib/save-blob";
import { pushToast } from "../../overlays/ToastContainer";
import {
  type ConversationBrowserEntry,
} from "../../protocol/conversation-browser";
import { readFileWorkspaceBranches, readFileWorkspaceOriginal, searchFileWorkspace, workspaceFileAbsolutePath, type FileWorkspaceBranches } from "../../protocol/file-workspace";
import type { WorkspaceFileOwner } from "../../stores/types";
import { openWorkspaceSourceFile } from "../../workspace/openWorkspaceFolder";
import { useAppStore } from "../../stores";
import { ConversationFilesTreeBody, useConversationFilesTree } from "./ConversationFilesTreeBody";
import "./ConversationFilesTree.css";

export function ConversationFilesTree({ owner, browserRoot, connected, version, onRootChange, comparison, comparisonBase, rootSelected = false, activeFilePath }: {
  owner: WorkspaceFileOwner; browserRoot: string; connected: boolean; version: number; onRootChange?: (path: string) => void;
  comparison?: FileWorkspaceBranches | null; comparisonBase?: string; rootSelected?: boolean; activeFilePath?: string;
}) {
  const { t } = useI18n();
  const { preferences } = useDesktopPreferences();
  const tree = useConversationFilesTree({ owner, browserRoot, connected, version, activeFilePath });
  const { basePath, fileRevision, directories, loading, error, setError, loadDirectory, controller, toggle } = tree;
  const [menu, setMenu] = useState<{ entry: ConversationBrowserEntry; x: number; y: number } | null>(null);
  const { targets: openTargets } = useDesktopPreferenceTargets(Boolean(menu));
  const [filter, setFilter] = useState("");
  const [matches, setMatches] = useState<ConversationBrowserEntry[]>([]);
  const [filtering, setFiltering] = useState(false);
  const [rootMenu, setRootMenu] = useState<{ x: number; y: number } | null>(null);
  const [ownComparison, setOwnComparison] = useState<FileWorkspaceBranches | null>(null);
  const git = comparison === undefined ? ownComparison : comparison;
  const comparisonOwner = workspacePathWithin(browserRoot, owner.executionCwd) ? owner
    : { ...owner, conversationId: null, executionCwd: browserRoot, browserRoot };
  const projects = useAppStore(state => state.conversations);
  const conversation = projects.find(value => value.id === owner.conversationId);
  const browsesTaskCollection = Boolean(!rootSelected && conversation?.projectlessBrowserRoot
    && workspaceRootsEqual(owner.browserRoot, conversation.projectlessBrowserRoot)
    && workspaceRootsEqual(browserRoot, owner.browserRoot)
    && !workspaceRootsEqual(browserRoot, owner.executionCwd) && workspacePathWithin(owner.executionCwd, browserRoot));
  const projectRoots = [...new Set(projects.map(value => value.executionCwd || value.worktreePath || value.workspaceRoot).filter((value): value is string => Boolean(value)))];

  useEffect(() => { if (!connected || !owner.browserRoot) setMenu(null); }, [connected, owner.browserRoot]);

  useEffect(() => {
    if (!filter.trim() || !connected || !owner.browserRoot) { setMatches([]); setFiltering(false); return; }
    const operation = new AbortController();
    setFiltering(true);
    setError(null);
    void searchFileWorkspace(owner, filter.trim(), operation.signal).then(page => {
      if (operation.signal.aborted) return;
      const prefix = basePath === "." ? "" : `${basePath.replace(/\/$/, "")}/`;
      setMatches(page.results.filter(value => !prefix || value.path.startsWith(prefix)).map(value => ({
        name: value.path, path: value.path, is_dir: Boolean(value.is_dir), size_bytes: null, modified_at: "", has_children: false,
      })));
    }).catch(reason => { if (!operation.signal.aborted) setError({ path: basePath, message: reason instanceof Error ? reason.message : String(reason) }); })
      .finally(() => { if (!operation.signal.aborted) setFiltering(false); });
    return () => operation.abort();
  }, [filter, connected, owner.conversationId, owner.executionCwd, owner.browserRoot, basePath, version, fileRevision]);
  useEffect(() => {
    if (!connected || !owner.browserRoot || comparison !== undefined) return;
    // The shared task browser root is a filesystem namespace, not this
    // conversation's execution/Git workspace. Explicit repository roots
    // continue through their own comparison owner below.
    if (browsesTaskCollection) { setOwnComparison(null); return; }
    const operation = new AbortController();
    void readFileWorkspaceBranches(comparisonOwner, operation.signal, undefined, browserRoot).then(value => { if (!operation.signal.aborted) setOwnComparison(value); })
      .catch(reason => { if (!operation.signal.aborted) setError({ path: basePath, message: reason instanceof Error ? reason.message : String(reason) }); });
    return () => operation.abort();
  }, [owner.conversationId, owner.executionCwd, owner.browserRoot, browserRoot, browsesTaskCollection, connected, version, comparison]);

  const preferredTarget = preferences ? preferredFileTargetForWorkspace(preferences, owner.executionCwd) : "minicode";
  const fileTarget = (entry: ConversationBrowserEntry) => preferredTarget !== "minicode" && isNativeExternalFile(entry.path) ? "system" : preferredTarget;
  const absolutePath = (entry: ConversationBrowserEntry) => workspaceFileAbsolutePath(owner, entry.path);
  const ownerIsCurrent = () => {
    const state = useAppStore.getState();
    const conversation = state.conversations.find((item) => item.id === owner.conversationId);
    return !state.pendingConversationSwitchId && (!owner.conversationId || state.conversationId === owner.conversationId
      && workspaceRootsEqual(conversation?.executionCwd || conversation?.worktreePath || conversation?.workspaceRoot, owner.executionCwd));
  };
  // Single click browses in the scope's transient tab; double click keeps the file as its own tab.
  const openFile = (entry: ConversationBrowserEntry, keep = false) =>
    useAppStore.getState().openWorkspaceFileTab(owner, entry.path, entry.name.split("/").at(-1), undefined, { transient: !keep });
  const runFileAction = async (entry: ConversationBrowserEntry, action: "open-in" | "save" | "attach", targetId?: FileOpenTargetId) => {
    const signal = controller.current!.signal;
    try {
      if (action === "open-in") {
        const fullPath = absolutePath(entry);
        const openInApp = () => {
          if (!ownerIsCurrent()) return;
          const state = useAppStore.getState();
          if (workspaceRootsEqual(state.workingDirectory, owner.executionCwd) && workspacePathWithin(fullPath, owner.executionCwd) && isTextMediaType("", entry.name)) {
            openWorkspaceSourceFile(fullPath, owner.executionCwd);
          } else openFile(entry);
        };
        if (!ownerIsCurrent()) return;
        if (!desktop() || (targetId ?? fileTarget(entry)) === "minicode") openInApp();
        else {
          const result = await desktop()!.openPreferredPath(fullPath, undefined, { workspaceRoot: owner.executionCwd, ...(targetId ? { targetId } : {}) });
          if (result.openInEditor) openInApp();
        }
        return;
      }
      const blob = await readFileWorkspaceOriginal(owner, entry.path, signal);
      if (!ownerIsCurrent()) return;
      if (action === "attach") {
        uploadComposerFiles([new File([blob], entry.name, { type: blob.type })]);
        return;
      }
      await saveBlobFile(blob, entry.name);
    } catch (reason) {
      if (!signal.aborted) pushToast(reason instanceof Error ? reason.message : String(reason), "error");
    }
  };

  return <section aria-label={t("文件资源管理器")}>
    <button type="button" className="mc-file-tree-root" title={browserRoot} aria-label={t("选择文件树根目录")} aria-haspopup="menu" aria-expanded={Boolean(rootMenu)} onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect(); setRootMenu({ x: rect.left, y: rect.bottom + 4 });
    }}>{folderIcon(true, 18)}<span>{browserRoot.split(/[\\/]/).filter(Boolean).at(-1) || t("选择文件夹")}</span><ChevronDown size={14} /></button>
    <label className="mc-file-tree-filter"><Search size={14} /><input aria-label={t("筛选文件")} placeholder={t("筛选文件…")} value={filter} onChange={event => setFilter(event.target.value)} /></label>
    {git?.is_git_repo && <button type="button" className="mc-file-tree-all-changes" onClick={() => {
      const baseBranch = comparisonBase || git.default_base_branch || undefined;
      const state = useAppStore.getState();
      state.openGitReview({ path: "", section: "working", workspaceRoot: browserRoot, conversationId: state.conversationId,
        source: baseBranch && baseBranch !== "HEAD" ? "branch" : "uncommitted", baseBranch, fileOwner: comparisonOwner });
    }}><FileDiff size={16} />{t("全部更改")}</button>}
    {(filtering || loading.has(basePath) && !directories[basePath]) && <div role="status" aria-label={t("正在加载文件…")}><LoaderCircle size={16} className="animate-spin" /></div>}
    <ConversationFilesTreeBody owner={owner} connected={connected} tree={tree} entries={filter.trim() ? matches : directories[basePath]?.entries}
      onSelectFile={entry => openFile(entry)} onKeepFile={entry => openFile(entry, true)}
      onContextMenu={(entry, event) => setMenu({ entry, x: event.clientX, y: event.clientY })} />
    {!filtering && (filter.trim() ? matches.length === 0 : directories[basePath]?.entries.length === 0) && <p style={{ margin: "4px 14px", color: "var(--text-muted)", fontSize: "var(--text-xs)" }}>{t("未找到文件。")}</p>}
    {rootMenu && <ContextMenu ariaLabel={t("选择文件树根目录")} position={rootMenu} onClose={() => setRootMenu(null)} items={[
      ...[...new Set([owner.browserRoot, browserRoot, ...projectRoots, ...(directories["."]?.entries ?? []).filter(entry => entry.is_dir).map(absolutePath)])].filter(Boolean).map(path => ({
        label: path.split(/[\\/]/).filter(Boolean).at(-1)!, checked: workspaceRootsEqual(path, browserRoot), checkType: "radio" as const, onClick: () => onRootChange?.(path),
      })),
      { label: t("选择文件夹…"), onClick: () => { void pickWorkspaceDirectory().then(path => { if (path) onRootChange?.(path); }); } },
    ]} />}
    {error && <div role="alert" style={{ margin: "4px 14px", color: "var(--text-secondary)", fontSize: "var(--text-xs)" }}>{error.message}
      <button type="button" className="btn-ghost" disabled={!connected} onClick={() => void loadDirectory(error.path, controller.current!.signal)}>{t("重试")}</button></div>}
    {menu && <ContextMenu position={{ x: menu.x, y: menu.y }} onClose={() => setMenu(null)} items={[
      { label: t("打开"), onClick: () => { menu.entry.is_dir ? toggle(menu.entry) : openFile(menu.entry); } },
      ...(!menu.entry.is_dir ? [{ label: t("在 {v0} 中打开", { v0: fileTarget(menu.entry) === "system" ? t("默认应用") : openTargets?.fileOpenTargets.find(target => target.id === fileTarget(menu.entry))?.label ?? "MiniCode" }), onClick: () => void runFileAction(menu.entry, "open-in") },
        ...(openTargets?.fileOpenTargets.some(target => !target.hidden) ? [{ label: t("文件打开方式"), submenu: openTargets.fileOpenTargets.filter(target => isNativeExternalFile(menu.entry.path) ? target.id === "system" || target.kind === "fileManager" : !target.hidden).map(target => ({
          label: target.label, icon: <FileOpenTargetIcon target={target} />, onClick: () => void runFileAction(menu.entry, "open-in", target.id),
        })) }] : []),
        { separator: true, label: "" },
        { label: t("另存为…"), onClick: () => void runFileAction(menu.entry, "save") }] : []),
      { label: t("复制路径"), onClick: () => void copyText(absolutePath(menu.entry), t("路径")) },
      ...(!menu.entry.is_dir ? [{ label: t("添加到聊天"), onClick: () => void runFileAction(menu.entry, "attach") }] : []),
    ]} />}
  </section>;
}
