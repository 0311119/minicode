/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n";
import { WorktreesTab } from "./WorktreesTab";
const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../protocol/api", async load => ({ ...await load<typeof import("../protocol/api")>(),
  apiBase: () => "http://worktrees.test", authHeaders: () => ({}), fetchWithTimeout: mocks.fetch }));
const preferences = { default_creation_preference: "ask", confirm_before_delete: true, worktree_root: "", default_worktree_root: "C:/worktrees", auto_cleanup_enabled: true, keep_count: 15, upstream_refresh_mode: "never" };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const snapshot = (url: URL) => response(url.pathname.endsWith("/managed") ? { worktrees: [] } : url.pathname.endsWith("/repositories") ? { repositories: [] } : preferences);
const toggle = () => screen.getByRole("switch", { name: "创建工作树前始终获取上游更新" });
afterEach(() => { cleanup(); mocks.fetch.mockReset(); });

const ready = () => waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toHaveProperty("disabled", false));
const managedTree = { path: "/managed/tree", repo_root: "/projects/repo", branch: "audit", pinned: false, conversation_ids: [], can_remove: true, protection_reason: "" };

it("saves each creation choice without resetting independent preferences", async () => {
  let current = { ...preferences };
  mocks.fetch.mockImplementation(async (url, init) => {
    if (init?.method === "PUT") { current = { ...current, ...JSON.parse(init.body) }; return response(current); }
    return url.pathname === "/api/settings/worktrees" ? response(current) : snapshot(url);
  });
  render(<WorktreesTab />); await ready();
  for (const [value, label] of [["always", "始终允许"], ["dirty", "工作区有未提交更改时允许"], ["never", "从不创建"], ["ask", "需要时询问"]]) {
    fireEvent.click(screen.getByRole("button", { name: /^为编辑创建工作树，/ }));
    fireEvent.click(screen.getByRole("option", { name: label }));
    await waitFor(() => expect(current.default_creation_preference).toBe(value));
    await waitFor(() => expect(screen.getByRole("button", { name: /^为编辑创建工作树，/ })).toHaveProperty("disabled", false));
  }
  expect(current.confirm_before_delete).toBe(true);
  expect(current.keep_count).toBe(15);
  expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method !== "PUT")).toHaveLength(3);
});

it("writes repository identity and resets only its override to inherit", async () => {
  const repository = { host_id: "local", root: "/one/repo", common_dir: "/one/repo/.git" };
  const other = { host_id: "local", root: "/two/repo", common_dir: "/two/repo/.git" };
  let rows = [{ repository, preference: null as string | null, cwd: "/one/repo/linked" }, { repository: other, preference: "never", cwd: null }];
  mocks.fetch.mockImplementation(async (url, init) => {
    if (url.pathname.endsWith("/repositories")) {
      if (init?.method === "PUT") { const request = JSON.parse(init.body); expect(request.repository).toEqual(repository); expect(request.cwd).toBe("/one/repo/linked"); rows = rows.map(row => row.repository.common_dir === request.repository.common_dir ? { ...row, preference: request.preference } : row); }
      return response({ repositories: rows });
    }
    return snapshot(url);
  });
  render(<WorktreesTab />); await ready();
  fireEvent.click(screen.getByRole("button", { name: "仓库规则 · 已保存 1 项" }));
  expect(screen.getByText("/one/repo")).toBeTruthy(); expect(screen.getByText("/two/repo")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^\/one\/repo 的工作树偏好，/ }));
  fireEvent.click(screen.getByRole("option", { name: "始终允许" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "将 /one/repo 重置为默认值" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "将 /one/repo 重置为默认值" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "将 /one/repo 重置为默认值" })).toBeNull());
  expect(rows.map(row => row.preference)).toEqual([null, "never"]);
  expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => JSON.parse(init.body).preference)).toEqual(["always", null]);
});

