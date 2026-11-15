/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../stores";
import { WorkspaceSearchPanel } from "./WorkspaceSearchPanel";
import { searchWorkspaceText } from "../protocol/workspace-search";
import { applyWorkspaceBufferEdits } from "./applyWorkspaceBufferEdits";
import { emptyConversationWorkbenchState } from "../stores/ui-slice";

vi.hoisted(() => Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }));
vi.mock("../protocol/workspace-search", async (original) => ({ ...await original<typeof import("../protocol/workspace-search")>(), searchWorkspaceText: vi.fn() }));
vi.mock("./applyWorkspaceBufferEdits", async (original) => ({ ...await original<typeof import("./applyWorkspaceBufferEdits")>(), applyWorkspaceBufferEdits: vi.fn(async () => {}) }));
vi.mock("./monacoEditorFeatures", () => ({ loadMiniCodeEditorFeatures: vi.fn(async () => {}) }));
vi.mock("@monaco-editor/react", () => ({ loader: { config: vi.fn() }, DiffEditor: ({ original, modified }: { original: string; modified: string }) => <div aria-label="只读实际差异"><del>{original}</del><ins>{modified}</ins></div> }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const content = "😀 foo\r\nfoo\r\n";
const match = (id: string, offset: number, line: number, column: number) => ({ id, offset, length: 3, line, column, end_line: line, end_column: column + 3, text: "foo", snippet: "foo", groups: [], named_groups: {} });

describe("Files content search on a captured root", () => {
  it("searches actual disk content, opens the exact range in a Files tab and preserves unsaved and hidden work", async () => {
    const workspace = "/captured-files-search";
    const owner = { scopeId: "conversation:captured", conversationId: "captured", executionCwd: workspace, browserRoot: workspace };
    const target = { owner, root: `${workspace}/selected`, initialQuery: "foo" };
    useAppStore.setState({ conversationId: "captured", workingDirectory: workspace,
      conversations: [{ id: "captured", title: "Captured", updatedAt: "", executionCwd: workspace }], workspaceFileTabs: [],
      draft: "authored draft", attachments: [{ id: "keep", name: "keep.txt", type: "text/plain", size: 1, status: "ready" }],
      editorTabs: [{ id: "dirty", path: "selected/src/main.ts", content: "unsaved foo", original: "saved", loading: false }],
      conversationWorkbenchStates: { hidden: { ...emptyConversationWorkbenchState(), draft: "hidden draft" } },
      workspaceComposerDrafts: {}, appMode: "chat", panelSlots: [{ id: "chat", kind: "chat", focused: true }],
      pendingConversationSwitchId: null, editorOpenRequests: [] });
    const before = useAppStore.getState();
    vi.mocked(searchWorkspaceText).mockResolvedValue({ workspace_root: target.root, match_count: 1, truncated: false, issues: [], files: [
      { path: "src/main.ts", content, original: content, content_hash: "disk-hash", size_bytes: 16, read_only: false, from_buffer: false, matches: [match("captured-result", 3, 1, 4)] },
    ] });
    const onNavigate = vi.fn();
    render(<WorkspaceSearchPanel target={target} onNavigate={onNavigate} />);
    const result = await screen.findByRole("option", { name: /src\/main.ts.*1:4/ });
    expect(searchWorkspaceText).toHaveBeenCalledWith(target.root, expect.objectContaining({ query: "foo" }), [], expect.any(AbortSignal), owner);
    expect(screen.queryByText("替换", { selector: "summary" })).toBeNull();
    fireEvent.click(result);
    const state = useAppStore.getState();
    expect(state.workspaceFileTabs[0]).toMatchObject({ owner, path: "selected/src/main.ts", workspaceRoot: target.root,
      line: 1, column: 4, endLine: 1, endColumn: 7, transient: true });
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(state.editorTabs).toBe(before.editorTabs);
    expect(state.conversationWorkbenchStates).toBe(before.conversationWorkbenchStates);
    expect(state.attachments).toBe(before.attachments);
    expect(state).toMatchObject({ workingDirectory: workspace, draft: "authored draft", editorOpenRequests: [] });
  });

  it("aborts an old captured search and excludes its late results when the chosen directory changes", async () => {
    const owner = { scopeId: "home:/captured-abort", conversationId: null, executionCwd: "/captured-abort", browserRoot: "/captured-abort" };
    let finish!: (value: Awaited<ReturnType<typeof searchWorkspaceText>>) => void;
    vi.mocked(searchWorkspaceText).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue({ workspace_root: "/captured-abort/next", match_count: 0, truncated: false, issues: [], files: [] });
    const old = { owner, root: "/captured-abort/old", initialQuery: "foo" };
    const mounted = render(<WorkspaceSearchPanel target={old} />);
    await waitFor(() => expect(searchWorkspaceText).toHaveBeenCalledOnce());
    const oldSignal = vi.mocked(searchWorkspaceText).mock.calls[0][3]!;
    mounted.rerender(<WorkspaceSearchPanel target={{ ...old, root: "/captured-abort/next" }} />);
    await screen.findByText("没有匹配项。");
    expect(oldSignal.aborted).toBe(true);
    await act(async () => finish({ workspace_root: old.root, match_count: 1, truncated: false, issues: [], files: [
      { path: "stale.ts", content, original: content, content_hash: "old", size_bytes: 16, read_only: false, from_buffer: false, matches: [match("stale", 3, 1, 4)] },
    ] }));
    expect(screen.queryByRole("option")).toBeNull();
    expect(screen.getByText("/captured-abort/next")).toBeTruthy();
    mounted.unmount();
    expect(vi.mocked(searchWorkspaceText).mock.calls[1][3]!.aborted).toBe(true);
  });

  it("shows the actual captured search rejection and keeps its chosen directory", async () => {
    const owner = { scopeId: "home:/captured-error", conversationId: null, executionCwd: "/captured-error", browserRoot: "/captured-error" };
    vi.mocked(searchWorkspaceText).mockRejectedValue(new Error("Executor read permission denied: file:///captured-error/keep.ts"));
    render(<WorkspaceSearchPanel target={{ owner, root: owner.browserRoot, initialQuery: "foo" }} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Executor read permission denied: file:///captured-error/keep.ts");
    expect(screen.getByText(owner.browserRoot)).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });
});

describe("project search and selected replacement UI", () => {
  it("invalidates a pending query before a late result can enable replacement", async () => {
    const workspace = "/search-query-invalidation";
    useAppStore.setState({ workingDirectory: workspace, editorTabs: [] });
    let finish!: (value: Awaited<ReturnType<typeof searchWorkspaceText>>) => void;
    vi.mocked(searchWorkspaceText).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<WorkspaceSearchPanel />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索项目内容" }), { target: { value: "foo" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索", exact: true }));
    const signal = vi.mocked(searchWorkspaceText).mock.calls[0][3]!;
    fireEvent.change(screen.getByRole("textbox", { name: "搜索项目内容" }), { target: { value: "bar" } });
    expect(signal.aborted).toBe(true);
    finish({ workspace_root: workspace, files: [], match_count: 7, truncated: false, issues: [] });
    await waitFor(() => expect(screen.getByRole("button", { name: "搜索", exact: true }).hasAttribute("disabled")).toBe(false));
    expect(screen.queryByText(/已显示 7/)).toBeNull();
    expect(screen.getByRole("button", { name: /预览选中替换/ }).hasAttribute("disabled")).toBe(true);
  });
  it("searches live buffers, reveals an exact UTF-16 range, previews outside sidebar containment and invalidates applied results", async () => {
    const workspace = "/search-panel-selection";
    useAppStore.setState({ workingDirectory: workspace, appMode: "code", panelSlots: [{ id: "editor", kind: "editor", focused: true }], editorTabs: [
      { id: "existing", path: "src/main.ts", content, original: "disk baseline", contentHash: "disk-hash", loading: false },
    ], activeTabPath: "src/main.ts", activeEditorPath: "src/main.ts", editorOpenRequests: [] });
    vi.mocked(searchWorkspaceText).mockResolvedValue({ workspace_root: workspace, match_count: 2, truncated: false, issues: [], files: [
      { path: "src/main.ts", content, original: "disk baseline", content_hash: "disk-hash", size_bytes: 16, read_only: false, from_buffer: true, matches: [match("m1", 3, 1, 4), match("m2", 8, 2, 1)] },
    ] });
    const mounted = render(<div style={{ contain: "layout paint", overflow: "hidden", width: 240 }}><WorkspaceSearchPanel /></div>);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索项目内容" }), { target: { value: "foo" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索", exact: true }));
    await screen.findByText(/已显示 2 处匹配/);
    expect(vi.mocked(searchWorkspaceText).mock.calls[0][2]).toEqual([{ path: "src/main.ts", content, original: "disk baseline", content_hash: "disk-hash", read_only: false }]);
    fireEvent.click(screen.getByRole("button", { name: /1:4/ }));
    expect(useAppStore.getState().editorOpenRequests.at(-1)).toMatchObject({ path: "src/main.ts", line: 1, column: 4, endLine: 1, endColumn: 7 });
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 src/main.ts 第2行第1列" }));
    fireEvent.click(screen.getByText("替换", { selector: "summary" }));
    fireEvent.change(screen.getByRole("textbox", { name: "替换为" }), { target: { value: "bar" } });
    fireEvent.click(screen.getByRole("button", { name: /预览选中替换/ }));
    const dialog = await screen.findByRole("dialog", { name: "项目替换预览" });
    expect(mounted.container.contains(dialog)).toBe(false);
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "应用到编辑缓冲区" }));
    await waitFor(() => expect(applyWorkspaceBufferEdits).toHaveBeenCalledOnce());
    expect(vi.mocked(applyWorkspaceBufferEdits).mock.calls[0][1][0]).toMatchObject({ before: content, after: "😀 bar\r\nfoo\r\n", edits: [{ offset: 3, length: 3, text: "bar" }] });
    await waitFor(() => expect(screen.queryByText(/已显示 2 处匹配/)).toBeNull());
    mounted.unmount();
    render(<WorkspaceSearchPanel />);
    expect((screen.getByRole("textbox", { name: "搜索项目内容" }) as HTMLInputElement).value).toBe("foo");
    fireEvent.click(screen.getByText("替换", { selector: "summary" }));
    expect((screen.getByRole("textbox", { name: "替换为" }) as HTMLInputElement).value).toBe("bar");
    expect(screen.queryByRole("button", { name: /1:4/ })).toBeNull();
    expect((screen.getByRole("button", { name: /预览选中替换/ }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("shows truncated results as only displayed matches and keeps closed-panel query options", async () => {
    useAppStore.setState({ workingDirectory: "/search-panel-truncated", editorTabs: [], activeTabPath: null, activeEditorPath: null });
    vi.mocked(searchWorkspaceText).mockResolvedValue({ workspace_root: "/search-panel-truncated", files: [], match_count: 1000, truncated: true, issues: [] });
    const first = render(<WorkspaceSearchPanel />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索项目内容" }), { target: { value: "foo" } });
    fireEvent.click(screen.getByRole("button", { name: "全词匹配" }));
    fireEvent.click(screen.getByRole("button", { name: "搜索", exact: true }));
    await screen.findByText(/结果已截断，仅可替换显示的匹配/);
    first.unmount();
    render(<WorkspaceSearchPanel />);
    expect(screen.getByRole("button", { name: "全词匹配" }).getAttribute("aria-pressed")).toBe("true");
  });
});
