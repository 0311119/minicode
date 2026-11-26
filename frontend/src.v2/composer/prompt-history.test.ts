/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it } from "vitest";
import {
  PROMPT_HISTORY_LIMIT,
  appendPromptHistory,
  clearPromptHistory,
  promptHistoryScopeKey,
  promptHistoryWorkspaceKey,
  readPromptHistory,
} from "./prompt-history";

describe("prompt history", () => {
  beforeEach(() => localStorage.clear());

  it("shares history between a workspace and its managed worktree", () => {
    appendPromptHistory("C:\\Desktop\\MiniCode", "inspect the parser");
    expect(readPromptHistory("C:\\Desktop\\MiniCode\\.minicode\\worktrees\\conv_abc123"))
      .toEqual(["inspect the parser"]);
  });

  it("deduplicates newest prompts, bounds storage, and clears per workspace", () => {
    for (let index = 0; index < PROMPT_HISTORY_LIMIT + 5; index += 1) {
      appendPromptHistory("C:\\Repo", `prompt ${index}`);
    }
    appendPromptHistory("C:\\Repo", "prompt 10");
    expect(readPromptHistory("C:\\Repo")).toHaveLength(PROMPT_HISTORY_LIMIT);
    expect(readPromptHistory("C:\\Repo")[0]).toBe("prompt 10");
    appendPromptHistory("D:\\Other", "other");
    clearPromptHistory("C:\\Repo");
    expect(readPromptHistory("C:\\Repo")).toEqual([]);
    expect(readPromptHistory("D:\\Other")).toEqual(["other"]);
  });

  it("normalizes Windows workspace keys case-insensitively", () => {
    expect(promptHistoryWorkspaceKey("C:\\Desktop\\MiniCode"))
      .toBe(promptHistoryWorkspaceKey("c:/desktop/minicode/"));
  });

  it("isolates read, append, and clear per conversation within the same workspace and falls back when unowned", () => {
    const scopeA = { conversationId: "conv-A", workspaceRoot: "C:\\Project" };
    const scopeAWorktree = { conversationId: "conv-A", workspaceRoot: "C:\\Project\\.minicode\\worktrees\\conv_a" };
    const scopeB = { conversationId: "conv-B", workspaceRoot: "C:\\Project" };
    const draftScope = { conversationId: null, workspaceRoot: "C:\\Project" };
    const globalScope = { conversationId: "", workspaceRoot: "" };

    expect(promptHistoryScopeKey(scopeA)).toBe("conv:conv-A");
    expect(promptHistoryScopeKey(scopeAWorktree)).toBe("conv:conv-A");
    expect(promptHistoryScopeKey(scopeB)).toBe("conv:conv-B");
    expect(promptHistoryScopeKey(draftScope)).toBe(promptHistoryWorkspaceKey("C:\\Project"));
    expect(promptHistoryScopeKey(globalScope)).toBe("global");

    appendPromptHistory(scopeA, "prompt from A");
    appendPromptHistory(scopeB, "prompt from B");
    expect(readPromptHistory(scopeA)).toEqual(["prompt from A"]);
    expect(readPromptHistory(scopeAWorktree)).toEqual(["prompt from A"]);
    expect(readPromptHistory(scopeB)).toEqual(["prompt from B"]);
    expect(readPromptHistory(draftScope)).toEqual([]);

    clearPromptHistory(scopeB);
    expect(readPromptHistory(scopeB)).toEqual([]);
    expect(readPromptHistory(scopeA)).toEqual(["prompt from A"]);
  });
});
