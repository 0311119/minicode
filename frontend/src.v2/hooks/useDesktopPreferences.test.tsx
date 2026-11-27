/* @vitest-environment jsdom */
import { StrictMode } from "react";
import { act, cleanup, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopPreferences, DesktopPreferenceTargets } from "../desktop/runtime";
import { useDesktopPreferences } from "./useDesktopPreferences";
import { useDesktopPreferenceTargets } from "./useDesktopPreferenceTargets";
import { useDesktopBehaviorPreferences } from "./useDesktopBehaviorPreferences";
import { useAppStore } from "../stores";
import { flushComposerDrafts } from "../stores/composer-drafts";
import { defaultWorkbenchPreferences, useDesktopDictationPreferences } from "../lib/workbench-preferences";
import { pushToast } from "../overlays/ToastContainer";

vi.mock("../overlays/ToastContainer", () => ({ pushToast: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function bindNative(platform = "linux") {
  const initial = { ...defaultWorkbenchPreferences, fileOpenTarget: "minicode", fileOpenTargetPerPath: {}, showBottomPanel: true,
    defaultTerminalLocation: "bottom", composerPlainTextMode: false, primaryNumberShortcutTarget: "tabs",
    dockIconPreference: "app-default", useFontSmoothing: true } as DesktopPreferences;
  const listeners = new Set<(value: DesktopPreferences) => void>();
  const stop = vi.fn();
  const onChanged = vi.fn((listener: (value: DesktopPreferences) => void) => {
    listeners.add(listener); return () => { listeners.delete(listener); stop(); };
  });
  const get = vi.fn(async () => initial), set = vi.fn(async () => initial);
  const getTargets = vi.fn(async (): Promise<DesktopPreferenceTargets> => ({ fileOpenTargets: [], terminalShellTargets: [] }));
  window.__MINICODE_RUNTIME__ = { desktop: { preferences: { get, set, getTargets, onChanged }, platformInfo: { isDesktop: true, platform, arch: "arm64" } } } as never;
  return { initial, get, set, getTargets, onChanged, stop, listeners, emit: (value: DesktopPreferences) => listeners.forEach(listener => listener(value)) };
}

afterEach(() => {
  cleanup(); delete window.__MINICODE_RUNTIME__; vi.clearAllMocks(); vi.restoreAllMocks();
  for (const element of [document.documentElement, document.body]) element.style.removeProperty("-webkit-font-smoothing");
});

it("shares one native read and subscription across StrictMode consumers and keeps a live change over a late snapshot", async () => {
  const native = bindNative(), initial = deferred<DesktopPreferences>();
  native.get.mockReturnValue(initial.promise);
  const a = renderHook(useDesktopPreferences, { wrapper: StrictMode });
  const b = renderHook(useDesktopPreferences);
  expect(native.get).toHaveBeenCalledTimes(1);
  expect(native.listeners.size).toBe(1);
  const changed = { ...native.initial, showBottomPanel: false };
  act(() => native.emit(changed));
  await act(async () => initial.resolve(native.initial));
  expect(a.result.current.preferences).toBe(changed);
  expect(b.result.current.preferences).toBe(changed);
  a.unmount();
  expect(native.listeners.size).toBe(1);
  b.unmount();
  expect(native.listeners.size).toBe(0);
});

it("retains the real committed values when an overlapping write fails", async () => {
  const native = bindNative();
  const view = renderHook(useDesktopPreferences);
  await waitFor(() => expect(view.result.current.preferences).toBe(native.initial));
  const first = deferred<DesktopPreferences>(), second = deferred<DesktopPreferences>();
  native.set.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  let a!: Promise<void>, b!: Promise<void>;
  act(() => { a = view.result.current.update({ showBottomPanel: false }); b = view.result.current.update({ showBottomPanel: true }); });
  const saved = { ...native.initial, showBottomPanel: false };
  await act(async () => { native.emit(saved); first.resolve(saved); await a; });
  await act(async () => { second.reject(new Error("Actual disk error")); await b; });
  expect(view.result.current.preferences).toBe(saved);
  expect(pushToast).toHaveBeenCalledWith("Actual disk error", "error");
});

it("applies committed macOS smoothing to html and body while failed saves retain styles and drafts", async () => {
  const native = bindNative("darwin");
  // jsdom does not store this WebKit declaration. Verify the real browser
  // style commands at their native boundary and retain the committed-save chain.
  const styles = [document.documentElement, document.body].map(element => ({
    set: vi.spyOn(element.style, "setProperty"), remove: vi.spyOn(element.style, "removeProperty"),
  }));
  useAppStore.setState({ draft: "Keep this unsent appearance draft" });
  const view = renderHook(() => { useDesktopBehaviorPreferences(); return useDesktopPreferences(); });
  await waitFor(() => expect(view.result.current.preferences).toBe(native.initial));
  await act(async () => { await flushComposerDrafts(); });
  const authored = useAppStore.getState();
  for (const style of styles) expect(style.set).toHaveBeenCalledExactlyOnceWith("-webkit-font-smoothing", "antialiased");
  const saving = deferred<DesktopPreferences>(); native.set.mockReturnValueOnce(saving.promise);
  let saved!: Promise<void>;
  act(() => { saved = view.result.current.update({ useFontSmoothing: false }); });
  for (const style of styles) {
    expect(style.set).toHaveBeenCalledTimes(1);
    style.remove.mockClear();
  }
  const off = { ...native.initial, useFontSmoothing: false };
  await act(async () => { native.emit(off); saving.resolve(off); await saved; });
  for (const style of styles) {
    expect(style.remove).toHaveBeenCalledExactlyOnceWith("-webkit-font-smoothing");
    style.set.mockClear(); style.remove.mockClear();
  }
  native.set.mockRejectedValueOnce(new Error("Actual font smoothing disk error"));
  await act(async () => { await view.result.current.update({ useFontSmoothing: true }); });
  expect(view.result.current.preferences).toBe(off);
  expect(pushToast).toHaveBeenCalledWith("Actual font smoothing disk error", "error");
  for (const style of styles) {
    expect(style.set).not.toHaveBeenCalled();
    expect(style.remove).not.toHaveBeenCalled();
  }
  expect(useAppStore.getState()).toBe(authored);
  expect(useAppStore.getState().draft).toBe("Keep this unsent appearance draft");
  expect("useFontSmoothing" in authored.workbenchPreferences).toBe(false);
});

it("removes the inline smoothing declaration outside macOS without writing auto", async () => {
  bindNative("linux");
  for (const element of [document.documentElement, document.body]) element.style.setProperty("-webkit-font-smoothing", "antialiased");
  const view = renderHook(() => { useDesktopBehaviorPreferences(); return useDesktopPreferences(); });
  await waitFor(() => expect(view.result.current.preferences?.useFontSmoothing).toBe(true));
  for (const element of [document.documentElement, document.body]) expect(element.style.getPropertyValue("-webkit-font-smoothing")).toBe("");
});

it("clears an initial read error when a real native change arrives", async () => {
  const native = bindNative();
  native.get.mockRejectedValueOnce(new Error("Actual native read error"));
  const view = renderHook(useDesktopPreferences);
  await waitFor(() => expect(view.result.current.error).toContain("Actual native read error"));
  act(() => native.emit(native.initial));
  expect(view.result.current.error).toBe("");
  expect(view.result.current.preferences).toBe(native.initial);
});

it("discovers targets only while visible, refreshes on focus, and ignores a hidden lifetime's response", async () => {
  const native = bindNative(), obsolete = deferred<DesktopPreferenceTargets>();
  const view = renderHook(({ active }) => useDesktopPreferenceTargets(active), { initialProps: { active: false } });
  fireEvent.focus(window);
  expect(native.getTargets).not.toHaveBeenCalled();
  native.getTargets.mockReturnValueOnce(obsolete.promise);
  view.rerender({ active: true });
  expect(native.getTargets).toHaveBeenCalledTimes(1);
  view.rerender({ active: false });
  await act(async () => obsolete.resolve({ fileOpenTargets: [{ id: "cursor", label: "Obsolete", kind: "editor" }], terminalShellTargets: [] }));
  expect(view.result.current.targets).toBeNull();
  view.rerender({ active: true });
  await waitFor(() => expect(view.result.current.targets?.fileOpenTargets).toEqual([]));
  native.getTargets.mockRejectedValueOnce(new Error("Actual discovery error"));
  fireEvent.focus(window);
  await waitFor(() => expect(view.result.current.error).toContain("Actual discovery error"));
  fireEvent.focus(window);
  await waitFor(() => expect(view.result.current.error).toBe(""));
  expect(native.getTargets).toHaveBeenCalledTimes(4);
});

it("does not rewrite workbench state or drafts when an unrelated preference changes", async () => {
  const native = bindNative(), initial = deferred<DesktopPreferences>();
  const preferences: DesktopPreferences = { ...native.initial, defaultTerminalLocation: "right", speechEnabled: true };
  native.get.mockReturnValueOnce(initial.promise);
  useDesktopDictationPreferences();
  useAppStore.setState({ workbenchPreferences: { ...defaultWorkbenchPreferences }, defaultTerminalLocation: "bottom", composerPlainTextMode: false,
    primaryNumberShortcutTarget: "tabs", draft: "Keep this unsent draft", workspaceComposerDrafts: {} });
  const view = renderHook(() => { useDesktopBehaviorPreferences(); return useDesktopPreferences(); });
  expect(native.listeners.size).toBe(1);
  await act(async () => { initial.resolve(preferences); await initial.promise; });
  expect(view.result.current.preferences).toBe(preferences);
  expect(useAppStore.getState().defaultTerminalLocation).toBe("right");
  expect(useAppStore.getState().workbenchPreferences.speechEnabled).toBe(true);
  // Setting the authored draft started a real IndexedDB write. Its completion
  // is separate from the preference change measured below.
  await act(async () => { await flushComposerDrafts(); });
  expect(useAppStore.getState().composerDraftStoragePending).toBe(false);
  const unchanged = useAppStore.getState(), changed = vi.fn(), stop = useAppStore.subscribe(changed);
  try {
    await act(async () => native.emit({ ...preferences, showBottomPanel: false }));
    expect(changed).not.toHaveBeenCalled();
    expect(useAppStore.getState()).toBe(unchanged);
  } finally { stop(); view.unmount(); }
  expect(native.get).toHaveBeenCalledTimes(1);
  expect(native.listeners.size).toBe(0);
  expect(native.stop).toHaveBeenCalledTimes(1);
});

it("retires a pending behavior read before teardown and reads fresh preferences on remount", async () => {
  const native = bindNative(), initial = deferred<DesktopPreferences>(), fresh = deferred<DesktopPreferences>();
  native.get.mockReturnValueOnce(initial.promise).mockReturnValueOnce(fresh.promise);
  const view = renderHook(useDesktopBehaviorPreferences);
  expect(native.listeners.size).toBe(1);
  view.unmount();
  expect(native.listeners.size).toBe(0);
  await act(async () => { await flushComposerDrafts(); });
  const unchanged = useAppStore.getState(), changed = vi.fn(), stop = useAppStore.subscribe(changed);
  try {
    await act(async () => { initial.resolve({ ...native.initial, defaultTerminalLocation: "right", speechEnabled: true }); await initial.promise; });
    const next = renderHook(useDesktopPreferences);
    try {
      expect(next.result.current.preferences).toBeNull();
      expect(native.get).toHaveBeenCalledTimes(2);
      await act(async () => { fresh.resolve(native.initial); await fresh.promise; });
      expect(next.result.current.preferences).toBe(native.initial);
      expect(changed).not.toHaveBeenCalled();
      expect(useAppStore.getState()).toBe(unchanged);
    } finally { next.unmount(); }
  } finally { stop(); }
  expect(native.listeners.size).toBe(0);
  expect(native.stop).toHaveBeenCalledTimes(2);
});


it("retains authored legacy composer behavior until the host commits a shared preference", async () => {
  const native = bindNative();
  useAppStore.getState().setSendShortcut("cmdIfMultiline");
  useAppStore.getState().setFollowUpBehavior("steer");
  useAppStore.setState({ draft: "Unsent composer settings draft" });
  const view = renderHook(() => { useDesktopBehaviorPreferences(); return useDesktopPreferences(); });
  await waitFor(() => expect(view.result.current.preferences).toBe(native.initial));
  expect(useAppStore.getState()).toMatchObject({ sendShortcut: "cmdIfMultiline", followUpBehavior: "steer" });
  expect(native.set).not.toHaveBeenCalled();
  act(() => native.emit({ ...native.initial, showBottomPanel: false }));
  expect(useAppStore.getState()).toMatchObject({ sendShortcut: "cmdIfMultiline", followUpBehavior: "steer" });
  const committed = { ...native.initial, sendShortcut: "mod-enter", followUpBehavior: "queue" } as DesktopPreferences;
  act(() => native.emit(committed));
  expect(useAppStore.getState()).toMatchObject({ sendShortcut: "mod-enter", followUpBehavior: "queue", draft: "Unsent composer settings draft" });
  expect(localStorage.getItem("minicode.composer.sendShortcut")).toBe("mod-enter");
  expect(localStorage.getItem("minicode.composer.followUpBehavior")).toBe("queue");
  native.set.mockRejectedValueOnce(new Error("Composer preference disk error"));
  await act(async () => { await view.result.current.update({ sendShortcut: "enter", followUpBehavior: "steer" }); });
  expect(useAppStore.getState()).toMatchObject({ sendShortcut: "mod-enter", followUpBehavior: "queue", draft: "Unsent composer settings draft" });
  expect(localStorage.getItem("minicode.composer.sendShortcut")).toBe("mod-enter");
  expect(pushToast).toHaveBeenCalledWith("Composer preference disk error", "error");
});

it("hydrates composer behavior from shared host preferences after opening another window", async () => {
  const native = bindNative();
  const saved = { ...native.initial, sendShortcut: "enter", followUpBehavior: "steer" } as DesktopPreferences;
  native.get.mockResolvedValueOnce(saved);
  useAppStore.setState({ sendShortcut: "mod-enter", followUpBehavior: "queue" });
  renderHook(useDesktopBehaviorPreferences);
  await waitFor(() => expect(useAppStore.getState()).toMatchObject({ sendShortcut: "enter", followUpBehavior: "steer" }));
  expect(native.set).not.toHaveBeenCalled();
});

it("suppresses toast notifications and rethrows when update is called with silent and rethrow", async () => {
  const native = bindNative();
  const view = renderHook(useDesktopPreferences);
  await waitFor(() => expect(view.result.current.preferences).toBe(native.initial));
  const diskError = new Error("Raw host IPC error");
  native.set.mockRejectedValueOnce(diskError);
  let caught: unknown;
  await act(async () => {
    try {
      await view.result.current.update({ showBottomPanel: false }, { silent: true, rethrow: true });
    } catch (error) {
      caught = error;
    }
  });
  expect(caught).toBe(diskError);
  expect(pushToast).not.toHaveBeenCalled();
  expect(view.result.current.preferences).toBe(native.initial);
});

it("tracks per-key pendingKeys during in-flight updates and clears them after resolve and reject without blocking unrelated keys", async () => {
  const native = bindNative();
  const view = renderHook(useDesktopPreferences);
  await waitFor(() => expect(view.result.current.preferences).toBe(native.initial));
  expect(view.result.current.pendingKeys.size).toBe(0);

  const confettiSave = deferred<DesktopPreferences>();
  const closeSave = deferred<DesktopPreferences>();
  native.set.mockReturnValueOnce(confettiSave.promise).mockReturnValueOnce(closeSave.promise);

  let p1!: Promise<void>;
  let p2!: Promise<void>;
  act(() => {
    p1 = view.result.current.update({ confettiEnabled: true });
  });
  expect(view.result.current.pendingKeys.has("confettiEnabled")).toBe(true);
  expect(view.result.current.pendingKeys.has("confirmBeforeClose")).toBe(false);

  act(() => {
    p2 = view.result.current.update({ confirmBeforeClose: "always" });
  });
  expect(view.result.current.pendingKeys.has("confettiEnabled")).toBe(true);
  expect(view.result.current.pendingKeys.has("confirmBeforeClose")).toBe(true);

  const committedConfetti = { ...native.initial, confettiEnabled: true } as DesktopPreferences;
  await act(async () => {
    confettiSave.resolve(committedConfetti);
    await p1;
  });
  expect(view.result.current.pendingKeys.has("confettiEnabled")).toBe(false);
  expect(view.result.current.pendingKeys.has("confirmBeforeClose")).toBe(true);

  await act(async () => {
    closeSave.reject(new Error("Confirm close save failed"));
    await p2;
  });
  expect(view.result.current.pendingKeys.size).toBe(0);
  expect(pushToast).toHaveBeenCalledWith("Confirm close save failed", "error");
});
