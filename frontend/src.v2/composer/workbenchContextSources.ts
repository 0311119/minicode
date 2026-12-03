import type { WorkbenchContextRef } from "../stores/types";
import { apiBase, authHeaders, fetchWithTimeout } from "../protocol/api";
import { appendWorkspaceOwner, workspaceRequestOwner } from "../protocol/workspace-owner";

export type WorkbenchContextSource = "problems" | "git" | "terminal" | "codebase";

export const MAX_WORKBENCH_CONTEXT_CHARS = 8000;

let activeTerminalSnapshotReader: (() => string) | null = null;

export function registerTerminalSnapshotReader(reader: (() => string) | null): () => void {
  activeTerminalSnapshotReader = reader;
  return () => {
    if (activeTerminalSnapshotReader === reader) {
      activeTerminalSnapshotReader = null;
    }
  };
}

export function truncateWorkbenchSnapshot(
  text: string,
  maxChars = MAX_WORKBENCH_CONTEXT_CHARS,
  mode: "head" | "tail" = "head",
): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized || maxChars <= 0 || normalized.length <= maxChars) return normalized;
  const omitted = normalized.length - maxChars;
  if (mode === "tail") {
    return `... [truncated: ${omitted} earlier chars omitted]\n${normalized.slice(-maxChars).trimStart()}`;
  }
  return `${normalized.slice(0, maxChars).trimEnd()}\n... [truncated: ${omitted} trailing chars omitted]`;
}

export function workbenchContextReference(
  source: WorkbenchContextSource,
  label = source,
): WorkbenchContextRef {
  return {
    kind: "workbench",
    source,
    name: label,
    path: `workbench://${source}`,
  };
}

async function collectProblemsSnapshot(): Promise<string> {
  try {
    const monaco = await import("../panels/monacoRuntime");
    const getMarkers = monaco.editor?.getModelMarkers;
    if (typeof getMarkers !== "function") {
      return "No active diagnostics reported in the workspace.";
    }
    const markers = getMarkers({})
      .filter((marker) => marker && marker.severity >= 4 && typeof marker.message === "string" && marker.message.trim())
      .sort((a, b) => b.severity - a.severity || String(a.resource).localeCompare(String(b.resource)) || a.startLineNumber - b.startLineNumber);
    if (markers.length === 0) {
      return "No active diagnostics reported in the workspace.";
    }
    const lines = markers.map((marker) => {
      const level = marker.severity >= 8 ? "Error" : "Warning";
      const filePath = marker.resource?.path || marker.resource?.toString?.() || "unknown";
      return `[${level}] ${filePath}:${marker.startLineNumber}:${marker.startColumn} ${marker.message.trim()}`;
    });
    return truncateWorkbenchSnapshot(lines.join("\n"), MAX_WORKBENCH_CONTEXT_CHARS, "head");
  } catch {
    return "No active diagnostics reported in the workspace.";
  }
}

async function collectGitSnapshot(workspaceRoot?: string): Promise<string> {
  let state;
  try {
    const { useAppStore } = await import("../stores");
    state = useAppStore.getState();
  } catch {
    return "Working tree is clean or not a Git repository.";
  }
  const git = state.gitChanges;
  if (git.isGitRepo === false) {
    return "Working tree is clean or not a Git repository.";
  }
  const sections: string[] = [];
  const root = workspaceRoot?.trim() || git.workspaceRoot || state.workingDirectory;
  if (root) sections.push(`Workspace: ${root}`);

  const activeConversation = state.conversations.find((item) => item.id === state.conversationId);
  if (activeConversation?.gitBranch) {
    sections.push(`Branch: ${activeConversation.gitBranch}`);
  }

  if (git.staged.length > 0) {
    sections.push(`Staged files (${git.staged.length}):\n${git.staged.map((f) => `- [${f.status}] ${f.path} (+${f.additions}/-${f.deletions})`).join("\n")}`);
  }
  if (git.workingTree.length > 0) {
    sections.push(`Unstaged changes (${git.workingTree.length}):\n${git.workingTree.map((f) => `- [${f.status}] ${f.path} (+${f.additions}/-${f.deletions})`).join("\n")}`);
  }
  if (git.untracked.length > 0) {
    sections.push(`Untracked files (${git.untracked.length}):\n${git.untracked.map((file) => `- ${file}`).join("\n")}`);
  }
  const diffPatches = [
    ...(git.comparison?.files ?? []),
    ...git.staged,
    ...git.workingTree,
  ]
    .map((file) => (file.patch ? `--- ${file.path}\n${file.patch}` : ""))
    .filter(Boolean);
  const diffPreview = diffPatches.join("\n\n");
  if (diffPreview.trim()) {
    sections.push(`Diff excerpt:\n${truncateWorkbenchSnapshot(diffPreview, Math.floor(MAX_WORKBENCH_CONTEXT_CHARS / 2), "head")}`);
  }

  if (git.staged.length === 0 && git.workingTree.length === 0 && git.untracked.length === 0 && !diffPreview.trim()) {
    if (git.isGitRepo !== true) {
      return "Working tree is clean or not a Git repository.";
    }
    sections.push("Status: clean (no staged, unstaged, or untracked changes).");
  }
  return truncateWorkbenchSnapshot(sections.join("\n\n"), MAX_WORKBENCH_CONTEXT_CHARS, "head");
}

