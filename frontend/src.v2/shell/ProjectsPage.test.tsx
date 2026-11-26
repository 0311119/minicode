// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ pick: vi.fn(), fetch: vi.fn(), activate: vi.fn(), createChat: vi.fn(), send: vi.fn(), sendRecent: vi.fn() }));
vi.mock("../protocol/api", async load => ({ ...await load<typeof import("../protocol/api")>(), apiBase: () => "http://projects.test", authHeaders: () => ({}), fetchWithTimeout: mocks.fetch }));
vi.mock("../desktop/runtime", async load => ({ ...await load<typeof import("../desktop/runtime")>(), isDesktop: () => true, pickWorkspaceDirectory: mocks.pick }));
vi.mock("../workspace/openWorkspaceFolder", () => ({ activateWorkspaceFolder: mocks.activate }));
vi.mock("../protocol/ws-outbox", async load => ({ ...await load<typeof import("../protocol/ws-outbox")>(), sendClientCommand: mocks.sendRecent, sendClientCommandAwaitResult: mocks.send }));
vi.mock("../overlays/ToastContainer", () => ({ pushToast: vi.fn() }));
import { useAppStore } from "../stores";
import { ProjectsPage } from "./ProjectsPage";
import { ConversationsTab } from "./ConversationsTab";
import { ProjectDialogHost } from "../overlays/ProjectDialog";

let projects: Array<{ path: string; name: string; project_type: string; last_opened: number; source_folders: string[]; pinned: boolean; named: boolean; appearance?: unknown }>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  projects = [];
  mocks.createChat.mockResolvedValue(true); mocks.activate.mockResolvedValue("C:/A");
  mocks.fetch.mockImplementation(async (_url, init) => {
    const values = JSON.parse(init.body);
    if (init.method === "POST") projects.push({ path: values.source_folders[0], project_type: "project", last_opened: 1, pinned: true, named: true, ...values });
    else projects = projects.map(project => project.path === values.path ? { ...project, ...values } : project);
    return new Response(JSON.stringify({ projects, project: projects.find(project => project.path === (values.path || values.source_folders[0])) }), { status: 200 });
  });
  useAppStore.setState({ projectsOpen: true, projectEditTarget: null, recentWorkspaces: [], recentWorkspacesStatus: "idle", recentWorkspacesError: null, conversations: [], conversationId: null, workingDirectory: "C:/original", draft: "keep unsaved", attachments: [],
    isConnected: false, connectionPhase: "connecting", connectionError: null, isStreaming: false, pendingConversationSwitchId: null, createConversation: mocks.createChat, messages: [], fileTreeVersion: 0 });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("opens the Source Create modal before choosing folders and creates a named multi-folder project", async () => {
  mocks.pick.mockResolvedValueOnce("C:/A").mockResolvedValueOnce("C:/B");
  render(<><ProjectsPage /><ProjectDialogHost /></>);
  fireEvent.click(screen.getByRole("button", { name: "创建" }));
  const dialog = screen.getByRole("dialog", { name: "创建项目" });
  expect(mocks.pick).not.toHaveBeenCalled();
  fireEvent.change(within(dialog).getByRole("textbox", { name: "项目名称" }), { target: { value: "Research folders" } });
  for (const folder of ["C:/A", "C:/B"]) {
    fireEvent.click(within(dialog).getByRole("button", { name: "添加此电脑上的文件夹" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "添加此电脑上的文件夹" }));
    await within(dialog).findByText(folder);
  }
  fireEvent.click(within(dialog).getByRole("button", { name: "创建", exact: true }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "创建项目" })).toBeNull());
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ name: "Research folders", source_folders: ["C:/A", "C:/B"], appearance: null });
  expect(useAppStore.getState().recentWorkspaces).toMatchObject([{ name: "Research folders", sourceFolders: ["C:/A", "C:/B"] }]);
  expect(mocks.createChat).not.toHaveBeenCalled();
  expect(useAppStore.getState()).toMatchObject({ workingDirectory: "C:/original", draft: "keep unsaved" });
});

