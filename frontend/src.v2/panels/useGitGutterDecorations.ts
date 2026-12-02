/**
 * Live Git HEAD gutter decorations for the Monaco code editor.
 *
 * Fetches the HEAD baseline via /api/workspace/git/file and paints thin line
 * margin bars (add/modify/delete) without touching glyphMarginClassName so
 * agent-edit review glyphs coexist cleanly.
 */
import { useCallback, useEffect, useState } from "react";
import { apiBase, authHeaders, fetchWithTimeout } from "../protocol/api";
import { appendWorkspaceOwner, type WorkspaceRequestOwner } from "../protocol/workspace-owner";
import { normalizeWorkspacePath, workspacePathWithin } from "../lib/workspace-path";
import { isDesktop, registeredSettingsEditorOwner } from "../desktop/runtime";

export type GitGutterChangeKind = "add" | "modify" | "delete";

export interface GitGutterLineChange {
  startLine: number;
  endLine: number;
  kind: GitGutterChangeKind;
  originalLines: string[];
  modifiedLines: string[];
  originalStartLine: number;
  originalEndLine: number;
  /** Number of unchanged lines preceding a delete anchor (0 when deleted at top of file). */
  insertAfterLine?: number;
}

const MAX_LINES_FOR_GUTTER_DIFF = 4000;
const MAX_LCS_CELLS = 250_000;

export function toWorkspaceRelativePath(path: string, workingDirectory: string): string | null {
  if (!path || !workingDirectory || registeredSettingsEditorOwner(path, workingDirectory)) return null;
  const normalizedPath = normalizeWorkspacePath(path);
  const normalizedRoot = normalizeWorkspacePath(workingDirectory).replace(/\/+$/, "");
  if (!normalizedRoot) return null;
  const isAbsolute = normalizedPath.startsWith("/") || /^[A-Za-z]:\//.test(normalizedPath);
  if (!isAbsolute) return normalizedPath.replace(/^\/+/, "") || null;
  if (!workspacePathWithin(normalizedPath, normalizedRoot)) return null;
  const rel = normalizedPath.slice(normalizedRoot.length).replace(/^\/+/, "");
  return rel || null;
}

function pushOrMergeChange(
  out: GitGutterLineChange[],
  next: GitGutterLineChange,
): void {
  const prev = out[out.length - 1];
  if (prev && prev.kind === next.kind && next.kind !== "delete" && next.startLine <= prev.endLine + 1) {
    prev.endLine = Math.max(prev.endLine, next.endLine);
    prev.originalEndLine = Math.max(prev.originalEndLine, next.originalEndLine);
    prev.originalLines.push(...next.originalLines);
    prev.modifiedLines.push(...next.modifiedLines);
    return;
  }
  out.push(next);
}

/**
 * Compute line-level changes comparing Git HEAD baseline text against the
 * live editor buffer. Returns 1-based line ranges in currentText with original/modified slices.
 */