it.each([false, true])("only persists don't ask again and removes after confirmation (confirm=%s)", async confirm => {
  let current = { ...preferences }, trees = [managedTree];
  mocks.fetch.mockImplementation(async (url, init) => {
    if (init?.method === "PUT") { current = { ...current, ...JSON.parse(init.body) }; return response(current); }
    if (init?.method === "POST") { expect(JSON.parse(init.body)).toEqual({ path: managedTree.path }); trees = []; return response({ removed: true }); }
    if (url.pathname.endsWith("/managed")) return response({ worktrees: trees });
    return url.pathname === "/api/settings/worktrees" ? response(current) : snapshot(url);
  });
  render(<WorktreesTab />); await ready();
  const summary = screen.getByText("repo · audit").closest("details")!; summary.open = true;
  fireEvent.click(screen.getByRole("button", { name: "删除", exact: true }));
  const dialog = await screen.findByRole("dialog", { name: "删除此工作树？" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "不再询问" }));
  fireEvent.click(within(dialog).getByRole("button", { name: confirm ? "删除工作树" : "取消", exact: true }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  if (confirm) {
    await waitFor(() => expect(screen.queryByText("repo · audit")).toBeNull());
    expect(current.confirm_before_delete).toBe(false);
    expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "PUT" || init?.method === "POST").map(([, init]) => init.method)).toEqual(["PUT", "POST"]);
  } else expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "PUT" || init?.method === "POST")).toHaveLength(0);
});

it.each([["Worktree has local changes", "工作树有未提交的更改，无法删除。"], ["Removal rejected by host", "Removal rejected by host"]])("uses the persisted deletion preference while keeping server removal protections (%s)", async (error, expected) => {
  mocks.fetch.mockImplementation(async (url, init) => {
    if (init?.method === "POST") return response({ removed: false, error });
    if (url.pathname.endsWith("/managed")) return response({ worktrees: [managedTree] });
    return url.pathname === "/api/settings/worktrees" ? response({ ...preferences, confirm_before_delete: false }) : snapshot(url);
  });
  render(<WorktreesTab />); await ready();
  screen.getByText("repo · audit").closest("details")!.open = true;
  fireEvent.click(screen.getByRole("button", { name: "删除", exact: true }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(expected));
  expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.getByText("repo · audit")).toBeTruthy();
});

it("owns one deletion through confirmation and releases it on cancellation", async () => {
  mocks.fetch.mockImplementation(async url => url.pathname.endsWith("/managed") ? response({ worktrees: [managedTree] }) : snapshot(url));
  render(<WorktreesTab />); await ready();
  screen.getByText("repo · audit").closest("details")!.open = true;
  const remove = screen.getByRole("button", { name: "删除", exact: true });
  fireEvent.click(remove); fireEvent.click(remove);
  const dialog = await screen.findByRole("dialog", { name: "删除此工作树？" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(remove).toHaveProperty("disabled", true);
  fireEvent.click(within(dialog).getByRole("button", { name: "取消", exact: true }));
  await waitFor(() => expect(remove).toHaveProperty("disabled", false));
  fireEvent.click(remove);
  const next = await screen.findByRole("dialog", { name: "删除此工作树？" });
  fireEvent.click(within(next).getByRole("button", { name: "取消", exact: true }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});

it.each(["unmount", "deactivate"])("does not apply a late confirmation after %s", async lifecycle => {
  mocks.fetch.mockImplementation(async url => url.pathname.endsWith("/managed") ? response({ worktrees: [managedTree] }) : snapshot(url));
  const view = render(<WorktreesTab />); await ready();
  screen.getByText("repo · audit").closest("details")!.open = true;
  fireEvent.click(screen.getByRole("button", { name: "删除", exact: true }));
  const dialog = await screen.findByRole("dialog", { name: "删除此工作树？" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "不再询问" }));
  if (lifecycle === "unmount") view.unmount();
  else { view.rerender(<WorktreesTab active={false} />); view.rerender(<WorktreesTab active />); }
  fireEvent.click(within(dialog).getByRole("button", { name: "删除工作树", exact: true }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "PUT" || init?.method === "POST")).toHaveLength(0);
});

it("does not scan the worktree inventory again after a settled preference-only write", async () => {
  mocks.fetch.mockImplementation(async (url, init) => init?.method === "PUT"
    ? response({ ...preferences, ...JSON.parse(init.body) }) : snapshot(url));
  render(<WorktreesTab />);
  await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toHaveProperty("disabled", false));
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
  expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method !== "PUT")).toHaveLength(3);
});

