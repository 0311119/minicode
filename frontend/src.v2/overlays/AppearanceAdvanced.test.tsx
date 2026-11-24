/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installAppThemeTokens } from "../../test/app-theme-tokens";
import { AppearanceTab } from "./AppearanceTab";
import { useAppStore } from "../stores";
import { readAppearancePreferences } from "../stores/shared-helpers";
import { emptyAppearanceColors } from "../lib/appearance-colors";
import { emptyAppearanceThemes } from "../lib/appearance-themes";
import type { DesktopPreferences, DesktopPreferencesPatch, DockIconPreviews, MiniCodeDesktop } from "../desktop/runtime";
import { defaultWorkbenchPreferences } from "../lib/workbench-preferences";
import { pushToast } from "./ToastContainer";

vi.hoisted(() => Object.defineProperty(globalThis, "matchMedia", { writable: true,
  value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }));
const native = vi.hoisted(() => ({ api: undefined as MiniCodeDesktop | undefined }));
vi.mock("../desktop/runtime", () => ({ isDesktop: () => Boolean(native.api), desktop: () => native.api }));
vi.mock("./ToastContainer", () => ({ pushToast: vi.fn() }));
let removeTokens: () => void;
beforeEach(() => {
  native.api = undefined;
  localStorage.clear(); removeTokens = installAppThemeTokens();
  useAppStore.setState({ ...readAppearancePreferences(), appearanceColors: emptyAppearanceColors(), appearanceThemes: emptyAppearanceThemes() });
  useAppStore.getState().setThemeMode("dark");
});
afterEach(() => { cleanup(); localStorage.clear(); removeTokens(); native.api = undefined; vi.clearAllMocks(); });

function bindAppearanceNative(platform = "darwin", previews: DockIconPreviews | null = {
  appDefault: "data:image/png;base64,default", minicodeLight: "data:image/png;base64,light", minicodeDark: "data:image/png;base64,dark",
}) {
  let preferences = { ...defaultWorkbenchPreferences, dockIconPreference: "app-default", useFontSmoothing: true } as DesktopPreferences;
  const listeners = new Set<(preferences: DesktopPreferences) => void>();
  const publish = (value: DesktopPreferences) => { preferences = value; for (const listener of listeners) listener(value); return value; };
  const set = vi.fn(async (patch: DesktopPreferencesPatch) => publish({ ...preferences, ...patch } as DesktopPreferences));
  const getDockIconPreviews = vi.fn(async () => previews);
  native.api = { platformInfo: { isDesktop: true, platform, arch: "arm64" },
    preferences: { get: async () => preferences, set, getDockIconPreviews,
      onChanged: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } },
    windowControls: { listFontFamilies: async () => null,
      getAppearance: async () => ({ supportsTranslucency: false, opaque: true, theme: "dark" }),
      onAppearanceChanged: () => () => {}, setAppearance: async () => ({ supportsTranslucency: false, opaque: true, theme: "dark" }) },
  } as MiniCodeDesktop;
  return { set, getDockIconPreviews, publish, getPreferences: () => preferences };
}

it("reveals both saved variants without changing mode or copying values between them", () => {
  act(() => useAppStore.getState().setAppearanceColor("dark", "surface", "#111122"));
  render(<AppearanceTab />);
  const advanced = screen.getByText("高级").closest("summary")!; fireEvent.click(advanced);
  expect(screen.queryByRole("textbox", { name: "浅色背景颜色" })).toBeNull();
  fireEvent.click(screen.getByRole("switch", { name: "分别设置浅色和深色模式" }));
  expect(screen.getByRole("textbox", { name: "浅色背景颜色" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "深色背景颜色" })).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "浅色背景颜色" }), { target: { value: "#ddeeff" } });
  expect(useAppStore.getState().themeMode).toBe("dark");
  expect(useAppStore.getState().appearanceColors).toMatchObject({ light: { surface: "#ddeeff" }, dark: { surface: "#111122" } });
  expect(document.documentElement.style.getPropertyValue("--surface-base")).toBe("#111122");
  expect(screen.getByRole("button", { name: /^浅色界面字体样式/ })).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: /^深色界面字体样式/ })).toHaveProperty("disabled", true);
});

it("exposes Source advanced values and resets them without clearing existing prose or visual preferences", async () => {
  useAppStore.getState().setWorkbenchPreferences({ proseSize: 20 });
  document.documentElement.style.setProperty("--font-app", '"Authored Special Font"');
  render(<AppearanceTab />); fireEvent.click(screen.getByText("高级").closest("summary")!);
  expect(screen.getByRole("spinbutton", { name: "界面字号" })).toHaveProperty("value", "14");
  expect(screen.getByRole("spinbutton", { name: "代码字体大小" })).toHaveProperty("value", "12");
  expect(screen.queryByRole("spinbutton", { name: "正文字号" })).toBeNull();
  expect(screen.queryByRole("button", { name: "恢复默认字号" })).toBeNull();
  const motion = screen.getByRole("radiogroup", { name: "减少动态效果" });
  fireEvent.click(within(motion).getByRole("radio", { name: "开启" }));
  expect(useAppStore.getState().reducedMotionPreference).toBe("on");
  expect(document.documentElement.dataset.reducedMotion).toBe("true");
  fireEvent.click(within(motion).getByRole("radio", { name: "关闭" }));
  expect(useAppStore.getState().reducedMotionPreference).toBe("off");
  expect(document.documentElement.dataset.reducedMotion).toBe("false");
  fireEvent.click(screen.getByRole("switch", { name: "使用指针光标" }));
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "差异标记" })).getByRole("radio", { name: "+/-" }));
  expect(document.documentElement.dataset.pointerCursors).toBe("true");
  expect(document.documentElement.dataset.diffMarkerStyle).toBe("symbols");
  const reset = screen.getByRole("button", { name: "重置为默认设置", exact: true });
  const details = screen.getByText("高级").closest("details")!;
  expect(reset.closest("summary")).toBeNull();
  expect(details.open).toBe(true);
  await act(async () => { fireEvent.click(reset); });
  expect(details.open).toBe(true);
  expect(useAppStore.getState()).toMatchObject({ reducedMotionPreference: "system", pointerCursors: false, diffMarkerStyle: "color" });
  expect(useAppStore.getState().workbenchPreferences.proseSize).toBe(20);
  expect(document.documentElement.style.getPropertyValue("--font-app")).toBe('"Authored Special Font"');
});