export function computeGitLineChanges(baseText: string, currentText: string): GitGutterLineChange[] {
  const normalizedBase = baseText.replace(/\r\n/g, "\n");
  const normalizedCurrent = currentText.replace(/\r\n/g, "\n");
  if (normalizedBase === normalizedCurrent) return [];

  const a = normalizedBase === "" ? [] : normalizedBase.split("\n");
  const b = normalizedCurrent === "" ? [] : normalizedCurrent.split("\n");
  if (a.length > MAX_LINES_FOR_GUTTER_DIFF || b.length > MAX_LINES_FOR_GUTTER_DIFF) return [];

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < a.length - prefix
    && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  if (aMid.length === 0 && bMid.length === 0) return [];

  if (aMid.length === 0) {
    return [{
      startLine: prefix + 1,
      endLine: prefix + bMid.length,
      kind: "add",
      originalLines: [],
      modifiedLines: [...bMid],
      originalStartLine: prefix + 1,
      originalEndLine: prefix,
    }];
  }
  if (bMid.length === 0) {
    const anchor = Math.max(1, Math.min(prefix, Math.max(1, b.length)));
    return [{
      startLine: anchor,
      endLine: anchor,
      kind: "delete",
      originalLines: [...aMid],
      modifiedLines: [],
      originalStartLine: prefix + 1,
      originalEndLine: prefix + aMid.length,
      insertAfterLine: prefix,
    }];
  }
  if (aMid.length * bMid.length > MAX_LCS_CELLS) {
    return [{
      startLine: prefix + 1,
      endLine: prefix + bMid.length,
      kind: "modify",
      originalLines: [...aMid],
      modifiedLines: [...bMid],
      originalStartLine: prefix + 1,
      originalEndLine: prefix + aMid.length,
    }];
  }

  const m = aMid.length;
  const n = bMid.length;
  const dp = new Int32Array((m + 1) * (n + 1));
  const stride = n + 1;
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (aMid[i] === bMid[j]) {
        dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * stride + j];
        const right = dp[i * stride + (j + 1)];
        dp[i * stride + j] = down >= right ? down : right;
      }
    }
  }

  const raw: GitGutterLineChange[] = [];
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && aMid[i] === bMid[j]) {
      i++;
      j++;
      continue;
    }
    const delStart = i;
    const addStart = j;
    while (i < m || j < n) {
      if (i < m && j < n && aMid[i] === bMid[j]) break;
      const takeDelete = j >= n || (i < m && dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]);
      if (takeDelete) i++;
      else j++;
    }
    const deleted = i - delStart;
    const added = j - addStart;
    const originalLines = aMid.slice(delStart, i);
    const modifiedLines = bMid.slice(addStart, j);
    const originalStartLine = prefix + delStart + 1;
    const originalEndLine = prefix + i;
    if (deleted > 0 && added > 0) {
      pushOrMergeChange(raw, {
        startLine: prefix + addStart + 1,
        endLine: prefix + j,
        kind: "modify",
        originalLines,
        modifiedLines,
        originalStartLine,
        originalEndLine,
      });
    } else if (added > 0) {
      pushOrMergeChange(raw, {
        startLine: prefix + addStart + 1,
        endLine: prefix + j,
        kind: "add",
        originalLines: [],
        modifiedLines,
        originalStartLine,
        originalEndLine: originalStartLine - 1,
      });
    } else if (deleted > 0) {
      const insertAfterLine = prefix + addStart;
      const anchor = Math.max(1, Math.min(insertAfterLine, Math.max(1, b.length)));
      pushOrMergeChange(raw, {
        startLine: anchor,
        endLine: anchor,
        kind: "delete",
        originalLines,
        modifiedLines: [],
        originalStartLine,
        originalEndLine,
        insertAfterLine,
      });
    }
  }
  return raw;
}

/**
 * Revert a single Git hunk back to its HEAD baseline lines while preserving line ending style.
 */
export function revertGitGutterHunk(currentText: string, hunk: GitGutterLineChange): string {
  const eol = currentText.includes("\r\n") ? "\r\n" : "\n";
  const normalized = currentText.replace(/\r\n/g, "\n");
  const lines = normalized === "" ? [] : normalized.split("\n");
  if (hunk.kind === "delete") {
    const pos = Math.max(0, Math.min(lines.length, hunk.insertAfterLine ?? hunk.startLine));
    lines.splice(pos, 0, ...hunk.originalLines);
    return lines.join(eol);
  }
  const startIdx = Math.max(0, hunk.startLine - 1);
  const removeCount = Math.max(0, hunk.endLine - hunk.startLine + 1);
  lines.splice(startIdx, removeCount, ...(hunk.kind === "modify" ? hunk.originalLines : []));
  return lines.join(eol);
}

/**
 * Find the next or previous Git hunk relative to currentLine, wrapping around the file.
 */
export function findNextGitGutterHunk(
  hunks: readonly GitGutterLineChange[],
  currentLine: number,
  direction: "next" | "prev",
): GitGutterLineChange | null {
  if (hunks.length === 0) return null;
  if (direction === "next") {
    return hunks.find((item) => item.startLine > currentLine) ?? hunks[0];
  }
  for (let idx = hunks.length - 1; idx >= 0; idx--) {
    if (hunks[idx].startLine < currentLine) return hunks[idx];
  }
  return hunks[hunks.length - 1];
}

