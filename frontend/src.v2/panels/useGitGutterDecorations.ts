/**
 * Live Git HEAD gutter decorations for the Monaco code editor.
 *
 * Fetches the HEAD baseline via /api/workspace/git/file and paints thin line
 * margin bars (add/modify/delete) without touching glyphMarginClassName so
 * agent-edit review glyphs coexist cleanly.
 */
import { useEffect, useState } from "react";
import { apiBase, authHeaders, fetchWithTimeout } from "../protocol/api";
import { appendWorkspaceOwner, type WorkspaceRequestOwner } from "../protocol/workspace-owner";
import { normalizeWorkspacePath, workspacePathWithin } from "../lib/workspace-path";
import { isDesktop, registeredSettingsEditorOwner } from "../desktop/runtime";

export type GitGutterChangeKind = "add" | "modify" | "delete";

export interface GitGutterLineChange {
  startLine: number;
  endLine: number;
  kind: GitGutterChangeKind;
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
  startLine: number,
  endLine: number,
  kind: GitGutterChangeKind,
): void {
  const prev = out[out.length - 1];
  if (prev && prev.kind === kind && startLine <= prev.endLine + 1) {
    prev.endLine = Math.max(prev.endLine, endLine);
    return;
  }
  out.push({ startLine, endLine, kind });
}

/**
 * Compute line-level changes comparing Git HEAD baseline text against the
 * live editor buffer. Returns 1-based line ranges in currentText.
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
    return [{ startLine: prefix + 1, endLine: prefix + bMid.length, kind: "add" }];
  }
  if (bMid.length === 0) {
    const anchor = Math.max(1, Math.min(prefix, Math.max(1, b.length)));
    return [{ startLine: anchor, endLine: anchor, kind: "delete" }];
  }
  if (aMid.length * bMid.length > MAX_LCS_CELLS) {
    return [{ startLine: prefix + 1, endLine: prefix + bMid.length, kind: "modify" }];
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
    if (deleted > 0 && added > 0) {
      pushOrMergeChange(raw, prefix + addStart + 1, prefix + j, "modify");
    } else if (added > 0) {
      pushOrMergeChange(raw, prefix + addStart + 1, prefix + j, "add");
    } else if (deleted > 0) {
      const anchor = Math.max(1, Math.min(prefix + addStart, Math.max(1, b.length)));
      pushOrMergeChange(raw, anchor, anchor, "delete");
    }
  }
  return raw;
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
    } | null;
  };
  path: string | undefined;
  content: string | undefined;
  readOnly: boolean;
  workingDirectory: string;
  owner?: WorkspaceRequestOwner;
  editorEpoch: number;
  enabled: boolean;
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
}: UseGitGutterDecorationsArgs) {
  const [headBaseline, setHeadBaseline] = useState<{ path: string; root: string; text: string } | null>(null);
  const relativePath = path ? toWorkspaceRelativePath(path, workingDirectory) : null;
  const ownerKey = `${owner?.session_id ?? ""}\0${owner?.conversation_id ?? ""}\0${owner?.environment_id ?? ""}`;

  useEffect(() => {
    const editor = editorRef.current;
    if (!enabled || readOnly || !path || !relativePath || !workingDirectory || typeof fetch !== "function" || !editor?.createDecorationsCollection) {
      setHeadBaseline(null);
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
      return;
    }
    let collection: { clear: () => void } | null = null;
    const timer = window.setTimeout(() => {
      const changes = computeGitLineChanges(headBaseline.text, content);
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
    return () => {
      window.clearTimeout(timer);
      collection?.clear();
    };
  }, [editorRef, enabled, readOnly, path, content, workingDirectory, headBaseline, editorEpoch]);
}
