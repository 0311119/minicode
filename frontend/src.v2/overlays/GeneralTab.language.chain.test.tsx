/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopPreferences, DesktopPreferencesPatch } from "../desktop/runtime";
import { DesktopLanguageProvider } from "../i18n";
import { defaultWorkbenchPreferences, dictationPreferencesOf } from "../lib/workbench-preferences";
import { useAppStore } from "../stores";
import { GeneralTab } from "./GeneralTab";

vi.mock("../hooks/usePluginsFeature", () => ({
  usePluginsFeature: () => ({ enabled: false, locked: false, error: "" }),
  setPluginsFeatureEnabled: vi.fn(),
}));
vi.mock("./ToastContainer", () => ({ pushToast: vi.fn() }));

// General, SelectMenu, the preference owner and locale resolution stay real;
// the desktop API is the controlled boundary of this component integration.
function bindDesktopLanguage(systemLocale = "en-US") {
  const initial: DesktopPreferences = {
    ...dictationPreferencesOf(defaultWorkbenchPreferences),
    defaultTaskDirectory: "/projects/tasks", taskDirectoryOverride: null,
    defaultPermissionMode: "confirm", showFullAccess: true, showContextWindowUsage: false,
    enabledReasoningEfforts: ["low", "medium", "high"], showBottomPanel: true,
    defaultWorkspaceFullView: false, popoutWindowShortcut: null, popoutWindowProjectlessDefault: false,
    confettiEnabled: false, autoDownloadUpdates: false, defaultTerminalLocation: "bottom",
    macMenuBarEnabled: true, preventSleepWhileRunning: false, composerPlainTextMode: false,
    primaryNumberShortcutTarget: "tabs", externalBrowserLinkShortcut: "unassigned",
    localeOverride: "zh-CN", systemLocale, fileOpenTarget: "minicode", fileOpenTargetPerPath: {},
    terminalShell: "system", confirmBeforeClose: "keyboardOnly", turnCompletionNotifications: "never",
    permissionNotifications: false, questionNotifications: false, autoArchiveAfterDays: 0,
    localHistoryCompression: false, notificationSound: "none", urlOpenTarget: "external-browser",
    localUrlOpenTarget: "in-app-browser", showFullUrl: false, annotationScreenshotsMode: "always", dockIconPreference: "app-default", useFontSmoothing: true,
  };
  let current = initial;
  const listeners = new Set<(value: DesktopPreferences) => void>();
  const get = vi.fn(async () => current);
  const set = vi.fn(async (patch: DesktopPreferencesPatch) => {
    current = { ...current, ...patch } as DesktopPreferences;
    return current;
  });
  const onChanged = vi.fn((listener: (value: DesktopPreferences) => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  });
  window.__MINICODE_RUNTIME__ = { desktop: {
    platformInfo: { isDesktop: true, platform: "linux" },
    preferences: { get, set, onChanged,
      getTargets: async () => ({ fileOpenTargets: [{ id: "minicode", label: "MiniCode", kind: "editor" }], terminalShellTargets: [] }),
      getStartupStatus: async () => false,
    },
  } } as never;
  useAppStore.setState({ draft: "原始未发送草稿 $skill @文件", sendShortcut: "enter", followUpBehavior: "queue" });
  return { initial, get, set, onChanged, listeners, emit: (value: DesktopPreferences) => {
    current = value;
    listeners.forEach(listener => listener(value));
  } };
}

afterEach(() => { cleanup(); delete window.__MINICODE_RUNTIME__; vi.restoreAllMocks(); });

it("searches native, English and current UI names and writes actual language preferences without replacing General", async () => {
  const native = bindDesktopLanguage();
  const view = render(<DesktopLanguageProvider><GeneralTab /></DesktopLanguageProvider>);
  const trigger = await screen.findByRole("button", { name: "语言，当前：简体中文" });
  expect(native.get).toHaveBeenCalledOnce();
  expect(native.onChanged).toHaveBeenCalledOnce();
  expect(native.listeners.size).toBe(1);
  fireEvent.click(trigger);
  const input = screen.getByRole("combobox", { name: "搜索语言" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  const list = screen.getByRole("listbox", { name: "语言" });
  for (const query of ["English", "英语", "ÉNGL"]) {
    fireEvent.change(input, { target: { value: query } });
    expect(within(list).getAllByRole("option").map(option => option.textContent)).toEqual(["English"]);
  }
  fireEvent.keyDown(input, { key: "Enter" });
  expect(native.set).toHaveBeenCalledExactlyOnceWith({ localeOverride: "en-US" });
  expect(await screen.findByRole("button", { name: "Language，当前：English" })).toBe(trigger);
  expect(document.documentElement.lang).toBe("en-US");
  expect(useAppStore.getState().draft).toBe("原始未发送草稿 $skill @文件");
  fireEvent.click(trigger);
  const englishInput = screen.getByRole("combobox", { name: "Search languages" });
  expect(englishInput).toHaveProperty("value", "ÉNGL");
  fireEvent.change(englishInput, { target: { value: "SIMplified" } });
  expect(within(screen.getByRole("listbox", { name: "Language" })).getAllByRole("option").map(option => option.textContent)).toEqual(["简体中文"]);
  fireEvent.click(screen.getByRole("option", { name: "简体中文" }));
  expect(native.set).toHaveBeenLastCalledWith({ localeOverride: "zh-CN" });
  expect(native.set).toHaveBeenCalledTimes(2);
  expect(await screen.findByRole("button", { name: "语言，当前：简体中文" })).toBe(trigger);
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(useAppStore.getState()).toMatchObject({ draft: "原始未发送草稿 $skill @文件", sendShortcut: "enter", followUpBehavior: "queue" });
  view.unmount();
  expect(native.listeners.size).toBe(0);
});

it("writes null from unmatched Auto detect and follows real automatic locale updates", async () => {
  const native = bindDesktopLanguage("fr-FR");
  render(<DesktopLanguageProvider><GeneralTab /></DesktopLanguageProvider>);
  const trigger = await screen.findByRole("button", { name: "语言，当前：简体中文" });
  fireEvent.click(trigger);
  const input = screen.getByRole("combobox", { name: "搜索语言" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.change(input, { target: { value: "unmatched" } });
  expect(within(screen.getByRole("listbox", { name: "语言" })).queryAllByRole("option")).toHaveLength(0);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(native.set).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("option", { name: "自动检测" }));
  expect(native.set).toHaveBeenCalledExactlyOnceWith({ localeOverride: null });
  expect(await screen.findByRole("button", { name: "Language，当前：Auto detect" })).toBe(trigger);
  expect(document.documentElement.lang).toBe("en-US");
  act(() => native.emit({ ...native.initial, localeOverride: null, systemLocale: "zh_Hans_CN" }));
  expect(screen.getByRole("button", { name: "语言，当前：自动检测" })).toBe(trigger);
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(native.set).toHaveBeenCalledTimes(1);
  expect(native.get).toHaveBeenCalledOnce();
  expect(useAppStore.getState()).toMatchObject({ draft: "原始未发送草稿 $skill @文件", sendShortcut: "enter", followUpBehavior: "queue" });
});