it("opens project creation over the current chat when sidebar navigation closes the catalog", () => {
  useAppStore.setState({ projectsOpen: false, projectEditTarget: null, conversationId: "current-chat", draft: "keep unsaved",
    editorTabs: [{ id: "editing", path: "draft.ts", content: "unsaved editor", original: "disk", loading: false }] });
  render(<><ConversationsTab conversationId="current-chat" onNavigate={() => useAppStore.setState({ projectsOpen: false })} onSetConfirmDialog={vi.fn()} /><ProjectDialogHost /></>);
  fireEvent.click(screen.getByRole("button", { name: "添加项目" }));
  const dialog = screen.getByRole("dialog", { name: "创建项目" });
  expect(useAppStore.getState()).toMatchObject({ projectsOpen: false, projectEditTarget: "create", conversationId: "current-chat", workingDirectory: "C:/original", draft: "keep unsaved" });
  expect(useAppStore.getState().editorTabs[0].content).toBe("unsaved editor");
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(useAppStore.getState().projectEditTarget).toBeNull();
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(useAppStore.getState().draft).toBe("keep unsaved");
});

it("persists project pin and marker changes and the sidebar consumes the named metadata", async () => {
  projects = [{ path: "C:/A", name: "My named project", project_type: "project", last_opened: 1, source_folders: ["C:/A", "C:/B"], pinned: true, named: true }];
  useAppStore.setState({ recentWorkspaces: [{ path: "C:/A", name: "My named project", projectType: "project", lastOpened: 1, sourceFolders: ["C:/A", "C:/B"], pinned: true, named: true }] });
  const page = render(<><ProjectsPage /><ProjectDialogHost /></>);
  fireEvent.click(screen.getByRole("button", { name: "更改 My named project 的标记" }));
  fireEvent.click(screen.getByRole("button", { name: "book", exact: true }));
  await waitFor(() => expect(useAppStore.getState().recentWorkspaces[0].appearance).toEqual({ color: "black", marker: { kind: "icon", icon: "book" } }));
  page.unmount();
  const sidebar = render(<ConversationsTab conversationId="" onSetConfirmDialog={vi.fn()} />);
  expect(screen.getByRole("button", { name: "My named project", exact: true })).toBeTruthy();
  expect(sidebar.container.querySelector(".lucide-book")).toBeTruthy();
  sidebar.unmount(); render(<><ProjectsPage /><ProjectDialogHost /></>);
  fireEvent.click(screen.getByRole("button", { name: "取消置顶项目" }));
  await waitFor(() => expect(useAppStore.getState().recentWorkspaces[0].pinned).toBe(false));
  cleanup(); render(<ConversationsTab conversationId="" onSetConfirmDialog={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "My named project", exact: true })).toBeNull();
});

it("keeps the modal and entered folders when persistence is rejected", async () => {
  useAppStore.setState({ projectEditTarget: "create" });
  mocks.pick.mockResolvedValue("C:/A");
  mocks.fetch.mockResolvedValueOnce(new Response("Source folder is not trusted", { status: 403 }));
  render(<><ProjectsPage /><ProjectDialogHost /></>);
  const dialog = await screen.findByRole("dialog", { name: "创建项目" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "项目名称" }), { target: { value: "Unfinished project" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "添加此电脑上的文件夹" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "添加此电脑上的文件夹" }));
  await within(dialog).findByText("C:/A");
  fireEvent.click(within(dialog).getByRole("button", { name: "创建", exact: true }));
  await within(dialog).findByRole("alert");
  expect(within(dialog).getByRole("textbox", { name: "项目名称" })).toHaveProperty("value", "Unfinished project");
  expect(within(dialog).getByText("C:/A")).toBeTruthy();
  expect(useAppStore.getState().recentWorkspaces).toEqual([]);
});

