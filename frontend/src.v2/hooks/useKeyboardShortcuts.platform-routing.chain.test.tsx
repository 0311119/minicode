// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => ({ matches: false, media: "", onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }),
  });
});

vi.mock("../protocol/ws-outbox", () => ({
  sendClientCommand: vi.fn(() => true),
  sendClientCommandAwaitResult: vi.fn(async () => ({ type: "command.result", level: "success", data: {} })),
  commandResultSucceeded: (result: { level: string }) => result.level === "success",
}));
vi.mock("../overlays/ToastContainer", () => ({ pushToast: vi.fn() }));

import { SelectMenu } from "../components/SelectMenu";
import { ShortcutsTab } from "../overlays/ShortcutsTab";
import { DEFAULT_SHORTCUT_BINDINGS, nativeMenuBindings } from "../lib/keyboard-shortcuts";
import { initialShortcutBindings, LS } from "../stores/shared-helpers";
import { useAppStore } from "../stores";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";

const ShortcutHarness = () => { useKeyboardShortcuts(); return null; };
const LanguageMenu = ({ onValueChange }: { onValueChange: (value: string) => void }) => (
  <SelectMenu ariaLabel="Language" className="settings-select" value="zh-CN" onValueChange={onValueChange}
    search={{ placeholder: "Search languages", actionValue: "auto", matches: (value, query) => value.includes(query) }}>
    <option value="auto">Auto detect</option><option value="en-US">English</option><option value="zh-CN">简体中文</option>
  </SelectMenu>
);

beforeEach(() => {
  window.__MINICODE_RUNTIME__ = undefined;
  useAppStore.setState({ appMode: "cowork", settingsOpen: true, settingsTab: "general", shortcutsHelpOpen: false,
    quickOpenVisible: false, commandPaletteOpen: false, skillsMarketplaceOpen: false, liveArtifactsOpen: false,
    automationsOpen: false, agentEditorOpen: false, runtimeCapabilities: null,
    draft: "Keep the unsent draft", shortcutBindings: { ...DEFAULT_SHORTCUT_BINDINGS } });
});
afterEach(() => {
  cleanup();
  window.__MINICODE_RUNTIME__ = undefined;
  localStorage.removeItem(LS.shortcutBindings);
  vi.restoreAllMocks();
});

describe("platform shortcut routing through actual menu and recorder inputs", () => {
  it("lets macOS Control+P reach the language list while Command+P opens Files", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const change = vi.fn();
    render(<><LanguageMenu onValueChange={change} /><ShortcutHarness /></>);
    fireEvent.click(screen.getByRole("button", { name: "Language，当前：简体中文" }));
    const input = screen.getByRole("combobox", { name: "Search languages" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    const list = screen.getByRole("listbox", { name: "Language" });
    const english = within(list).getByRole("option", { name: "English" });
    const chinese = within(list).getByRole("option", { name: "简体中文" });
    fireEvent.pointerMove(chinese);
    expect(input.getAttribute("aria-activedescendant")).toBe(chinese.id);
    fireEvent.keyDown(input, { key: "p", code: "KeyP", ctrlKey: true });
    expect(input.getAttribute("aria-activedescendant")).toBe(english.id);
    expect(useAppStore.getState()).toMatchObject({ settingsOpen: true, quickOpenVisible: false, draft: "Keep the unsent draft" });
    expect(change).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "p", code: "KeyP", metaKey: true });
    expect(useAppStore.getState()).toMatchObject({ settingsOpen: false, quickOpenVisible: true, draft: "Keep the unsent draft" });
  });

  it("dispatches the macOS file chord once through the native menu after local Control navigation", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const execute = vi.fn(async () => true);
    window.__MINICODE_RUNTIME__ = { desktop: { menu: { execute } } } as never;
    render(<><LanguageMenu onValueChange={vi.fn()} /><ShortcutHarness /></>);
    fireEvent.click(screen.getByRole("button", { name: "Language，当前：简体中文" }));
    const input = screen.getByRole("combobox", { name: "Search languages" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.pointerMove(screen.getByRole("option", { name: "简体中文" }));
    fireEvent.keyDown(input, { key: "p", code: "KeyP", ctrlKey: true });
    expect(execute).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "p", code: "KeyP", metaKey: true });
    expect(execute).toHaveBeenCalledExactlyOnceWith("globalSearch");
  });

  it("records macOS Control without turning it into Command or reporting a file-search conflict", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    useAppStore.setState({ settingsTab: "shortcuts" });
    render(<><ShortcutsTab /><ShortcutHarness /></>);
    fireEvent.click(screen.getByRole("button", { name: "编辑 设置" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "编辑 设置" }), { key: "p", code: "KeyP", ctrlKey: true });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "编辑 设置" })).toBeNull();
    const restored = initialShortcutBindings();
    expect(restored.settings).toEqual(["Ctrl+P"]);
    expect(nativeMenuBindings(restored).settings).toEqual(["Ctrl+P"]);
    expect(useAppStore.getState()).toMatchObject({ settingsOpen: true, quickOpenVisible: false, draft: "Keep the unsent draft" });
    expect(document.querySelector('[data-shortcut-id="settings"] kbd')?.textContent).toBe("⌃P");
  });

  it("finds and rejects the real nonmacOS terminal shortcut through keystroke search and recording", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    useAppStore.setState({ settingsTab: "shortcuts" });
    render(<><ShortcutsTab /><ShortcutHarness /></>);
    fireEvent.click(screen.getByRole("button", { name: "按键搜索" }));
    const input = screen.getByRole("textbox", { name: "请按快捷键搜索" });
    input.focus();
    fireEvent.keyDown(input, { key: "`", code: "Backquote", ctrlKey: true });
    expect(screen.getByRole("button", { name: "编辑 打开终端" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑 设置" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "按键搜索" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑 设置" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "编辑 设置" }), { key: "`", code: "Backquote", ctrlKey: true });
    expect(screen.getByRole("alert").textContent).toContain("打开终端");
    expect(useAppStore.getState().shortcutBindings.settings).toEqual(["Mod+Comma"]);
    expect(screen.getByRole("textbox", { name: "编辑 设置" })).toBeTruthy();
  });
});
