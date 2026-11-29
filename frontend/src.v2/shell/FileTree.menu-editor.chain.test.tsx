/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../stores";
import { clearEditorWorkspaceBufferCacheForTests } from "../stores/shared-helpers";
import { EditorPanel } from "../panels/EditorPanel";
import type { EditorOpenRequest } from "../stores/types";

const io = vi.hoisted(() => ({ list: vi.fn(), search: vi.fn(), read: vi.fn(), git: vi.fn(), send: vi.fn() }));
vi.hoisted(() => {
  document.queryCommandSupported = () => false;
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: { escape: (value: string) => value.replace(/[^\w-]/g, character => `\\${character}`) } });
});
vi.mock("../protocol/workspace", async load => ({ ...await load<typeof import("../protocol/workspace")>(), listWorkspaceTree: io.list, searchWorkspaceFiles: io.search, readWorkspaceFile: io.read }));
vi.mock("../protocol/ws-outbox", async load => ({ ...await load<typeof import("../protocol/ws-outbox")>(), sendClientCommand: io.send }));
vi.mock("../panels/monacoTheme", () => ({ defineMiniCodeMonacoTheme() {}, miniCodeMonacoThemeName: () => "vs" }));
// JSDOM supplies no editor layout. Only the Monaco DOM wrapper is replaced;
// FileTree/menu/store/request consumption and file loading are real. The
// Chromium companion mounts the unmodified Monaco and Markdown editors.
vi.mock("@monaco-editor/react", () => ({ loader: { config() {} }, default: ({ value, path }: { value: string; path: string }) => <textarea aria-label="Declared Monaco DOM value surface" data-model-path={path} value={value} readOnly /> }));

const root = "/menu-editor-chain", owner = "menu-current-owner";
const originals = { requestGitChanges: useAppStore.getState().requestGitChanges };
const editable = ["guide.mdx", "module.mts", "module.cts", "module.cjs", "theme.less", "guide.md", "control.ts", "module.mjs", "control.css"];
const boundaries = ["folder", "photo.png", "vector.svg", "report.pdf", "office.docx", "archive.bin", "audio.wav", "unknown.dat"];
const names = [...editable, ...boundaries];
const content = (path: string) => /\.mdx?$/.test(path) ? `# Menu original ${path}\n\nRetained body ${path}.\n` : `// Menu original ${path}\nconst retained = "${path}";\n`;
const row = (path: string) => document.querySelector<HTMLElement>(`[role="treeitem"][data-tree-path="${path}"]`)!;
let delivered: EditorOpenRequest[], unsubscribe: () => void;
beforeEach(() => {
  clearEditorWorkspaceBufferCacheForTests(); vi.clearAllMocks(); localStorage.clear();
  io.list.mockResolvedValue({ name: "menu-editor-chain", path: ".", is_dir: true, children: names.map(path => ({ name: path, path, is_dir: path === "folder", ...(path === "folder" ? { children: [] } : {}) })) });
  io.search.mockResolvedValue(names.map(path => ({ name: path, path, kind: path === "folder" ? "folder" : "file" })));
  io.read.mockImplementation(async (path: string) => ({ path, content: content(path), session_id: "menu-session", conversation_id: owner }));
  useAppStore.setState({ appMode: "code", conversationId: owner, workingDirectory: root, isConnected: false,
    pendingConversationSwitchId: null, pendingConversationCreateId: null, activeConversationDraftId: null,
    editorOpenRequests: [], activeEditorOpenRequestId: null, activeEditorPath: null, activeTabPath: null,
    editorTabs: [{ id: "kept-dirty-tab", path: "kept.txt", original: "ORIGINAL_DISK", content: "UNSAVED_BUFFER", loading: false, preview: false }],
    editorExplorerOpen: true, fileTreeRevealRequests: [], fileTreeVersion: 0, fileChanges: [], workspaceSearchOpen: false,
    requestGitChanges: io.git, gitChanges: { workingTree: [], staged: [], untracked: [], loading: false },
    panelSlots: [{ id: "editor", kind: "editor", label: "Editor", focused: true }], sideChats: {}, turnDiffs: {}, diffReview: null,
    draft: "KEEP_MENU_MAIN_DRAFT", messages: [], conversationWorkbenchStates: {}, agentEditReviewKept: {} });
  useAppStore.getState().ensureSideChat("kept-menu-side", { workspaceRoot: root, permissionMode: "confirm", parentConversationId: owner });
  useAppStore.getState().setSideChatDraft("kept-menu-side", "KEEP_MENU_SIDE_DRAFT");
  delivered = [];
  unsubscribe = useAppStore.subscribe((state, previous) => { if (state.editorOpenRequests !== previous.editorOpenRequests) for (const request of state.editorOpenRequests) if (!delivered.includes(request)) delivered.push(request); });
});
afterEach(() => { unsubscribe(); cleanup(); useAppStore.setState(originals); vi.restoreAllMocks(); });
async function ready(search: boolean) {
  render(<EditorPanel />); await waitFor(() => expect(row(editable[0])).toBeTruthy());
  if (search) {
    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作区文件" }), { target: { value: "owned-match" } });
    await waitFor(() => expect(io.search).toHaveBeenCalled());
    await waitFor(() => expect(row(editable[0]).title).toBe(editable[0]));
  }
}
const retained = () => {
  const state = useAppStore.getState();
  expect(state.conversationId).toBe(owner); expect(state.workingDirectory).toBe(root);
  expect(state.editorTabs.find(tab => tab.id === "kept-dirty-tab")).toMatchObject({ path: "kept.txt", original: "ORIGINAL_DISK", content: "UNSAVED_BUFFER" });
  expect(state.draft).toBe("KEEP_MENU_MAIN_DRAFT"); expect(state.sideChats["kept-menu-side"].draft).toBe("KEEP_MENU_SIDE_DRAFT");
  expect(state.messages).toEqual([]); expect(io.send).not.toHaveBeenCalled();
};

