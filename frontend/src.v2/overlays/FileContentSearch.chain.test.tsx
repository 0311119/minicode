/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }));
vi.mock("../protocol/ws-outbox", () => ({ sendClientCommand: vi.fn() }));
vi.mock("../hooks/useWebSocket", () => ({ getWebSocket: () => ({ sessionId: "session-files-search" }) }));
vi.mock("../protocol/workspace-search", async original => ({ ...await original<typeof import("../protocol/workspace-search")>(), searchWorkspaceText: vi.fn() }));
import { useAppStore } from "../stores";
import { CommandPalette } from "./CommandPalette";
import { FileBrowserControls } from "../panels/FileBrowserFrame";
import { searchWorkspaceText } from "../protocol/workspace-search";

const owner = { scopeId: "conversation:files-search", conversationId: "files-search", executionCwd: "/files-search", browserRoot: "/files-search" };
const target = { owner, root: "/files-search/selected", initialQuery: "needle" };
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  useAppStore.setState({ conversationId: owner.conversationId, workingDirectory: owner.executionCwd,
    conversations: [{ id: owner.conversationId, title: "Files search", updatedAt: "", executionCwd: owner.executionCwd }],
    workspaceSearchTarget: null, workspaceSearchOpen: false, commandPaletteOpen: false, workspaceFileTabs: [],
    editorTabs: [{ id: "dirty", path: "keep.ts", content: "unsaved", original: "saved", loading: false }],
    draft: "keep draft", attachments: [], conversationWorkbenchStates: {}, workspaceComposerDrafts: {},
    appMode: "chat", panelSlots: [{ id: "chat", kind: "chat", focused: true }], pendingConversationSwitchId: null });
  vi.mocked(searchWorkspaceText).mockReset().mockResolvedValue({ workspace_root: target.root, match_count: 1, truncated: false, issues: [], files: [
    { path: "src/result.ts", content: "needle", original: "needle", content_hash: "disk", size_bytes: 6, read_only: false, from_buffer: false, matches: [
      { id: "menu-match", offset: 0, length: 6, line: 2, column: 3, end_line: 2, end_column: 9, snippet: "needle", groups: [], named_groups: {} },
    ] },
  ] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Files controls to command menu to captured file tab", () => {
  it("opens the shared menu, searches disk and navigates to the selected range without editing drafts", async () => {
    render(<><FileBrowserControls onSearch={() => useAppStore.getState().openWorkspaceSearch(target)} /><CommandPalette /></>);
    fireEvent.click(screen.getByRole("button", { name: "文件控件" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "在文件中搜索" }));
    expect(await screen.findByRole("dialog", { name: "在文件中搜索" })).toBeTruthy();
    await screen.findByRole("option", { name: /src\/result.ts.*2:3/ });
    expect(searchWorkspaceText).toHaveBeenCalledWith(target.root, expect.objectContaining({ query: "needle" }), [], expect.any(AbortSignal), owner);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "在文件中搜索" }), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "在文件中搜索" })).toBeNull());
    expect(useAppStore.getState().workspaceFileTabs[0]).toMatchObject({ owner, path: "selected/src/result.ts", workspaceRoot: target.root,
      line: 2, column: 3, endLine: 2, endColumn: 9, transient: true });
    expect(useAppStore.getState()).toMatchObject({ workingDirectory: owner.executionCwd, draft: "keep draft", workspaceSearchTarget: null, commandPaletteOpen: false });
    expect(useAppStore.getState().editorTabs[0].content).toBe("unsaved");
  });

  it("closes and cancels the captured search when the active conversation changes", async () => {
    vi.mocked(searchWorkspaceText).mockReturnValue(new Promise(() => {}));
    act(() => useAppStore.getState().openWorkspaceSearch(target));
    render(<CommandPalette />);
    await screen.findByRole("status");
    const signal = vi.mocked(searchWorkspaceText).mock.calls[0][3]!;
    act(() => useAppStore.setState({ conversationId: "other" }));
    await waitFor(() => expect(useAppStore.getState().workspaceSearchTarget).toBeNull());
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole("dialog", { name: "在文件中搜索" })).toBeNull();
  });
});