it("selects a real emoji from the Source catalogue and saves it as the project marker", async () => {
  projects = [{ path: "C:/A", name: "Emoji project", project_type: "project", last_opened: 1, source_folders: ["C:/A"], pinned: true, named: true }];
  useAppStore.setState({ recentWorkspaces: [{ path: "C:/A", name: "Emoji project", projectType: "project", lastOpened: 1, sourceFolders: ["C:/A"], named: true }] });
  render(<><ProjectsPage /><ProjectDialogHost /></>);
  fireEvent.click(screen.getByRole("button", { name: "更改 Emoji project 的标记" }));
  const marker = screen.getByRole("dialog", { name: "项目标记" });
  fireEvent.click(within(marker).getByRole("button", { name: "表情符号" }));
  fireEvent.change(within(marker).getByRole("textbox", { name: "搜索标记" }), { target: { value: "grinning face" } });
  fireEvent.click(await within(marker).findByRole("button", { name: "face grin grinning face", exact: true }));
  await waitFor(() => expect(useAppStore.getState().recentWorkspaces[0].appearance).toEqual({ color: "black", marker: { kind: "emoji", emoji: "😀" } }));
  expect(useAppStore.getState().draft).toBe("keep unsaved");
});

it("toggles ascending/descending sort direction on repeated column clicks while preserving search and expanded rows", () => {
  const projectNames = () => Array.from(document.querySelectorAll(".mc-project-name")).map(el => el.textContent);
  useAppStore.setState({
    isConnected: true,
    recentWorkspacesStatus: "loaded",
    recentWorkspaces: [
      { path: "C:/alpha", name: "Alpha", projectType: "project", lastOpened: 10, sourceFolders: ["C:/alpha"], pinned: true, named: true },
      { path: "C:/beta", name: "Beta", projectType: "project", lastOpened: 20, sourceFolders: ["C:/beta"], pinned: true, named: true },
    ],
    conversations: [
      { id: "chat-alpha-1", title: "Alpha task", workspaceRoot: "C:/alpha", projectId: "C:/alpha", updatedAt: "2026-11-25T00:00:00Z" },
    ],
  });

  render(<ProjectsPage />);
  const nameHeader = screen.getByRole("button", { name: "名称", exact: true });
  const updatedHeader = screen.getByRole("button", { name: "已更新", exact: true });

  expect(projectNames()).toEqual(["Beta", "Alpha"]);
  expect(updatedHeader.getAttribute("aria-pressed")).toBe("true");
  expect(updatedHeader.getAttribute("data-sort-direction")).toBe("descending");
  expect(updatedHeader.querySelector(".mc-projects-sort-icon.is-descending")).toBeTruthy();

  // Keep search filter and manual expansion across sort toggles.
  const search = screen.getByRole("textbox", { name: "搜索项目" }) as HTMLInputElement;
  fireEvent.change(search, { target: { value: "c:/" } });
  fireEvent.click(screen.getAllByRole("button", { name: "展开/折叠项目" })[1]);
  expect(screen.getByRole("button", { name: "Alpha task" })).toBeTruthy();

  fireEvent.click(updatedHeader);
  expect(projectNames()).toEqual(["Alpha", "Beta"]);
  expect(updatedHeader.getAttribute("data-sort-direction")).toBe("ascending");
  expect(updatedHeader.querySelector(".mc-projects-sort-icon.is-descending")).toBeNull();
  expect(screen.getByRole("button", { name: "Alpha task" })).toBeTruthy();
  expect(search.value).toBe("c:/");

  fireEvent.click(updatedHeader);
  expect(projectNames()).toEqual(["Beta", "Alpha"]);
  expect(updatedHeader.getAttribute("data-sort-direction")).toBe("descending");

  nameHeader.focus();
  fireEvent.click(nameHeader);
  expect(projectNames()).toEqual(["Alpha", "Beta"]);
  expect(nameHeader.getAttribute("aria-pressed")).toBe("true");
  expect(nameHeader.getAttribute("data-sort-direction")).toBe("ascending");
  expect(nameHeader.querySelector(".mc-projects-sort-icon")).toBeTruthy();
  expect(updatedHeader.querySelector(".mc-projects-sort-icon")).toBeNull();

  fireEvent.click(nameHeader);
  expect(projectNames()).toEqual(["Beta", "Alpha"]);
  expect(nameHeader.getAttribute("data-sort-direction")).toBe("descending");
  expect(nameHeader.querySelector(".mc-projects-sort-icon.is-descending")).toBeTruthy();

  fireEvent.click(nameHeader);
  expect(projectNames()).toEqual(["Alpha", "Beta"]);
  expect(nameHeader.getAttribute("data-sort-direction")).toBe("ascending");
});