function collectTerminalSnapshot(): string {
  const raw = activeTerminalSnapshotReader?.() ?? "";
  const trimmed = truncateWorkbenchSnapshot(raw, MAX_WORKBENCH_CONTEXT_CHARS, "tail");
  return trimmed || "No active terminal output available.";
}

async function collectCodebaseSnapshot(workspaceRoot?: string, query?: string): Promise<string> {
  let root = workspaceRoot?.trim() || "";
  let fallbackQuery = query?.trim() || "";
  if (!root || !fallbackQuery) {
    try {
      const { useAppStore } = await import("../stores");
      const state = useAppStore.getState();
      if (!root) root = state.workingDirectory?.trim() || "";
      if (!fallbackQuery) {
        const activeFile = state.activeEditorPath || state.editorTabs?.[0]?.path || "";
        fallbackQuery = activeFile ? activeFile.split(/[/\\]/).slice(-2).join(" ") : "main app config";
      }
    } catch {
      // Store may be unavailable in pure unit tests.
    }
  }
  if (!root || typeof fetch !== "function") {
    return "Codebase semantic index requires an active workspace.";
  }
  try {
    const url = new URL("/api/workspace/semantic-search", apiBase());
    url.searchParams.set("workspace_root", root);
    url.searchParams.set("query", fallbackQuery);
    url.searchParams.set("limit", "6");
    appendWorkspaceOwner(url, workspaceRequestOwner());
    const response = await fetchWithTimeout(url, { headers: authHeaders() });
    if (!response.ok) {
      return `Codebase semantic search unavailable (${response.status}).`;
    }
    const data = (await response.json()) as {
      hits?: Array<{ path?: string; start_line?: number; end_line?: number; symbol?: string; score?: number; snippet?: string }>;
    };
    const hits = Array.isArray(data?.hits) ? data.hits : [];
    if (hits.length === 0) {
      return `No matching codebase chunks found for "${fallbackQuery}".`;
    }
    const blocks = hits
      .filter((h) => h && typeof h.path === "string" && typeof h.snippet === "string")
      .map((h) => {
        const header = `${h.path}:${h.start_line ?? 1}-${h.end_line ?? 1}${h.symbol ? ` (${h.symbol})` : ""}`;
        return `### ${header}\n\`\`\`\n${h.snippet}\n\`\`\``;
      });
    return truncateWorkbenchSnapshot(blocks.join("\n\n"), MAX_WORKBENCH_CONTEXT_CHARS, "head");
  } catch {
    return "Codebase semantic search failed to complete.";
  }
}

export async function collectWorkbenchContextSnapshot(
  source: WorkbenchContextSource,
  workspaceRoot?: string,
  query?: string,
): Promise<string> {
  if (source === "problems") return collectProblemsSnapshot();
  if (source === "git") return collectGitSnapshot(workspaceRoot);
  if (source === "codebase") return collectCodebaseSnapshot(workspaceRoot, query);
  return collectTerminalSnapshot();
}
