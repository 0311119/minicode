/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorktreesTab } from "./WorktreesTab";
const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../protocol/api", async load => ({ ...await load<typeof import("../protocol/api")>(),
  apiBase: () => "http://worktrees.test", authHeaders: () => ({}), fetchWithTimeout: mocks.fetch }));
const preferences = { worktree_root: "", default_worktree_root: "C:/worktrees", auto_cleanup_enabled: true, keep_count: 15, upstream_refresh_mode: "never" };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const snapshot = (url: URL) => response(url.pathname.endsWith("/managed") ? { worktrees: [] } : preferences);
const toggle = () => screen.getByRole("switch", { name: "创建工作树前始终获取上游更新" });
afterEach(() => { cleanup(); mocks.fetch.mockReset(); });

it("does not scan the worktree inventory again after a settled preference-only write", async () => {
  mocks.fetch.mockImplementation(async (url, init) => init?.method === "PUT"
    ? response({ ...preferences, ...JSON.parse(init.body) }) : snapshot(url));
  render(<WorktreesTab />);
  await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toHaveProperty("disabled", false));
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
  expect(mocks.fetch.mock.calls.filter(([, init]) => init?.method !== "PUT")).toHaveLength(2);
});

it.each([false, true])("retires reopened reads and preserves the write outcome (failure=%s)", async failed => {
  let finishWrite!: (response: Response) => void;
  const reads: ((response: Response) => void)[] = [];
  let count = 0;
  mocks.fetch.mockImplementation(async (url, init) => init?.method === "PUT"
    ? new Promise<Response>(resolve => { finishWrite = resolve; })
    : ++count <= 2 ? snapshot(url) : new Promise<Response>(resolve => { reads.push(resolve); }));
  const view = render(<WorktreesTab />);
  await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toHaveProperty("disabled", false));
  fireEvent.click(toggle());
  view.rerender(<WorktreesTab active={false} />);
  view.rerender(<WorktreesTab active />);
  const signal = mocks.fetch.mock.calls[3][1].signal as AbortSignal;
  await act(async () => finishWrite(failed ? response({ detail: "Preference write denied" }, 403) : response({ ...preferences, upstream_refresh_mode: "best-effort" })));
  expect(signal.aborted).toBe(true);
  await act(async () => { reads[0](response({ detail: "Obsolete reopened read" }, 503)); reads[1](response({ worktrees: [] })); });
  expect(toggle().getAttribute("aria-checked")).toBe(String(!failed));
  if (failed) expect(screen.getByRole("alert").textContent).toContain("Preference write denied");
  else expect(screen.queryByRole("alert")).toBeNull();
});