it("shows localized empty, no-match, and no-chats states without mislabeling loading or error as empty", () => {
  useAppStore.setState({ isConnected: false, connectionPhase: "connecting", recentWorkspacesStatus: "idle", recentWorkspaces: [] });
  const view = render(<ProjectsPage />);
  expect(screen.getByRole("status").textContent).toBe("正在加载项目…");
  expect(screen.queryByText("暂无项目")).toBeNull();

  act(() => useAppStore.setState({ recentWorkspacesStatus: "error", recentWorkspacesError: "连接项目服务超时" }));
  expect(screen.getByRole("alert").textContent).toContain("连接项目服务超时");
  expect(screen.queryByText("暂无项目")).toBeNull();
  mocks.sendRecent.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(mocks.sendRecent).toHaveBeenCalledWith({ type: "workspace.recent" }, { silent: true });

  act(() => useAppStore.setState({ isConnected: true, connectionPhase: "connected", recentWorkspacesStatus: "loaded", recentWorkspaces: [] }));
  expect(screen.getByRole("status").textContent).toBe("暂无项目");

  act(() => useAppStore.setState({
    recentWorkspaces: [{ path: "C:/alpha", name: "Alpha", projectType: "project", lastOpened: 10, sourceFolders: ["C:/alpha"], pinned: true, named: true }],
  }));
  const search = screen.getByRole("textbox", { name: "搜索项目" });
  fireEvent.change(search, { target: { value: "UNMATCHED AUDIT STRING" } });
  expect(screen.getByRole("status").textContent).toBe("没有匹配的项目或聊天");

  fireEvent.change(search, { target: { value: "" } });
  const toggle = screen.getByRole("button", { name: "展开/折叠项目" });
  fireEvent.click(toggle);
  const regionId = toggle.getAttribute("aria-controls");
  expect(regionId).toBeTruthy();
  const region = document.getElementById(regionId!);
  expect(region?.textContent).toContain("暂无聊天");

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("暂无聊天")).toBeTruthy();
});