const GUTTER_CLASS: Record<GitGutterChangeKind, string> = {
  add: "mc-git-gutter-add",
  modify: "mc-git-gutter-modify",
  delete: "mc-git-gutter-delete",
};

interface UseGitGutterDecorationsArgs {
  editorRef: {
    current: {
      createDecorationsCollection?: (decorations: unknown[]) => { set: (d: unknown[]) => void; clear: () => void };
      onMouseDown?: (listener: (event: { target?: { type?: number; position?: { lineNumber?: number } | null } }) => void) => { dispose: () => void } | void;
      getPosition?: () => { lineNumber: number; column: number } | null;
      revealLineInCenter?: (lineNumber: number) => void;
      setPosition?: (position: { lineNumber: number; column: number }) => void;
      getModel?: () => {
        getLineCount?: () => number;
        getLineMaxColumn?: (lineNumber: number) => number;
        getFullModelRange?: () => unknown;
      } | null;
      executeEdits?: (source: string, edits: Array<{ range: unknown; text: string }>) => boolean | void;
      focus?: () => void;
    } | null;
  };
  path: string | undefined;
  content: string | undefined;
  readOnly: boolean;
  workingDirectory: string;
  owner?: WorkspaceRequestOwner;
  editorEpoch: number;
  enabled: boolean;
  onApplyContent?: (nextText: string) => void;
}

export async function fetchWorkspaceGitHeadFile(
  relativePath: string,
  workingDirectory: string,
  owner?: WorkspaceRequestOwner,
  signal?: AbortSignal,
): Promise<string | null> {
  if (typeof fetch !== "function") return null;
  const url = new URL("/api/workspace/git/file", apiBase());
  url.searchParams.set("file", relativePath);
  url.searchParams.set("source", "uncommitted");
  url.searchParams.set("side", "old");
  url.searchParams.set("format", "raw");
  url.searchParams.set("workspace_root", workingDirectory);
  appendWorkspaceOwner(url, owner);

  const response = await fetchWithTimeout(
    url,
    { signal, headers: authHeaders() },
    { timeoutMs: isDesktop() ? 8000 : 12000 },
  );
  if (!response.ok) return null;
  return response.text();
}

