/* @vitest-environment jsdom */
import { sidebarWidthHost } from "../../test/sidebar-width-host";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShortcutsTab } from "./ShortcutsTab";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import { useDesktopBehaviorPreferences } from "../hooks/useDesktopBehaviorPreferences";
import { useAppStore } from "../stores";
import { DEFAULT_SHORTCUT_BINDINGS } from "../lib/keyboard-shortcuts";
import { pushToast } from "./ToastContainer";
import { showConfirm } from "./DialogService";

const native = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), listeners: new Set<(value: never) => void>() }));
vi.mock("../desktop/runtime", async load => {
  const onChanged = (listener: (value: never) => void) => { native.listeners.add(listener); return () => native.listeners.delete(listener); };
  const api = { platformInfo: { isDesktop: true, platform: "win32", arch: "x64" }, preferences: { ...sidebarWidthHost, get: native.get, set: native.set, onChanged } };
  return { ...await load<typeof import("../desktop/runtime")>(), isDesktop: () => true, desktop: () => api,
    getDesktopPreferences: native.get, setDesktopPreferences: native.set, onDesktopPreferencesChanged: onChanged };
});
vi.mock("./ToastContainer", () => ({ pushToast: vi.fn() }));
vi.mock("./DialogService", () => ({ showConfirm: vi.fn() }));
vi.mock("../protocol/ws-outbox", async load => ({ ...await load<typeof import("../protocol/ws-outbox")>(), sendClientCommand: vi.fn(() => true) }));
const Behavior = () => { useDesktopBehaviorPreferences(); return null; };
const Keyboard = () => { useDesktopBehaviorPreferences(); useKeyboardShortcuts(); return null; };

beforeEach(() => {
  vi.clearAllMocks(); native.listeners.clear();
  let preferences = { primaryNumberShortcutTarget: "tabs", externalBrowserLinkShortcut: "primary", defaultTerminalLocation: "bottom", composerPlainTextMode: false };
  native.get.mockResolvedValue(preferences);
  native.set.mockImplementation(async patch => { preferences = { ...preferences, ...patch }; for (const listener of native.listeners) listener(preferences as never); return preferences; });
  useAppStore.setState({ shortcutBindings: { ...DEFAULT_SHORTCUT_BINDINGS }, primaryNumberShortcutTarget: "tabs", appMode: "cowork", conversationId: "keyboard-owner", draft: "Keep keyboard draft",
    pendingConversationSwitchId: null, settingsOpen: false, commandPaletteOpen: false, quickOpenVisible: false, shortcutsHelpOpen: false, liveArtifactsOpen: false, agentEditorOpen: false,
    skillsMarketplaceOpen: false, projectsOpen: false, isStreaming: false });
});
afterEach(() => { cleanup(); document.querySelectorAll("[data-shortcut-test-toolbar]").forEach(host => host.remove()); vi.restoreAllMocks(); });

const toolbarHost = () => {
  const host = document.createElement("div");
  host.dataset.shortcutTestToolbar = "true";
  document.body.append(host);
  return host;
};

it.each(["数字快捷键", "在默认浏览器中打开网页链接"])("closes the %s preference menu when hidden without writing or resetting its search", async label => {
  const view = render(<ShortcutsTab active />);
  await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(`^${label}，当前：`) })).toHaveProperty("disabled", false));
  fireEvent.change(screen.getByRole("textbox", { name: "搜索快捷键" }), { target: { value: label } });
  const trigger = screen.getByRole("button", { name: new RegExp(`^${label}，当前：`) });
  fireEvent.click(trigger);
  expect(screen.getByRole("listbox")).toBeTruthy();
  view.rerender(<ShortcutsTab active={false} />);
  expect(screen.queryByRole("listbox")).toBeNull();
  view.rerender(<ShortcutsTab active />);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("textbox", { name: "搜索快捷键" })).toHaveProperty("value", label);
  expect(screen.getByRole("button", { name: new RegExp(`^${label}，当前：`) })).toHaveProperty("disabled", false);
  expect(native.set).not.toHaveBeenCalled();
  expect(useAppStore.getState().draft).toBe("Keep keyboard draft");
});