it.each([false, true])("retires reopened reads and preserves the write outcome (failure=%s)", async failed => {
  let finishWrite!: (response: Response) => void;
  const reads: ((response: Response) => void)[] = [];
  let count = 0;
  mocks.fetch.mockImplementation(async (url, init) => init?.method === "PUT"
    ? new Promise<Response>(resolve => { finishWrite = resolve; })
    : ++count <= 3 ? snapshot(url) : new Promise<Response>(resolve => { reads.push(resolve); }));
  const view = render(<WorktreesTab />);
  await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toHaveProperty("disabled", false));
  fireEvent.click(toggle());
  view.rerender(<WorktreesTab active={false} />);
  view.rerender(<WorktreesTab active />);
  const signal = mocks.fetch.mock.calls[4][1].signal as AbortSignal;
  await act(async () => finishWrite(failed ? response({ detail: "Preference write denied" }, 403) : response({ ...preferences, upstream_refresh_mode: "best-effort" })));
  expect(signal.aborted).toBe(true);
  await act(async () => { reads[0](response({ detail: "Obsolete reopened read" }, 503)); reads[1](response({ worktrees: [] })); reads[2](response({ repositories: [] })); });
  expect(toggle().getAttribute("aria-checked")).toBe(String(!failed));
  if (failed) expect(screen.getByRole("alert").textContent).toContain("Preference write denied");
  else expect(screen.queryByRole("alert")).toBeNull();
});

it("labels retain count cleanly, saves keep_count updates, and shows snapshot scope tooltip without toggling auto cleanup", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  let current = { ...preferences };
  mocks.fetch.mockImplementation(async (url, init) => {
    if (init?.method === "PUT") { current = { ...current, ...JSON.parse(init.body) }; return response(current); }
    return url.pathname === "/api/settings/worktrees" ? response(current) : snapshot(url);
  });
  try {
    const view = render(<WorktreesTab />); await ready();
    expect(screen.getByText("先保存一份恢复快照")).toBeTruthy();
    expect(screen.getByText("较旧的工作树会自动删除。已置顶或进行中的聊天所用的工作树会保留。")).toBeTruthy();

    const keepInput = screen.getByRole("spinbutton", { name: "保留的工作树数量" }) as HTMLInputElement;
    fireEvent.change(keepInput, { target: { value: "18" } });
    fireEvent.blur(keepInput);
    await waitFor(() => expect(current.keep_count).toBe(18));

    const autoCleanupSwitch = screen.getByRole("switch", { name: "自动删除旧工作树" });
    expect(autoCleanupSwitch.getAttribute("aria-checked")).toBe("true");
    const infoButton = screen.getByRole("button", { name: "关于恢复快照" });
    fireEvent.click(infoButton);
    const tip = await screen.findByRole("tooltip");
    expect(tip.textContent).toContain("在原仓库中保存本地提交和当前文件更改");
    expect(autoCleanupSwitch.getAttribute("aria-checked")).toBe("true");
    expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "PUT" && "auto_cleanup_enabled" in JSON.parse(String(init.body)))).toHaveLength(0);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());

    view.rerender(<LanguageProvider locale="en-US"><WorktreesTab /></LanguageProvider>);
    expect(screen.getByText("Saves a recovery snapshot first")).toBeTruthy();
    expect(screen.getByRole("button", { name: "About recovery snapshots" })).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "Number of worktrees to keep" })).toBeTruthy();
    expect(screen.getByText("Older worktrees are deleted automatically. Pinned or active chats keep theirs.")).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps worktree root input editable and uncommitted across IME Enter (isComposing and keyCode 229)", async () => {
  let current = { ...preferences };
  mocks.fetch.mockImplementation(async (url, init) => {
    if (init?.method === "PUT") { current = { ...current, ...JSON.parse(init.body) }; return response(current); }
    return snapshot(url);
  });
  render(<WorktreesTab />); await ready();
  const rootInput = screen.getByRole("textbox", { name: "工作树根目录" }) as HTMLInputElement;
  const candidate = "/audit/工作树根目录/完整中文候选未确认";
  fireEvent.change(rootInput, { target: { value: candidate } });
  rootInput.focus();

  for (const composition of [{ isComposing: true }, { isComposing: false, keyCode: 229 }] as const) {
    expect(fireEvent.keyDown(rootInput, { key: "Enter", ...composition })).toBe(true);
    expect(rootInput.disabled).toBe(false);
    expect(rootInput.value).toBe(candidate);
    expect(document.activeElement).toBe(rootInput);
    expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
  }

  expect(fireEvent.keyDown(rootInput, { key: "Enter", isComposing: false })).toBe(false);
  await waitFor(() => expect(current.worktree_root).toBe(candidate));
  expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
});

