/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OfficialAgentModelPicker } from "./OfficialAgentModelPicker";
import { useAppStore } from "../stores";
import { notifyOfficialAgentsChanged } from "../hooks/useOfficialAgentSelection";
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), sessionId: "session-one", accounts: [] as unknown[] }));
vi.mock("../hooks/useOfficialAccounts", () => ({ useOfficialAccounts: () => ({ connections: mocks.accounts }) }));
vi.mock("../hooks/useWebSocket", () => ({ getWebSocket: () => ({ sessionId: mocks.sessionId }) }));
vi.mock("../protocol/api", async original => ({ ...await original<typeof import("../protocol/api")>(), apiBase: () => "http://fixture.test", fetchWithTimeout: mocks.fetch }));
vi.mock("../overlays/ToastContainer", () => ({ pushToast: mocks.toast }));
const selection = (model = "alpha", label = "Codex") => ({ binding: { connection_id: "official-one", provider: "codex", label, model }, models: [{ id: "alpha", name: "Alpha" }, { id: "beta", name: "Beta" }] });
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const view = () => render(<OfficialAgentModelPicker><button>API model picker</button></OfficialAgentModelPicker>);
const picker = () => screen.getByRole("button", { name: /^官方智能体模型，/ });

it("sends native reasoning separately and clears it explicitly", async () => {
  const initial = { ...selection(), models: [{ id: "alpha", name: "Alpha", reasoning_efforts: ["low", "high"] }] };
  mocks.fetch.mockResolvedValueOnce(response(initial))
    .mockResolvedValueOnce(response({ ...initial, binding: { ...initial.binding, reasoning_effort: "high" } }))
    .mockResolvedValueOnce(response(initial));
  view();
  fireEvent.click(await screen.findByRole("button", { name: /^推理强度，/ }));
  fireEvent.click(screen.getByRole("option", { name: "high", exact: true }));
  await waitFor(() => expect(JSON.parse(mocks.fetch.mock.calls[1][1].body)).toEqual({ model: "alpha", reasoning_effort: "high" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /^推理强度，/ }).textContent).toContain("high"));
  fireEvent.click(screen.getByRole("button", { name: /^推理强度，/ }));
  fireEvent.click(screen.getByRole("option", { name: "默认", exact: true }));
  await waitFor(() => expect(JSON.parse(mocks.fetch.mock.calls[2][1].body)).toEqual({ model: "alpha", reasoning_effort: null }));
});

it("edits official draft reasoning locally and drops it on a model change", async () => {
  const account = { connectionId: "official-one", provider: "codex", label: "Codex", model: "alpha" };
  mocks.accounts = [{ id: account.connectionId, name: "Codex", provider: "codex", enabled: true, can_run: true, state: "ready", auth: { status: "signed_in" },
    models: [{ id: "alpha", name: "Alpha", reasoning_efforts: ["high"] }, { id: "beta", name: "Beta" }] }];
  useAppStore.setState({ conversationId: "", activeConversationDraftId: "draft-native", conversationDrafts: {
    "draft-native": { id: "draft-native", workspaceRoot: "", bindWorkspace: false, appMode: "cowork", permissionMode: "confirm",
      permissionEdited: false, modelSelection: { mode: "default" }, selectionLoading: false, selectionError: null, officialAccount: account } } });
  view();
  fireEvent.click(screen.getByRole("button", { name: /^推理强度，/ }));
  fireEvent.click(screen.getByRole("option", { name: "high", exact: true }));
  expect(useAppStore.getState().conversationDrafts["draft-native"].officialAccount?.reasoning_effort).toBe("high");
  fireEvent.click(picker()); fireEvent.click(screen.getByRole("option", { name: "Beta", exact: true }));
  expect(useAppStore.getState().conversationDrafts["draft-native"].officialAccount).toEqual({ ...account, model: "beta" });
  expect(screen.queryByRole("button", { name: /^推理强度，/ })).toBeNull();
  expect(mocks.fetch).not.toHaveBeenCalled();
});
beforeEach(() => { useAppStore.setState({ conversationId: "thread-one", isConnected: true, pendingConversationSwitchId: null, isStreaming: false,
  modelsOpen: false, settingsOpen: false, skillsMarketplaceOpen: false, projectsOpen: false,
  activeConversationDraftId: null, composerDraftsReady: true }); mocks.sessionId = "session-one"; mocks.accounts = []; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("shows the original API picker only after the current session confirms no official binding", async () => {
  let finish!: (value: Response) => void;
  mocks.fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })); view();
  expect(screen.queryByRole("button", { name: "API model picker" })).toBeNull();
  expect(screen.getByRole("button", { name: "正在读取智能体模型" })).toHaveProperty("disabled", true);
  await act(async () => finish(response({ binding: null, models: [] })));
  expect(screen.getByRole("button", { name: "API model picker" })).toBeTruthy();
  expect(String(mocks.fetch.mock.calls[0][0])).toBe("http://fixture.test/api/official-agents/conversations/thread-one?session_id=session-one");
});