it("persists the two Source preference rows through the real preferences hook and exposes four modifier choices", async () => {
  render(<><Behavior /><ShortcutsTab /></>);
  await waitFor(() => expect(screen.getByRole("button", { name: /^数字快捷键，当前：/ })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: /^数字快捷键，当前：/ }));
  fireEvent.click(screen.getByRole("option", { name: "Ctrl+1–9 选择聊天" }));
  await waitFor(() => expect(useAppStore.getState().primaryNumberShortcutTarget).toBe("sidebar"));
  expect(native.set).toHaveBeenCalledWith({ primaryNumberShortcutTarget: "sidebar" });
  fireEvent.change(screen.getByRole("textbox", { name: "搜索快捷键" }), { target: { value: "浏览器" } });
  fireEvent.click(screen.getByRole("button", { name: /^在默认浏览器中打开网页链接，当前：/ }));
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["未分配", "Ctrl+Click", "Alt+Click", "Ctrl+Shift+Click"]);
  fireEvent.click(screen.getByRole("option", { name: "Alt+Click" }));
  await waitFor(() => expect(native.set).toHaveBeenLastCalledWith({ externalBrowserLinkShortcut: "alt" }));
  native.set.mockRejectedValueOnce(new Error("Actual preference write error"));
  fireEvent.click(screen.getByRole("button", { name: /^在默认浏览器中打开网页链接，当前：/ }));
  fireEvent.click(screen.getByRole("option", { name: "Ctrl+Shift+Click" }));
  await waitFor(() => expect(pushToast).toHaveBeenCalledWith("Actual preference write error", "error"));
  expect(screen.getByRole("button", { name: /^在默认浏览器中打开网页链接，当前：Alt/ })).toBeTruthy();
  expect(useAppStore.getState().draft).toBe("Keep keyboard draft");
});

it("places the external browser modifier immediately after New tab and retains a result when only that row matches", async () => {
  const view = render(<ShortcutsTab />);
  await screen.findByRole("button", { name: "在默认浏览器中打开网页链接，当前：Ctrl+Click" });
  const tabRow = view.container.querySelector('[data-shortcut-id="browserTab"]')!;
  expect(tabRow.nextElementSibling?.classList.contains("settings-shortcut-external-row")).toBe(true);
  expect(tabRow.nextElementSibling?.textContent).toContain("在默认浏览器中打开网页链接");
  fireEvent.change(screen.getByRole("textbox", { name: "搜索快捷键" }), { target: { value: "在默认浏览器中打开网页链接" } });
  expect(view.container.querySelectorAll("[data-shortcut-id]")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "在默认浏览器中打开网页链接，当前：Ctrl+Click" })).toBeTruthy();
  expect(screen.queryByText("没有匹配的快捷键。")).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "搜索快捷键" }), { target: { value: "Ctrl+Click" } });
  expect(screen.getByRole("button", { name: "在默认浏览器中打开网页链接，当前：Ctrl+Click" })).toBeTruthy();
  expect(screen.queryByText("没有匹配的快捷键。")).toBeNull();
  expect(native.set).not.toHaveBeenCalled();
});

it("portals Reset into the title toolbar for numeric-only customization and withdraws it when the page hides", async () => {
  native.get.mockResolvedValue({ primaryNumberShortcutTarget: "sidebar", externalBrowserLinkShortcut: "primary" });
  const host = toolbarHost();
  const view = render(<ShortcutsTab toolbarHost={host} active />);
  const reset = await within(host).findByRole("button", { name: "全部恢复默认" });
  expect(view.container.contains(reset)).toBe(false);
  expect(reset.querySelector("svg")).toBeNull();
  view.rerender(<ShortcutsTab toolbarHost={host} active={false} />);
  expect(within(host).queryByRole("button", { name: "全部恢复默认" })).toBeNull();
  view.rerender(<ShortcutsTab toolbarHost={host} active />);
  expect(within(host).getByRole("button", { name: "全部恢复默认" })).toBeTruthy();
  expect(native.set).not.toHaveBeenCalled();
  expect(useAppStore.getState().draft).toBe("Keep keyboard draft");
});

it("resets numeric routing before bindings and the external modifier through their actual owners", async () => {
  let preferences = { primaryNumberShortcutTarget: "sidebar", externalBrowserLinkShortcut: "alt", defaultTerminalLocation: "bottom", composerPlainTextMode: false };
  native.get.mockResolvedValue(preferences);
  const order: string[] = [];
  native.set.mockImplementation(async patch => {
    order.push(Object.keys(patch)[0]);
    preferences = { ...preferences, ...patch };
    for (const listener of native.listeners) listener(preferences as never);
    return preferences;
  });
  act(() => useAppStore.setState({ shortcutBindings: { ...DEFAULT_SHORTCUT_BINDINGS, commandPalette: ["Mod+Alt+Q"] } }));
  const stop = useAppStore.subscribe((state, previous) => {
    if (state.shortcutBindings !== previous.shortcutBindings) order.push("bindings");
  });
  vi.mocked(showConfirm).mockResolvedValueOnce(true);
  const host = toolbarHost();
  render(<><Behavior /><ShortcutsTab toolbarHost={host} /></>);
  fireEvent.click(await within(host).findByRole("button", { name: "全部恢复默认" }));
  expect(showConfirm).toHaveBeenCalledExactlyOnceWith({ title: "重置所有键盘快捷键？", message: "这将丢弃所有自定义快捷键并恢复默认设置。", confirmLabel: "重置全部", danger: true });
  await waitFor(() => expect(native.set).toHaveBeenCalledTimes(2));
  expect(order).toEqual(["primaryNumberShortcutTarget", "bindings", "externalBrowserLinkShortcut"]);
  expect(native.set.mock.calls.map(([patch]) => patch)).toEqual([{ primaryNumberShortcutTarget: "tabs" }, { externalBrowserLinkShortcut: "primary" }]);
  expect(useAppStore.getState()).toMatchObject({ primaryNumberShortcutTarget: "tabs", shortcutBindings: DEFAULT_SHORTCUT_BINDINGS, draft: "Keep keyboard draft" });
  expect(within(host).queryByRole("button", { name: "全部恢复默认" })).toBeNull();
  stop();
});

