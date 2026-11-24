/* @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ native: null as unknown, fetch: vi.fn(), runtime: { remoteHost: { id: "remote-window", displayName: "Owned remote", kind: "ssh" } } }));
vi.mock("../desktop/runtime", () => ({ desktop: () => mocks.native, runtime: () => mocks.runtime }));
vi.mock("./api", () => ({ apiBase: () => "http://bound-window.test", authHeaders: () => ({ "X-MiniCode-Token": "window-token" }), fetchWithTimeout: mocks.fetch,
  errorMessageFromResponseText: (text: string) => text }));
import { listSettingsHosts, settingsRequest } from "./settings-host";
beforeEach(() => { mocks.native = null; mocks.fetch.mockReset().mockImplementation(async () => Response.json({ feature_enabled: false })); });
afterEach(() => vi.restoreAllMocks());

it("routes selected-host requests through the narrow native API without borrowing another host's credentials", async () => {
  const listHosts = vi.fn(async () => [{ id: "local", displayName: "Local", kind: "local" }]);
  const request = vi.fn(async () => ({ feature_enabled: true }));
  mocks.native = { settings: { listHosts, request } };
  expect(await listSettingsHosts()).toEqual([{ id: "local", displayName: "Local", kind: "local" }]);
  await settingsRequest("local", "update-memory", { enabled: true });
  expect(request).toHaveBeenCalledWith("local", "update-memory", { enabled: true });
  await settingsRequest("local", "read-config", { workspace_root: null });
  await settingsRequest("local", "update-config", { workspace_root: null, scope_id: "user", expected_version: "actual-v1", model_verbosity: null });
  expect(request.mock.calls.slice(1)).toEqual([
    ["local", "read-config", { workspace_root: null }],
    ["local", "update-config", { workspace_root: null, scope_id: "user", expected_version: "actual-v1", model_verbosity: null }],
  ]);
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.runtime.remoteHost.id).toBe("remote-window");
});

it("keeps a browser page on its actual server owner and reports a different-host request", async () => {
  expect(await listSettingsHosts()).toEqual([{ id: "remote-window", displayName: "Owned remote", kind: "ssh" }]);
  await settingsRequest("remote-window", "read-memory");
  expect(String(mocks.fetch.mock.calls[0][0])).toBe("http://bound-window.test/api/settings/memory");
  expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ method: "GET" });
  await expect(settingsRequest("local", "read-memory")).rejects.toThrow("not connected");
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("keeps a projectless config read projectless and forwards the actual cwd and abort signal when provided", async () => {
  const controller = new AbortController();
  await settingsRequest("remote-window", "read-config", { workspace_root: null }, controller.signal);
  const first = new URL(mocks.fetch.mock.calls[0][0]);
  expect(first.pathname).toBe("/api/settings/agent-config");
  expect(first.searchParams.has("workspace_root")).toBe(false);
  expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ method: "GET", signal: controller.signal });
  expect(mocks.fetch.mock.calls[0][1]).not.toHaveProperty("body");
  await settingsRequest("remote-window", "read-config", { workspace_root: "/actual workspace/工程" });
  expect(new URL(mocks.fetch.mock.calls[1][0]).searchParams.get("workspace_root")).toBe("/actual workspace/工程");
});

it("writes only the captured host's config patch with its explicit null cwd and layer version", async () => {
  const patch = { workspace_root: null, scope_id: "user", expected_version: "user-v2", model_verbosity: null };
  await settingsRequest("remote-window", "update-config", patch);
  expect(String(mocks.fetch.mock.calls[0][0])).toBe("http://bound-window.test/api/settings/agent-config");
  expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ method: "PUT", body: JSON.stringify(patch), headers: { "X-MiniCode-Token": "window-token" } });
  await expect(settingsRequest("local", "update-config", patch)).rejects.toThrow("not connected");
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});
