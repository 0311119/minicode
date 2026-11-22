import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ChevronDown } from "../../lib/icons";
import { DiffFileChevron, DiffResourceIcon, DiffUndoIcon } from "../../lib/output-file-source-icons";
import { DiffHoverPreview } from "./DiffHoverPreview";
import type { DiffCellState, DiffFileChange } from "./cellTypes";
import { diffCellTitle, diffFileChangeType } from "./diffCellLabels";
import { useAppStore } from "../../stores";
import { useI18n } from "../../i18n";
import { basename } from "../../lib/workspace-display";
import { workspaceRelativeDiffPath } from "../diffPaths";
import { initialDiffReviewPatch } from "../diffReviewState";
import { commandResultSucceeded, sendClientCommandAwaitResult } from "../../protocol/ws-outbox";
import { pushToast } from "../../overlays/ToastContainer";
import { showConfirm } from "../../overlays/DialogService";
import { normalizeWorkspaceRoot, workspaceRootsEqual } from "../../lib/workspace-path";
import "./cells.css";
import "./DiffCell.css";
import { useTranscriptReadingPreference } from "../transcriptReadingState";
import { loadMessageTurnDiff } from "../loadMessageTurnDiff";
import { summarizeTurnDiff } from "../../lib/turn-diff";
import { InlineDiff } from "../diff/InlineDiff";
import { openWorkspaceFilePreview } from "../openAttachmentPreview";

