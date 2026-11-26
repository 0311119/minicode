import { canonicalWorkspacePath } from "../lib/workspace-display";
import { normalizeWorkspaceRoot } from "../lib/workspace-path";
import { safeJsonParse } from "../lib/safe-parse";

const STORAGE_PREFIX = "minicode.prompt-history.v1";
export const PROMPT_HISTORY_LIMIT = 100;

export type PromptHistoryScope =
  | string
  | null
  | undefined
  | { conversationId?: string | null; workspaceRoot?: string | null };

const storage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

export const promptHistoryWorkspaceKey = (workspaceRoot: string | null | undefined): string => {
  const canonical = canonicalWorkspacePath(workspaceRoot);
  const normalized = normalizeWorkspaceRoot(canonical);
  return normalized || "global";
};

export const promptHistoryScopeKey = (scope: PromptHistoryScope): string => {
  if (scope && typeof scope === "object") {
    const conversationId = String(scope.conversationId || "").trim();
    if (conversationId) return `conv:${conversationId}`;
    return promptHistoryWorkspaceKey(scope.workspaceRoot);
  }
  return promptHistoryWorkspaceKey(scope);
};

const keyFor = (scope: PromptHistoryScope) =>
  `${STORAGE_PREFIX}:${promptHistoryScopeKey(scope)}`;

export const readPromptHistory = (scope: PromptHistoryScope): string[] => {
  const target = storage();
  if (!target) return [];
  try {
    const parsed = safeJsonParse<unknown>(target.getItem(keyFor(scope)) || "[]", []);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, PROMPT_HISTORY_LIMIT);
  } catch {
    return [];
  }
};

export const appendPromptHistory = (scope: PromptHistoryScope, prompt: string): string[] => {
  const value = prompt.trim();
  if (!value) return readPromptHistory(scope);
  const next = [value, ...readPromptHistory(scope).filter((item) => item !== value)].slice(0, PROMPT_HISTORY_LIMIT);
  try {
    storage()?.setItem(keyFor(scope), JSON.stringify(next));
  } catch {
    // History is a convenience. Sending must never fail because storage is unavailable.
  }
  return next;
};

export const clearPromptHistory = (scope: PromptHistoryScope): void => {
  try {
    storage()?.removeItem(keyFor(scope));
  } catch {
    // Ignore restricted or full storage.
  }
};