it("uses the official binding API and preserves the selected model on a running-turn rejection", async () => {
  mocks.fetch.mockResolvedValueOnce(response(selection())).mockResolvedValueOnce(response({ detail: "Turn is running" }, 409)); view();
  await screen.findByRole("button", { name: /Codex · Alpha/ });
  expect(screen.queryByRole("button", { name: "API model picker" })).toBeNull();
  fireEvent.click(picker()); fireEvent.click(screen.getByRole("option", { name: "Beta", exact: true }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("Turn is running", "error"));
  expect(picker().textContent).toContain("Codex · Alpha");
  const [, init] = mocks.fetch.mock.calls[1]; expect(init.method).toBe("PATCH"); expect(JSON.parse(init.body)).toEqual({ model: "beta" });
  mocks.fetch.mockResolvedValueOnce(response(selection("beta")));
  fireEvent.click(picker()); fireEvent.click(screen.getByRole("option", { name: "Beta", exact: true }));
  await waitFor(() => expect(picker().textContent).toContain("Codex · Beta"));
});

it("retires the old conversation read and ignores its delayed completion", async () => {
  let old!: (value: Response) => void;
  mocks.fetch.mockReturnValueOnce(new Promise(resolve => { old = resolve; })).mockResolvedValueOnce(response(selection("beta", "Claude Code"))); view();
  act(() => useAppStore.setState({ conversationId: "thread-two" }));
  await screen.findByRole("button", { name: /Claude Code · Beta/ });
  expect(mocks.fetch.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => old(response(selection())));
  expect(picker().textContent).toContain("Claude Code · Beta");
});

it("does not let a previous owner's pending selection override the next conversation", async () => {
  let finish!: (value: Response) => void;
  mocks.fetch.mockResolvedValueOnce(response(selection())).mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(response({ binding: null, models: [] })); view();
  await screen.findByRole("button", { name: /Codex · Alpha/ });
  fireEvent.click(picker()); fireEvent.click(screen.getByRole("option", { name: "Beta", exact: true }));
  await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
  act(() => useAppStore.setState({ conversationId: "thread-two" }));
  await screen.findByRole("button", { name: "API model picker" });
  await act(async () => finish(response(selection("beta"))));
  expect(screen.queryByRole("button", { name: /^官方智能体模型，/ })).toBeNull();
  expect(mocks.toast).not.toHaveBeenCalled();
});

it("reads only while the conversation is visible and disables changing models during a turn", async () => {
  useAppStore.setState({ modelsOpen: true }); mocks.fetch.mockImplementation(async () => response(selection())); view();
  expect(mocks.fetch).not.toHaveBeenCalled();
  act(() => useAppStore.setState({ modelsOpen: false, isStreaming: true }));
  await screen.findByRole("button", { name: /Codex · Alpha/ });
  expect(picker()).toHaveProperty("disabled", true);
  act(() => useAppStore.setState({ settingsOpen: true }));
  expect(mocks.fetch.mock.calls[0][1].signal.aborted).toBe(true);
  expect(mocks.fetch).toHaveBeenCalledOnce();
});

it.each(["disabled", "removed"])("keeps a %s official account attached with an actionable unavailable state", async reason => {
  mocks.fetch.mockResolvedValueOnce(response({ ...selection(), unavailable_reason: reason })); view();
  const button = await screen.findByRole("button", { name: /Codex · Alpha · 不可用/ });
  expect(button).toHaveProperty("disabled", true);
  expect(button.getAttribute("title")).toContain(reason === "removed" ? "账号已移除" : "账号已停用");
  expect(screen.queryByRole("button", { name: "API model picker" })).toBeNull();
  fireEvent.click(button);
  expect(mocks.fetch).toHaveBeenCalledOnce();
});

it("refreshes the current binding after an account change and retires the listener when hidden", async () => {
  mocks.fetch.mockResolvedValueOnce(response(selection())).mockResolvedValueOnce(response({ ...selection("alpha", "Renamed account"), unavailable_reason: "removed" })); view();
  await screen.findByRole("button", { name: /Codex · Alpha/ });
  act(notifyOfficialAgentsChanged);
  await screen.findByRole("button", { name: /Renamed account · Alpha · 不可用/ });
  act(() => useAppStore.setState({ modelsOpen: true }));
  act(notifyOfficialAgentsChanged);
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
});