export function DiffCell({ cell, showActions = true, allowRevert = true, conversationId, workspaceRoot }: { cell: DiffCellState; showActions?: boolean; allowRevert?: boolean; conversationId?: string; workspaceRoot?: string }) {
  const { t: tr, locale } = useI18n();
  const [showAllFiles, setShowAllFiles, userChangedFiles] = useTranscriptReadingPreference(`diff-files:${cell.id}`, false);
  const [reverting, setReverting] = useState(false);
  const [reverted, setReverted] = useState(false);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState("");
  const diffRequest = useRef<AbortController | null>(null);
  const activeWorkspace = useAppStore((state) => state.workingDirectory);
  const activeConversationId = useAppStore((state) => state.conversationId);
  const workingDirectory = workspaceRoot ?? activeWorkspace;
  const ownerConversationId = conversationId ?? activeConversationId;
  const visibleScope = useRef({ id: cell.id, conversationId: ownerConversationId, workspaceRoot: workingDirectory });
  visibleScope.current = { id: cell.id, conversationId: ownerConversationId, workspaceRoot: workingDirectory };
  useEffect(() => {
    setReverting(false);
    setReverted(false);
    setLoadingDiff(false);
    setDiffError("");
    return () => { diffRequest.current?.abort(); diffRequest.current = null; };
  }, [cell.id, ownerConversationId, activeConversationId, normalizeWorkspaceRoot(workingDirectory)]);
  const files = useMemo(() => cell.files.map((file) => ({
    ...file,
    path: workspaceRelativeDiffPath(file.path, workingDirectory) || file.path,
    oldPath: file.oldPath
      ? workspaceRelativeDiffPath(file.oldPath, workingDirectory) || file.oldPath
      : undefined,
  })), [cell.files, workingDirectory]);
  const title = cell.historical || cell.source === "workspace_snapshot"
    ? `${diffCellTitle(cell)} ${cell.files.length} 个文件`
    : files.length === 1
      ? tr("已编辑 {filename}", { filename: basename(files[0].path) })
      : tr("已编辑 {count} 个文件", { count: files.length.toLocaleString(locale) });
  const visibleFiles = showAllFiles ? files : files.slice(0, 3);
  const hiddenFileCount = Math.max(0, files.length - visibleFiles.length);
  const canRevert = !cell.deferredDiff && !cell.truncated && cell.source !== "workspace_snapshot"
    && files.length > 0 && files.every((file) => file.patch && !file.isTruncated);

  const showDiffReview = (reviewFiles: DiffFileChange[], path?: string, truncated = cell.truncated) => {
    const reviewableFiles = reviewFiles.filter((file) => Boolean(file.patch));
    if (reviewableFiles.length === 0) return;
    const selectedPath = path ?? reviewableFiles[0].path;
    useAppStore.setState({ gitReviewRequest: null });
    useAppStore.getState().setDiffReviewState({
      requestId: `diff-cell-${cell.id}`,
      conversationId: ownerConversationId ?? undefined,
      workspaceRoot: workingDirectory,
      turnId: cell.deferredDiff?.turnId,
      messageId: cell.deferredDiff?.messageId,
      toolName: cell.source === "workspace_snapshot" ? "工作区比较" : "助手修改",
      truncated,
      diff: initialDiffReviewPatch(reviewableFiles.map((file) => ({
        path: file.path,
        patch: file.patch ?? "",
        additions: file.additions,
        deletions: file.deletions,
      })), selectedPath),
      files: reviewableFiles.map((file) => ({
        path: file.path,
        patch: file.patch ?? "",
        additions: file.additions,
        deletions: file.deletions,
      })),
      selectedPath,
      status: "viewing",
      mode: "view",
      fileDecisions: {},
      lineComments: [],
    });
    useAppStore.getState().setRightStackTab("diff");
  };

  const loadDiffFiles = async () => {
    if (!cell.deferredDiff) return;
    if (diffRequest.current) return;
    const request = new AbortController();
    diffRequest.current = request;
    setLoadingDiff(true);
    setDiffError("");
    try {
      const loaded = await loadMessageTurnDiff(cell.deferredDiff, request.signal);
      if (!loaded || request.signal.aborted) return;
      const summary = summarizeTurnDiff(loaded);
      if (!summary) throw new Error("这一轮没有可用的历史差异");
      return { files: summary.files.map((file) => ({ ...file,
        path: workspaceRelativeDiffPath(file.path, workingDirectory) || file.path,
        isTruncated: loaded.truncated,
      })), truncated: loaded.truncated };
    } catch (error) {
      if (request.signal.aborted) return;
      const message = error instanceof Error ? error.message : "无法加载历史差异";
      setDiffError(message);
      pushToast(message, "error");
    } finally {
      if (diffRequest.current === request) { diffRequest.current = null; setLoadingDiff(false); }
    }
  };

  const openDiffReview = async (path?: string) => {
    if (!cell.deferredDiff) { showDiffReview(files, path); return; }
    const loaded = await loadDiffFiles();
    if (loaded) showDiffReview(loaded.files, path, loaded.truncated);
  };

  const openDiffFile = (path: string, event: { ctrlKey?: boolean; metaKey?: boolean }) => {
    if (event.ctrlKey || event.metaKey) {
      openWorkspaceFilePreview({ path, workspaceRoot: workingDirectory, conversationId: ownerConversationId ?? null, isPreview: false });
      return;
    }
    void openDiffReview(path);
  };

  const revertDiffFiles = async () => {
    const isSameCell = () => {
      const scope = visibleScope.current;
      return scope.id === cell.id && scope.conversationId === ownerConversationId
        && workspaceRootsEqual(scope.workspaceRoot, workingDirectory);
    };
    const isCurrent = () => {
      const state = useAppStore.getState();
      return isSameCell() && state.conversationId === ownerConversationId
        && workspaceRootsEqual(state.workingDirectory, workingDirectory);
    };
    if (!canRevert || reverting || reverted || !isCurrent()) return;
    const patch = files.map((file) => file.patch).join("\n");
    const ownerTitle = useAppStore.getState().conversations.find((conversation) => conversation.id === ownerConversationId)?.title || "原任务";
    setReverting(true);
    try {
      const confirmed = await showConfirm({
        title: "撤销更改",
        message: `撤销 ${ownerTitle} 中显示的 ${files.length} 个文件更改？\n工作区：${workingDirectory}`,
        confirmLabel: "撤销",
        cancelLabel: "取消",
        danger: true,
      });
      if (!confirmed) return;
      if (!isCurrent()) {
        pushToast(`任务或工作区已切换，未撤销 ${ownerTitle} 中的更改。返回原任务后重试。`, "info", 5000);
        return;
      }
      const result = await sendClientCommandAwaitResult({
        type: "diff.git_revert_patch",
        conversation_id: ownerConversationId,
        workspace_root: workingDirectory,
        patch,
        confirmed: true,
      }, "diff.git_revert_patch");
      if (!commandResultSucceeded(result)) throw new Error(result.message || "撤销更改失败");
      if (isSameCell()) setReverted(true);
      if (isCurrent()) useAppStore.getState().requestGitChanges();
      pushToast(`${ownerTitle} 中的更改已撤销。`, "success", 3000);
    } catch (error) {
      pushToast(`${ownerTitle} 撤销失败：${error instanceof Error ? error.message : "撤销更改失败"}`, "error", 5000);
    } finally {
      if (isSameCell()) setReverting(false);
    }
  };

  return (
    <div className="diff-cell">
      <div className="diff-cell-header-row">
        {showActions && <button type="button" className="diff-cell-header-review-hit" aria-label="查看这一轮的变更"
          onClick={() => void openDiffReview()}
          disabled={loadingDiff || (!cell.deferredDiff && !files.some(file => Boolean(file.patch)))} />}
        <div className="diff-cell-header-button diff-cell-header-static">
          <span className="diff-cell-icon-tile" aria-hidden="true"><DiffResourceIcon size={24} /></span>
          <span className="diff-cell-heading">
            <span className="diff-cell-title" title={cell.historical ? "后续操作可能改变文件；这里展示编辑完成时的记录。" : undefined}>{title}</span>
            <span className="diff-cell-stats diff-cell-header-stats diff-cell-header-default-subtitle">
              <span className="diff-cell-added">+{cell.summary.added.toLocaleString(locale)}</span>
              <span className="diff-cell-removed">-{cell.summary.deleted.toLocaleString(locale)}</span>
            </span>
            {showActions && <span className="diff-cell-header-hover-subtitle">查看变更</span>}
          </span>
        </div>
        {showActions && !cell.historical && (
          <div className="diff-cell-header-actions">
            {allowRevert && activeConversationId === ownerConversationId && workspaceRootsEqual(activeWorkspace, workingDirectory) && <button
              type="button"
              className="diff-cell-action-button diff-cell-action-button-danger"
              onClick={() => void revertDiffFiles()}
              disabled={!canRevert || reverting || reverted}
              title="撤销这些更改"
            >
              <span>{reverted ? "已撤销" : reverting ? "正在撤销" : "撤销"}</span>
              <DiffUndoIcon size={16} aria-hidden="true" />
            </button>}
            <button
              type="button"
              className="diff-cell-action-button diff-cell-action-button-accent"
              onClick={() => void openDiffReview()}
              disabled={loadingDiff || (!cell.deferredDiff && !files.some((file) => Boolean(file.patch)))}
              title="在审核面板查看更改"
            >
              <span>{loadingDiff ? "正在加载差异…" : "查看变更"}</span>
            </button>
          </div>
        )}
      </div>
      {cell.truncated && <span className="diff-cell-history-note">不完整历史Diff：保存的差异已截断，无法撤销。</span>}
      {diffError && <span className="diff-cell-history-error" role="alert">{diffError}</span>}
      <div className="diff-cell-files">
        {visibleFiles.map((file, index) => <DiffFileSection key={`${ownerConversationId}:${cell.id}:${file.path || index}`} file={file} disabled={loadingDiff}
          readingKey={`diff-file:${cell.id}:${file.path || index}`}
          onLoad={cell.deferredDiff ? () => void loadDiffFiles() : undefined}
          onOpen={showActions && (file.patch || cell.deferredDiff) ? event => openDiffFile(file.path, event) : undefined} />)}
      </div>
      {files.length > 3 && (
        <button
          type="button"
          className="diff-cell-more-files"
          aria-expanded={showAllFiles}
          onClick={() => { userChangedFiles.current = true; setShowAllFiles((value) => !value); }}
        >
          <span>{showAllFiles ? "收起文件列表" : `再显示 ${hiddenFileCount} 个文件`}</span>
          <DiffFileChevron size={16} className="diff-cell-more-chevron" data-expanded={showAllFiles} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function DiffFileSection({ file, onOpen, onLoad, disabled, readingKey }: {
  file: DiffFileChange; onOpen?: (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void; onLoad?: () => void; disabled?: boolean; readingKey: string;
}) {
  const { locale } = useI18n();
  const bodyId = useId();
  const [expanded, setExpanded, userChanged] = useTranscriptReadingPreference(readingKey, false);
  const changeType = diffFileChangeType(file);
  const displayPath = changeType === "renamed" && file.oldPath
    ? `${file.oldPath.split(/[\\/]/).pop()} → ${file.path.split(/[\\/]/).pop()}`
    : file.path;
  return <section className="diff-file-section">
    <DiffHoverPreview file={file} displayPath={displayPath} disabled={disabled} onOpen={onOpen} readingKey={readingKey}>
    <div className="diff-file-section-header" onClick={event => {
      if (!(event.target as Element).closest("button")) onOpen?.(event);
    }}>
      <span className="diff-file-path-controls">
      {onOpen
        ? <button type="button" className="diff-cell-file-path" title={file.path} aria-label={displayPath} onClick={onOpen} disabled={disabled}><DiffFilePath path={displayPath} /></button>
        : <span className="diff-cell-file-path" title={file.path}><DiffFilePath path={displayPath} /></span>}
      {(file.patch || onLoad) && <button type="button" className="diff-file-toggle"
        aria-label={`${expanded ? "收起" : "展开"} ${displayPath} 的差异`} aria-expanded={expanded} aria-controls={bodyId}
        disabled={disabled && !expanded}
        onClick={() => {
          userChanged.current = true;
          setExpanded(value => !value);
          if (!expanded && !file.patch) onLoad?.();
        }}>
        <ChevronDown size={14} className="diff-file-disclosure" data-expanded={expanded} aria-hidden="true" />
      </button>}
      </span>
      <span className="diff-cell-stats"><span className="diff-cell-added">+{file.additions.toLocaleString(locale)}</span><span className="diff-cell-removed">-{file.deletions.toLocaleString(locale)}</span></span>
    </div>
    </DiffHoverPreview>
    {expanded && <div className="diff-file-section-body" id={bodyId} aria-busy={disabled && !file.patch}>
      {file.patch && <InlineDiff patch={file.patch} filePath={file.path} readingKey={`${readingKey}:patch`} />}
    </div>}
  </section>;
}

function DiffFilePath({ path }: { path: string }) {
  const normalized = path.replace(/\\/g, "/");
  const separator = normalized.lastIndexOf("/");
  if (separator < 0) return <span className="diff-cell-file-name">{path}</span>;
  const directory = separator >= 0 ? normalized.slice(0, separator + 1) : "";
  const filename = separator >= 0 ? normalized.slice(separator + 1) : normalized;
  return <><span className="diff-cell-sr-only">{path}</span><span className="diff-cell-file-path-visual" aria-hidden="true">
    {directory && <span className="diff-cell-file-dir">{directory}</span>}<span className="diff-cell-file-name">{filename}</span>
  </span></>;
}