export function useGitGutterDecorations({
  editorRef,
  path,
  content,
  readOnly,
  workingDirectory,
  owner,
  editorEpoch,
  enabled,
  onApplyContent,
}: UseGitGutterDecorationsArgs) {
  const [headBaseline, setHeadBaseline] = useState<{ path: string; root: string; text: string } | null>(null);
  const [hunks, setHunks] = useState<GitGutterLineChange[]>([]);
  const [activeHunk, setActiveHunk] = useState<GitGutterLineChange | null>(null);
  const relativePath = path ? toWorkspaceRelativePath(path, workingDirectory) : null;
  const ownerKey = `${owner?.session_id ?? ""}\0${owner?.conversation_id ?? ""}\0${owner?.environment_id ?? ""}`;

  useEffect(() => {
    setActiveHunk(null);
    const editor = editorRef.current;
    if (!enabled || readOnly || !path || !relativePath || !workingDirectory || typeof fetch !== "function" || !editor?.createDecorationsCollection) {
      setHeadBaseline(null);
      setHunks([]);
      return;
    }
    const controller = new AbortController();
    void fetchWorkspaceGitHeadFile(relativePath, workingDirectory, owner, controller.signal)
      .then((text) => {
        if (controller.signal.aborted) return;
        setHeadBaseline(text === null ? null : { path, root: workingDirectory, text });
      })
      .catch(() => {
        if (!controller.signal.aborted) setHeadBaseline(null);
      });
    return () => controller.abort();
  }, [enabled, readOnly, path, relativePath, workingDirectory, ownerKey, editorEpoch]);

  useEffect(() => {
    const editor = editorRef.current;
    const create = editor?.createDecorationsCollection?.bind(editor);
    if (
      !enabled
      || readOnly
      || !editor
      || !create
      || content === undefined
      || !path
      || !headBaseline
      || headBaseline.path !== path
      || headBaseline.root !== workingDirectory
    ) {
      setHunks([]);
      setActiveHunk(null);
      return;
    }
    let collection: { clear: () => void } | null = null;
    let latestHunks: GitGutterLineChange[] = [];
    const timer = window.setTimeout(() => {
      const changes = computeGitLineChanges(headBaseline.text, content);
      latestHunks = changes;
      setHunks(changes);
      setActiveHunk((current) => {
        if (!current) return null;
        return changes.find((item) => item.startLine === current.startLine && item.kind === current.kind) ?? null;
      });
      if (changes.length === 0) return;
      const decorations = changes.map((item) => ({
        range: {
          startLineNumber: item.startLine,
          startColumn: 1,
          endLineNumber: item.endLine,
          endColumn: 1,
        },
        options: {
          isWholeLine: false,
          linesDecorationsClassName: GUTTER_CLASS[item.kind],
          overviewRuler: { color: item.kind === "add" ? "var(--diff-add-text)" : item.kind === "delete" ? "var(--diff-del-text)" : "var(--accent-primary)", position: 2 },
        },
      }));
      collection = create(decorations);
    }, 250);

    // Monaco MouseTargetType.GUTTER_LINE_DECORATIONS === 4
    const mouseDisposable = editor.onMouseDown?.((event) => {
      if (event.target?.type !== 4) return;
      const lineNumber = event.target.position?.lineNumber;
      if (!lineNumber) return;
      const matched = latestHunks.find((item) => lineNumber >= item.startLine && lineNumber <= item.endLine);
      if (!matched) return;
      setActiveHunk(matched);
    });

    return () => {
      window.clearTimeout(timer);
      collection?.clear();
      if (mouseDisposable && typeof mouseDisposable.dispose === "function") {
        mouseDisposable.dispose();
      }
    };
  }, [editorRef, enabled, readOnly, path, content, workingDirectory, headBaseline, editorEpoch]);

  const openHunkAtLine = useCallback((lineNumber: number) => {
    const matched = hunks.find((item) => lineNumber >= item.startLine && lineNumber <= item.endLine) ?? null;
    setActiveHunk(matched);
    return matched;
  }, [hunks]);

  const navigateHunk = useCallback((direction: "next" | "prev") => {
    const editor = editorRef.current;
    const currentLine = activeHunk?.startLine ?? editor?.getPosition?.()?.lineNumber ?? 1;
    const target = findNextGitGutterHunk(hunks, currentLine, direction);
    if (!target) return null;
    setActiveHunk(target);
    editor?.revealLineInCenter?.(target.startLine);
    editor?.setPosition?.({ lineNumber: target.startLine, column: 1 });
    return target;
  }, [activeHunk, editorRef, hunks]);

  const closeHunk = useCallback(() => {
    setActiveHunk(null);
  }, []);

  const revertHunk = useCallback((hunk: GitGutterLineChange | null = activeHunk) => {
    if (!hunk || content === undefined) return false;
    const nextText = revertGitGutterHunk(content, hunk);
    const editor = editorRef.current;
    const model = editor?.getModel?.();
    const lineCount = model?.getLineCount?.() ?? 0;
    const fullRange = model?.getFullModelRange?.() ?? (
      lineCount > 0 && model?.getLineMaxColumn
        ? {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: lineCount,
            endColumn: model.getLineMaxColumn(lineCount),
          }
        : null
    );
    let appliedViaEditor = false;
    if (fullRange && editor?.executeEdits) {
      const outcome = editor.executeEdits("git-gutter-revert", [{ range: fullRange, text: nextText }]);
      appliedViaEditor = outcome !== false;
      if (appliedViaEditor) editor.focus?.();
    }
    if (!appliedViaEditor) {
      onApplyContent?.(nextText);
    }
    setActiveHunk(null);
    return true;
  }, [activeHunk, content, editorRef, onApplyContent]);

  return {
    hunks,
    activeHunk,
    openHunkAtLine,
    navigateHunk,
    closeHunk,
    revertHunk,
  };
}