describe("real file tree menu → exact open request → actual EditorPanel tab/body", () => {
  for (const search of [false, true]) {
    it.each(editable)(`opens %s from the ${search ? "search result" : "ordinary tree"} with retained original owner and buffers`, async path => {
      await ready(search); fireEvent.contextMenu(row(path), { clientX: 100, clientY: 100 });
      fireEvent.click(screen.getByRole("menuitem", { name: "在编辑器中打开", exact: true }));
      await waitFor(() => expect(useAppStore.getState().editorTabs.find(tab => tab.path === path)).toMatchObject({ content: content(path), original: content(path), loading: false }));
      expect(delivered.at(-1)).toMatchObject({ path, exact: true });
      expect(useAppStore.getState().activeTabPath).toBe(path);
      expect(useAppStore.getState().editorOpenRequests).toEqual([]);
      expect(io.read).toHaveBeenCalledWith(path, root, undefined, undefined);
      expect(useAppStore.getState().editorTabs.find(tab => tab.path === path)?.workspaceOwner).toMatchObject({ session_id: "menu-session", conversation_id: owner });
      if (/\.mdx?$/.test(path)) await waitFor(() => expect(document.querySelector(".live-markdown-editor")?.textContent).toContain(`Menu original ${path}`), { timeout: 6000 });
      else expect((await screen.findByRole("textbox", { name: "Declared Monaco DOM value surface" }, { timeout: 6000 }) as HTMLTextAreaElement).value).toBe(content(path));
      expect(screen.queryByRole("menu")).toBeNull(); retained();
    });
    it(`preserves folder/image/PDF/Office/binary boundaries from the ${search ? "search result" : "ordinary tree"}`, async () => {
      await ready(search);
      for (const path of boundaries) {
        fireEvent.contextMenu(row(path), { clientX: 100, clientY: 100 });
        expect(screen.queryByRole("menuitem", { name: "在编辑器中打开", exact: true })).toBeNull();
        if (["photo.png", "vector.svg", "report.pdf"].includes(path)) expect(screen.getByRole("menuitem", { name: "在预览面板中打开", exact: true })).toBeTruthy();
        else expect(screen.queryByRole("menuitem", { name: "在预览面板中打开", exact: true })).toBeNull();
        if (path === "folder") expect(screen.getByRole("menuitem", { name: "新建文件…", exact: true })).toBeTruthy();
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      }
      expect(delivered).toEqual([]); expect(io.read).not.toHaveBeenCalled(); retained();
    });
  }
});
