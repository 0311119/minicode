/* @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { installAppThemeTokens } from "../../test/app-theme-tokens";

it("applies saved colors during the original renderer-store startup without opening Appearance", async () => {
  expect(getComputedStyle(document.documentElement).getPropertyValue("--surface-base")).toBe("");
  localStorage.setItem("minicode.theme", "light");
  localStorage.setItem("minicode.appearance.colors", JSON.stringify({ light: { surface: "#e8edf3", accent: "#267c51", ink: "#1a1c1f" }, dark: null }));
  localStorage.setItem("minicode.textScale", "1.125");
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList;
  try {
    vi.resetModules();
    const { useAppStore } = await import(".");
    expect(useAppStore.getState().settingsOpen).toBe(false);
    expect(useAppStore.getState().resolvedTheme).toBe("light");
    expect(document.documentElement.style.getPropertyValue("--surface-base")).toBe("#e8edf3");
    expect(document.documentElement.style.getPropertyValue("--accent-primary")).toBe("#267c51");
    expect(document.documentElement.style.getPropertyValue("--app-text-scale")).toBe("1.125");
    expect(localStorage.getItem("minicode.textScale")).toBe("1.125");
  } finally { localStorage.clear(); window.matchMedia = originalMatchMedia; }
});

it.each([
  { variant: "light", prefersLight: true, surface: "#ffffff", ink: "#1a1c1f", foreground: "#1a1c1f", under: "rgb(246, 246, 246)" },
  { variant: "dark", prefersLight: false, surface: "#181818", ink: "#ffffff", foreground: "#dfdfdf", under: "rgb(20, 20, 20)" },
] as const)("generates the absent $variant defaults during the original renderer-store startup", async ({ variant, prefersLight, surface, ink, foreground, under }) => {
  localStorage.clear();
  const root = document.documentElement;
  const originalStyle = root.style.cssText;
  const originalMatchMedia = window.matchMedia;
  const addedListeners = vi.spyOn(window, "addEventListener");
  const removeTokens = installAppThemeTokens();
  root.style.cssText = "";
  root.dataset.theme = variant;
  const editor = Object.fromEntries(["--editor-background", "--editor-foreground", "--editor-selection", "--editor-find-match"]
    .map(token => [token, getComputedStyle(root).getPropertyValue(token)]));
  window.matchMedia = query => ({ matches: query === "(prefers-color-scheme: light)" && prefersLight,
    addEventListener() {}, removeEventListener() {} }) as MediaQueryList;
  try {
    vi.resetModules();
    const { useAppStore, waitComposerDraftRecovery, waitEditorDraftRecovery } = await import(".");
    await Promise.all([waitComposerDraftRecovery(), waitEditorDraftRecovery()]);
    expect(useAppStore.getState()).toMatchObject({ settingsOpen: false, themeMode: "system", resolvedTheme: variant,
      appearanceColors: { light: null, dark: null }, appearanceThemes: { light: null, dark: null } });
    expect(root.dataset.theme).toBe(variant);
    expect(root.dataset.codeTheme).toBeUndefined();
    expect(root.style.getPropertyValue("--codex-base-accent")).toBe("#339cff");
    expect(root.style.getPropertyValue("--codex-base-surface")).toBe(surface);
    expect(root.style.getPropertyValue("--codex-base-ink")).toBe(ink);
    expect(root.style.getPropertyValue("--text-primary")).toBe(foreground);
    for (const token of ["--desktop-shell-background", "--surface-sunken", "--workbench-sidebar"]) {
      expect(root.style.getPropertyValue(token)).toBe(under);
    }
    for (const [token, value] of Object.entries(editor)) {
      expect(root.style.getPropertyValue(token)).toBe("");
      expect(getComputedStyle(root).getPropertyValue(token)).toBe(value);
    }
    for (const key of ["minicode.theme", "minicode.appearance.light", "minicode.appearance.dark"]) {
      expect(localStorage.getItem(key)).toBeNull();
    }
  } finally {
    for (const [type, listener, options] of addedListeners.mock.calls) window.removeEventListener(type, listener, options);
    addedListeners.mockRestore();
    root.style.cssText = originalStyle;
    removeTokens(); localStorage.clear(); window.matchMedia = originalMatchMedia;
  }
});