it("declares and updates dialog trigger accessibility attributes on the auto cleanup toggle", async () => {
  let current = { ...preferences, auto_cleanup_enabled: true };
  let failNextPut = false;
  mocks.fetch.mockImplementation(async (url, init) => {
    if (init?.method === "PUT") {
      if (failNextPut) { failNextPut = false; return response({ detail: "Auto cleanup save failed" }, 500); }
      current = { ...current, ...JSON.parse(init.body) };
      return response(current);
    }
    return url.pathname === "/api/settings/worktrees" ? response(current) : snapshot(url);
  });
  render(<WorktreesTab />); await ready();
  const toggleSwitch = () => screen.getByRole("switch", { name: "自动删除旧工作树" });
  expect(toggleSwitch().getAttribute("aria-checked")).toBe("true");
  expect(toggleSwitch().getAttribute("aria-haspopup")).toBe("dialog");
  expect(toggleSwitch().getAttribute("aria-expanded")).toBe("false");

  // 1. Cancel via button
  toggleSwitch().focus();
  fireEvent.click(toggleSwitch());
  const dialog1 = await screen.findByRole("dialog", { name: "停用工作树自动删除？" });
  expect(toggleSwitch().getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(within(dialog1).getByRole("button", { name: "保持自动删除", exact: true }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(toggleSwitch().getAttribute("aria-expanded")).toBe("false"));
  expect(document.activeElement).toBe(toggleSwitch());

  // 2. Dismiss via Escape
  toggleSwitch().focus();
  fireEvent.click(toggleSwitch());
  const dialog2 = await screen.findByRole("dialog", { name: "停用工作树自动删除？" });
  expect(toggleSwitch().getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(dialog2, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(toggleSwitch().getAttribute("aria-expanded")).toBe("false"));
  expect(document.activeElement).toBe(toggleSwitch());

  // 3. Dismiss via backdrop click
  toggleSwitch().focus();
  fireEvent.click(toggleSwitch());
  const dialog3 = await screen.findByRole("dialog", { name: "停用工作树自动删除？" });
  expect(toggleSwitch().getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(dialog3.parentElement!);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(toggleSwitch().getAttribute("aria-expanded")).toBe("false"));
  expect(document.activeElement).toBe(toggleSwitch());
  expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);

  // 4. Confirm disable -> PUT fails: stays checked with dialog attributes and expanded=false
  failNextPut = true;
  toggleSwitch().focus();
  fireEvent.click(toggleSwitch());
  const dialog4 = await screen.findByRole("dialog", { name: "停用工作树自动删除？" });
  fireEvent.click(within(dialog4).getByRole("button", { name: "停用自动删除", exact: true }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Auto cleanup save failed"));
  expect(toggleSwitch().getAttribute("aria-checked")).toBe("true");
  expect(toggleSwitch().getAttribute("aria-haspopup")).toBe("dialog");
  expect(toggleSwitch().getAttribute("aria-expanded")).toBe("false");

  // 5. Confirm disable -> PUT succeeds: unchecked and clears dialog trigger attributes
  toggleSwitch().focus();
  fireEvent.click(toggleSwitch());
  const dialog5 = await screen.findByRole("dialog", { name: "停用工作树自动删除？" });
  fireEvent.click(within(dialog5).getByRole("button", { name: "停用自动删除", exact: true }));
  await waitFor(() => expect(toggleSwitch().getAttribute("aria-checked")).toBe("false"));
  expect(toggleSwitch().getAttribute("aria-haspopup")).toBeNull();
  expect(toggleSwitch().getAttribute("aria-expanded")).toBeNull();
  expect(current.auto_cleanup_enabled).toBe(false);

  // 6. Re-enable directly without confirmation -> restores closed dialog trigger attributes
  fireEvent.click(toggleSwitch());
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(toggleSwitch().getAttribute("aria-checked")).toBe("true"));
  expect(toggleSwitch().getAttribute("aria-haspopup")).toBe("dialog");
  expect(toggleSwitch().getAttribute("aria-expanded")).toBe("false");
});