it("shows two host-owned macOS Dock choices and persists platform values without rewriting local appearance", async () => {
  const bridge = bindAppearanceNative();
  render(<AppearanceTab />); fireEvent.click(screen.getByText("高级").closest("summary")!);
  const group = await screen.findByRole("radiogroup", { name: "Dock 图标" });
  const defaultIcon = within(group).getByRole("radio", { name: "使用 MiniCode 默认 Dock 图标" });
  const systemIcon = within(group).getByRole("radio", { name: "使用 MiniCode 系统 Dock 图标" });
  expect(within(group).getAllByRole("radio")).toHaveLength(2);
  expect(defaultIcon).toHaveProperty("checked", true);
  expect(group.querySelector("picture source")?.getAttribute("srcset")).toBe("data:image/png;base64,dark");
  expect(group.querySelector("picture img")?.getAttribute("src")).toBe("data:image/png;base64,light");
  const authored = useAppStore.getState();
  await act(async () => { fireEvent.click(systemIcon); });
  expect(bridge.set).toHaveBeenCalledWith({ dockIconPreference: "minicode-system" });
  expect(systemIcon).toHaveProperty("checked", true);
  await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "字体平滑" })); });
  expect(bridge.set).toHaveBeenCalledWith({ useFontSmoothing: false });
  expect(screen.getByRole("switch", { name: "字体平滑" }).getAttribute("aria-checked")).toBe("false");
  expect(useAppStore.getState()).toBe(authored);
  expect(bridge.getDockIconPreviews).toHaveBeenCalledTimes(1);
});

it("waits for advanced platform reset and preserves committed values and the real error after rejection", async () => {
  const bridge = bindAppearanceNative();
  bridge.publish({ ...bridge.getPreferences(), dockIconPreference: "minicode-system", useFontSmoothing: false });
  render(<AppearanceTab />); fireEvent.click(screen.getByText("高级").closest("summary")!);
  await screen.findByRole("radiogroup", { name: "Dock 图标" });
  let fail!: (error: Error) => void;
  bridge.set.mockReturnValueOnce(new Promise<DesktopPreferences>((_resolve, reject) => { fail = reject; }));
  const reset = screen.getByRole("button", { name: "重置为默认设置" });
  fireEvent.click(reset);
  expect(reset).toHaveProperty("disabled", true);
  expect(bridge.set).toHaveBeenCalledWith({ dockIconPreference: "app-default", useFontSmoothing: true });
  await act(async () => { fail(new Error("Actual advanced reset disk error")); });
  await waitFor(() => expect(reset).toHaveProperty("disabled", false));
  expect(within(screen.getByRole("radiogroup", { name: "Dock 图标" })).getByRole("radio", { name: "使用 MiniCode 系统 Dock 图标" })).toHaveProperty("checked", true);
  expect(screen.getByRole("switch", { name: "字体平滑" }).getAttribute("aria-checked")).toBe("false");
  expect(pushToast).toHaveBeenCalledWith("Actual advanced reset disk error", "error");
  await act(async () => { fireEvent.click(reset); });
  expect(bridge.getPreferences()).toMatchObject({ dockIconPreference: "app-default", useFontSmoothing: true });
  expect(screen.queryByRole("button", { name: "重置为默认设置" })).toBeNull();
});

it("hides platform controls outside macOS and hides Dock choices when host previews are unavailable", async () => {
  const unsupported = bindAppearanceNative("linux");
  const view = render(<AppearanceTab />); fireEvent.click(screen.getByText("高级").closest("summary")!);
  await act(async () => {});
  expect(screen.queryByRole("radiogroup", { name: "Dock 图标" })).toBeNull();
  expect(screen.queryByRole("switch", { name: "字体平滑" })).toBeNull();
  expect(unsupported.getDockIconPreviews).not.toHaveBeenCalled();
  view.unmount();
  bindAppearanceNative("darwin", null);
  render(<AppearanceTab />); fireEvent.click(screen.getByText("高级").closest("summary")!);
  await screen.findByRole("switch", { name: "字体平滑" });
  expect(screen.queryByRole("radiogroup", { name: "Dock 图标" })).toBeNull();
});

it("rounds UI and code font-size display values and dynamically updates contrast slider track", () => {
  act(() => {
    useAppStore.getState().setTextScale(15 / 14);
    useAppStore.getState().setCodeTextScale(15 / 12);
  });
  render(<AppearanceTab />);
  fireEvent.click(screen.getByText("高级").closest("summary")!);
  expect(screen.getByRole("spinbutton", { name: "界面字号" })).toHaveProperty("value", "15");
  expect(screen.getByRole("spinbutton", { name: "代码字体大小" })).toHaveProperty("value", "15");
  const slider = screen.getByRole("slider", { name: "深色对比度" }) as HTMLInputElement;
  expect(slider.style.background).toContain("60%");
});