it("ignores repeat capture and retires editing on blur or page hide without changing a binding or draft", async () => {
  const view = render(<ShortcutsTab />);
  await screen.findByRole("button", { name: "在默认浏览器中打开网页链接，当前：Ctrl+Click" });
  const row = view.container.querySelector('[data-shortcut-id="newConversation"]')! as HTMLElement;
  const before = [...useAppStore.getState().shortcutBindings.newConversation];
  fireEvent.click(within(row).getAllByRole("button", { name: "编辑 新聊天" })[0]);
  const capture = screen.getByRole("textbox", { name: "编辑 新聊天" });
  fireEvent.keyDown(window, { key: "q", code: "KeyQ", ctrlKey: true, altKey: true, repeat: true });
  expect(screen.getByRole("textbox", { name: "编辑 新聊天" })).toBe(capture);
  expect(useAppStore.getState().shortcutBindings.newConversation).toEqual(before);
  fireEvent.blur(capture, { relatedTarget: screen.getByRole("textbox", { name: "搜索快捷键" }) });
  expect(screen.queryByRole("textbox", { name: "编辑 新聊天" })).toBeNull();
  fireEvent.click(within(row).getAllByRole("button", { name: "编辑 新聊天" })[0]);
  view.rerender(<ShortcutsTab active={false} />);
  fireEvent.keyDown(window, { key: "q", code: "KeyQ", ctrlKey: true, altKey: true });
  expect(screen.queryByRole("textbox", { name: "编辑 新聊天" })).toBeNull();
  expect(useAppStore.getState().shortcutBindings.newConversation).toEqual(before);
  expect(useAppStore.getState().draft).toBe("Keep keyboard draft");
});

it("routes both key groups live and gives custom bindings priority without switching application modes", async () => {
  render(<Keyboard />);
  await waitFor(() => expect(native.get).toHaveBeenCalled());
  const dispatch = vi.spyOn(window, "dispatchEvent");
  fireEvent.keyDown(window, { key: "2", code: "Digit2", ctrlKey: true });
  fireEvent.keyDown(window, { key: "2", code: "Digit2", altKey: true });
  const selected = () => dispatch.mock.calls.map(([event]) => event).filter(event => event.type.startsWith("select-numbered-"));
  expect(selected().map(event => event.type)).toEqual(["select-numbered-tab", "select-numbered-chat"]);
  expect((selected()[1] as CustomEvent).detail).toEqual({ index: 1, conversationId: "keyboard-owner" });
  act(() => useAppStore.setState({ primaryNumberShortcutTarget: "sidebar", shortcutBindings: { ...DEFAULT_SHORTCUT_BINDINGS, commandPalette: ["Alt+Digit2"] } }));
  fireEvent.keyDown(window, { key: "1", code: "Digit1", ctrlKey: true });
  expect(selected().at(-1)!.type).toBe("select-numbered-chat");
  const before = selected().length;
  fireEvent.keyDown(window, { key: "2", code: "Digit2", altKey: true });
  expect(selected()).toHaveLength(before);
  expect(useAppStore.getState()).toMatchObject({ commandPaletteOpen: true, appMode: "cowork", draft: "Keep keyboard draft" });
});

it("syncs shortcut bindings when another window updates localStorage", async () => {
  const { LS } = await import("../stores/shared-helpers");
  render(<ShortcutsTab active />);
  const next = [{ command: "commandPalette", key: "Mod+Alt+Q" }];
  localStorage.setItem(LS.shortcutBindings, JSON.stringify(next));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", {
      key: LS.shortcutBindings,
      newValue: JSON.stringify(next),
      storageArea: localStorage,
    }));
  });
  expect(useAppStore.getState().shortcutBindings.commandPalette).toEqual(["Mod+Alt+Q"]);
  localStorage.removeItem(LS.shortcutBindings);
});