it("matches loaded chat titles in search, auto-expands matching chats only, and excludes archived/side chats", () => {
  useAppStore.setState({
    isConnected: true,
    recentWorkspacesStatus: "loaded",
    recentWorkspaces: [
      { path: "C:/alpha", name: "Alpha", projectType: "project", lastOpened: 10, sourceFolders: ["C:/alpha", "C:/alpha-extra"], pinned: true, named: true },
      { path: "C:/beta", name: "Beta", projectType: "project", lastOpened: 20, sourceFolders: ["C:/beta"], pinned: true, named: true },
    ],
    conversations: [
      { id: "chat-zircon", title: "Zircon investigation", workspaceRoot: "C:/alpha", projectId: "C:/alpha", updatedAt: "2026-11-25T00:00:00Z" },
      { id: "chat-other", title: "Unrelated note", workspaceRoot: "C:/alpha", projectId: "C:/alpha", updatedAt: "2026-11-25T00:00:00Z" },
      { id: "chat-archived", title: "Zircon archived", workspaceRoot: "C:/beta", projectId: "C:/beta", archived: true, updatedAt: "2026-11-25T00:00:00Z" },
      { id: "chat-side", title: "Zircon side thread", workspaceRoot: "C:/beta", projectId: "C:/beta", attachedToThreadId: "parent-1", updatedAt: "2026-11-25T00:00:00Z" },
    ],
  });

  render(<ProjectsPage />);
  const search = screen.getByRole("textbox", { name: "搜索项目" });

  // Case-insensitive search by chat title retains owning project and auto-expands matching chat only.
  fireEvent.change(search, { target: { value: "zircon" } });
  expect(screen.getByRole("button", { name: "Alpha", exact: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Beta", exact: true })).toBeNull();
  expect(screen.getByRole("button", { name: "Zircon investigation" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Unrelated note" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Zircon archived" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Zircon side thread" })).toBeNull();

  // Secondary source folder path still matches project without forcing expansion.
  fireEvent.change(search, { target: { value: "alpha-extra" } });
  expect(screen.getByRole("button", { name: "Alpha", exact: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Zircon investigation" })).toBeNull();

  // Clearing search restores full project list and unexpanded manual state.
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.getByRole("button", { name: "Alpha", exact: true })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Beta", exact: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Zircon investigation" })).toBeNull();
});

it("identifies the primary folder, lets keyboard/pointer users promote another source to primary, and uses it for new chats", async () => {
  projects = [
    { path: "C:/A", name: "Multi project", project_type: "project", last_opened: 10, source_folders: ["C:/A"], pinned: true, named: true },
  ];
  useAppStore.setState({
    isConnected: true,
    recentWorkspacesStatus: "loaded",
    recentWorkspaces: [{ path: "C:/A", name: "Multi project", projectType: "project", lastOpened: 10, sourceFolders: ["C:/A"], pinned: true, named: true }],
    conversations: [{ id: "legacy-chat", title: "Existing Alpha chat", workspaceRoot: "C:/A", projectId: "C:/A", updatedAt: "2026-11-25T00:00:00Z" }],
  });

  render(<><ProjectsPage /><ProjectDialogHost /></>);

  // Single-source project hides multi-source primary controls.
  fireEvent.click(screen.getByRole("button", { name: "项目操作" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
  let dialog = await screen.findByRole("dialog", { name: "编辑项目" });
  expect(within(dialog).queryByText("主文件夹")).toBeNull();
  expect(within(dialog).queryByRole("button", { name: /设为主文件夹/ })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));

  // Switch to two source folders and verify cancel preserves persisted order.
  projects[0].source_folders = ["C:/A", "C:/B"];
  act(() => {
    useAppStore.setState({
      recentWorkspaces: [{ path: "C:/A", name: "Multi project", projectType: "project", lastOpened: 10, sourceFolders: ["C:/A", "C:/B"], pinned: true, named: true }],
    });
  });

  fireEvent.click(screen.getByRole("button", { name: "项目操作" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
  dialog = await screen.findByRole("dialog", { name: "编辑项目" });
  expect(within(dialog).getByText("主文件夹")).toBeTruthy();
  expect(within(dialog).getByText(/AGENTS\.md、config\.toml 和技能文件/)).toBeTruthy();

  const makeBPrimary = within(dialog).getByRole("button", { name: "将 B 设为主文件夹" });
  makeBPrimary.focus();
  expect(document.activeElement).toBe(makeBPrimary);
  fireEvent.click(makeBPrimary);
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(useAppStore.getState().recentWorkspaces[0].sourceFolders).toEqual(["C:/A", "C:/B"]);

  // Reopen, promote C:/B to primary, and save.
  fireEvent.click(screen.getByRole("button", { name: "项目操作" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
  dialog = await screen.findByRole("dialog", { name: "编辑项目" });
  fireEvent.click(within(dialog).getByRole("button", { name: "将 B 设为主文件夹" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "保存", exact: true }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "编辑项目" })).toBeNull());
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({
    path: "C:/A",
    name: "Multi project",
    source_folders: ["C:/B", "C:/A"],
    appearance: null,
  });
  expect(useAppStore.getState().recentWorkspaces[0].sourceFolders).toEqual(["C:/B", "C:/A"]);

  // Existing chats stay grouped under the project, and a new chat binds C:/B as cwd.
  fireEvent.click(screen.getByRole("button", { name: "展开/折叠项目" }));
  expect(screen.getByRole("button", { name: "Existing Alpha chat" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "在项目中开始新聊天" }));
  expect(useAppStore.getState().workingDirectory).toBe("C:/B");
});
