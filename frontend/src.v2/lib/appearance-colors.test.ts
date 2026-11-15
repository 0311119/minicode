/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installAppThemeTokens } from "../../test/app-theme-tokens";
import { appearanceColorTokens, applyAppearanceColors, colorInputDraft, completeColorInput, defaultAppearanceColors, effectiveAppearanceColors, emptyAppearanceColors, parseAppearanceColors, type AppearanceColorValues } from "./appearance-colors";
import { defaultThemePreferences, type AppearanceThemeSelection } from "./appearance-themes";

const darkDefaults = { codeThemeId: "codex" as const, ...defaultThemePreferences("dark"),
  fonts: { code: null, ui: null, content: null } };

describe("Codex chrome color contracts", () => {
  it("keeps partial hex drafts separate from the six-digit committed value", () => {
    expect(colorInputDraft(" #ab!2c ")).toBe("#AB2C");
    expect(completeColorInput("#AB2C")).toBeNull();
    expect(completeColorInput(colorInputDraft("abcDEF-extra"))).toBe("#abcdef");
    expect(parseAppearanceColors(null)).toEqual({ light: null, dark: null });
    expect(parseAppearanceColors('{"light":{"surface":"#FFEEDD","accent":"#336699","ink":"#112233"},"dark":null}')).toEqual({ light: { surface: "#ffeedd", accent: "#336699", ink: "#112233" }, dark: null });
    expect(() => parseAppearanceColors('{"light":{"surface":"red"},"dark":{}}')).toThrow();
  });

  it("matches Source Pba/Bba/Rba RGB results at dark default contrast 60", () => {
    const tokens = appearanceColorTokens({ accent: "#2468ac", surface: "#101010", ink: "#d0d0d0" }, "dark");
    expect(tokens["--surface-base"]).toBe("#101010");
    expect(tokens["--workbench-sidebar"]).toBe("rgb(13, 13, 13)");
    expect(tokens["--workbench-tool"]).toBe("rgb(33, 33, 33)");
    expect(tokens["--editor-background"]).toBe("rgb(29, 29, 29)");
    expect(tokens["--editor-selection"]).toBe("rgb(11, 30, 50)");
    expect(tokens["--codex-background-secondary-soft-alpha"]).toBe("rgba(208, 208, 208, 0.078)");
    expect(tokens["--text-secondary"]).toBe("rgba(208, 208, 208, 0.65)");
    expect(tokens["--text-on-accent"]).toBe("rgb(255, 255, 255)");
    expect(tokens["--text-info"]).toBe("rgb(121, 163, 204)");
  });

  it("matches Source Pba/Bba/Iba RGB results at light default contrast 45", () => {
    const tokens = appearanceColorTokens({ accent: "#2468ac", surface: "#e1e2e3", ink: "#202122" }, "light");
    expect(tokens["--surface-base"]).toBe("#e1e2e3");
    expect(tokens["--workbench-sidebar"]).toBe("rgb(217, 218, 219)");
    expect(tokens["--editor-background"]).toBe("rgb(229, 229, 230)");
    expect(tokens["--text-primary"]).toBe("#202122");
    expect(tokens["--accent-primary"]).toBe("#2468ac");
    expect(tokens["--codex-background-secondary-soft-alpha"]).toBe("rgba(32, 33, 34, 0.053)");
    expect(tokens["--text-info"]).toBe("#2468ac");
    expect(Object.keys(tokens).some(key => /font|--fs-|--fw-|line-height|syntax/.test(key))).toBe(false);
  });

  it("keeps native white raw ink separate from the default dark foreground and its alpha roles", () => {
    const tokens = appearanceColorTokens(defaultAppearanceColors.dark, "dark", darkDefaults);
    expect(tokens["--codex-base-accent"]).toBe("#339cff");
    expect(tokens["--codex-base-surface"]).toBe("#181818");
    expect(tokens["--codex-base-ink"]).toBe("#ffffff");
    expect(tokens["--text-primary"]).toBe("#dfdfdf");
    expect(tokens["--text-secondary"]).toBe("rgba(223, 223, 223, 0.65)");
    expect(tokens["--surface-selected"]).toBe("rgba(223, 223, 223, 0.05)");
    expect(tokens["--codex-background-secondary-soft-alpha"]).toBe("rgba(255, 255, 255, 0.078)");
    expect(tokens["--app-color-simple-scrim"]).toBe("rgba(255, 255, 255, 0.104)");
    expect(tokens["--editor-foreground"]).toBe("#ffffff");
  });

  it("keeps ChatGPT switch blue separate from authored accent and applies the actual named preset accent", () => {
    const colors = { ...defaultAppearanceColors.dark, accent: "#2468ac" };
    expect(appearanceColorTokens(colors, "dark", darkDefaults)["--codex-switch-track-checked"]).toBe("#0285ff");
    expect(appearanceColorTokens(colors, "dark", { ...darkDefaults, accentSource: "custom" })["--codex-switch-track-checked"]).toBe("#0285ff");
    expect(appearanceColorTokens(colors, "dark", { ...darkDefaults, codeThemeId: "github" })["--codex-switch-track-checked"]).toBe("#2468ac");
  });

  const face = { family: "Fixture", fullName: "Fixture Medium", postscriptName: "Fixture-Medium" };
  const changedDefaults: { change: string; colors?: Partial<AppearanceColorValues>; theme?: Partial<AppearanceThemeSelection> }[] = [
    { change: "accent", colors: { accent: "#2468ac" } },
    { change: "surface", colors: { surface: "#101317" } },
    { change: "ink", colors: { ink: "#eeeeee" } },
    { change: "contrast", theme: { contrast: 61 } },
    { change: "opaque windows", theme: { opaqueWindows: true } },
    { change: "UI font", theme: { fonts: { ...darkDefaults.fonts, ui: "Fixture" } } },
    { change: "code font", theme: { fonts: { ...darkDefaults.fonts, code: "Fixture" } } },
    { change: "content font", theme: { fonts: { ...darkDefaults.fonts, content: "Fixture" } } },
    { change: "UI face", theme: { fonts: { ...darkDefaults.fonts, uiFace: face } } },
    { change: "code face", theme: { fonts: { ...darkDefaults.fonts, codeFace: face } } },
    { change: "content face", theme: { fonts: { ...darkDefaults.fonts, contentFace: face } } },
    { change: "added diff color", theme: { semanticColors: { ...darkDefaults.semanticColors, diffAdded: "#123456" } } },
    { change: "removed diff color", theme: { semanticColors: { ...darkDefaults.semanticColors, diffRemoved: "#654321" } } },
  ];
  it.each(changedDefaults)("uses authored ink when the native default's $change changes", ({ colors: patch, theme }) => {
    const colors = { ...defaultAppearanceColors.dark, ...patch };
    const tokens = appearanceColorTokens(colors, "dark", { ...darkDefaults, ...theme });
    expect(tokens["--text-primary"]).toBe(colors.ink);
    expect(tokens["--codex-base-ink"]).toBe(colors.ink);
  });

  it("does not use accent source, code preset identity or skill color to identify the native default", () => {
    const tokens = appearanceColorTokens(defaultAppearanceColors.dark, "dark", {
      ...darkDefaults, codeThemeId: "github", accentSource: "custom",
      semanticColors: { ...darkDefaults.semanticColors, skill: "#654321" },
    });
    expect(tokens["--text-primary"]).toBe("#dfdfdf");
    expect(tokens["--codex-base-ink"]).toBe("#ffffff");
    expect(appearanceColorTokens(defaultAppearanceColors.dark, "dark")["--text-primary"]).toBe("#dfdfdf");
  });

  it.each([
    { variant: "dark", contrast: 60, scrim: "rgba(208, 208, 208, 0.104)" },
    { variant: "dark", contrast: 85, scrim: "rgba(208, 208, 208, 0.147)" },
    { variant: "light", contrast: 45, scrim: "rgba(0, 0, 0, 0.098)" },
    { variant: "light", contrast: 30, scrim: "rgba(0, 0, 0, 0.085)" },
  ] as const)("derives the Source simple scrim for $variant contrast $contrast", ({ variant, contrast, scrim }) => {
    const tokens = appearanceColorTokens({ accent: "#2468ac", surface: "#101010", ink: "#d0d0d0" }, variant,
      { codeThemeId: "codex", ...defaultThemePreferences(variant), contrast });
    expect(tokens["--app-color-simple-scrim"]).toBe(scrim);
  });

  it("uses Source foreground alpha roles on the saved white light palette", () => {
    const tokens = appearanceColorTokens({ accent: "#0169cc", surface: "#ffffff", ink: "#0d0d0d" }, "light");
    expect(tokens["--surface-soft"]).toBe("rgba(13, 13, 13, 0.025)");
    expect(tokens["--surface-selected"]).toBe("rgba(13, 13, 13, 0.05)");
    expect(tokens["--surface-raised"]).toBe("rgb(255, 255, 255)");
    const dark = appearanceColorTokens({ accent: "#0169cc", surface: "#101010", ink: "#ededed" }, "dark");
    expect(dark["--surface-soft"]).toBe("rgba(237, 237, 237, 0.025)");
    expect(dark["--surface-selected"]).toBe("rgba(237, 237, 237, 0.05)");
  });

  it.each([
    { variant: "dark", contrast: 85, info: "rgb(157, 187, 218)", sidebar: "rgb(13, 13, 13)", panel: "rgb(31, 31, 31)", control: "rgb(44, 44, 44)", secondary: "rgba(208, 208, 208, 0.65)" },
    { variant: "light", contrast: 30, info: "#2468ac", sidebar: "rgb(20, 20, 20)", panel: "rgb(59, 59, 59)", control: "rgb(39, 39, 39)", secondary: "rgba(208, 208, 208, 0.65)" },
  ] as const)("uses Source ess/tss/nss and custom textAccent at $variant contrast $contrast", ({ variant, contrast, info, sidebar, panel, control, secondary }) => {
    const tokens = appearanceColorTokens({ accent: "#2468ac", surface: "#101010", ink: "#d0d0d0" }, variant,
      { codeThemeId: "codex", ...defaultThemePreferences(variant), contrast });
    expect(tokens["--text-info"]).toBe(info);
    expect(tokens["--surface-sidebar"]).toBe(sidebar);
    expect(tokens["--surface-panel"]).toBe(panel);
    expect(tokens["--workbench-tool"]).toBe(control);
    expect(tokens["--text-secondary"]).toBe(secondary);
  });
});

describe("applied custom chrome colors", () => {
  let removeTokens: () => void;
  beforeEach(() => {
    removeTokens = installAppThemeTokens();
    document.documentElement.dataset.theme = "dark";
  });
  afterEach(() => {
    applyAppearanceColors("dark", emptyAppearanceColors());
    document.documentElement.style.removeProperty("--app-color-accent-purple");
    removeTokens();
  });

  it.each([
    { change: "fonts", theme: { ...darkDefaults, fonts: { ...darkDefaults.fonts, ui: "Fixture UI" } } },
    { change: "opaque windows", theme: { ...darkDefaults, opaqueWindows: true } },
  ])("recomputes chrome for $change with null saved colors while preserving the default Cursor editor palette", ({ theme }) => {
    const root = document.documentElement;
    const editor = { background: getComputedStyle(root).getPropertyValue("--editor-background"),
      foreground: getComputedStyle(root).getPropertyValue("--editor-foreground") };
    applyAppearanceColors("dark", emptyAppearanceColors(), { light: null, dark: theme });
    expect(effectiveAppearanceColors()).toEqual(defaultAppearanceColors.dark);
    expect(root.style.getPropertyValue("--text-primary")).toBe("#ffffff");
    expect(root.style.getPropertyValue("--app-color-simple-scrim")).toBe("rgba(255, 255, 255, 0.104)");
    expect(root.style.getPropertyValue("--editor-background")).toBe("");
    expect(root.style.getPropertyValue("--editor-foreground")).toBe("");
    expect(getComputedStyle(root).getPropertyValue("--editor-background")).toBe(editor.background);
    expect(getComputedStyle(root).getPropertyValue("--editor-foreground")).toBe(editor.foreground);
    applyAppearanceColors("dark", emptyAppearanceColors(), { light: null, dark: darkDefaults });
    expect(root.style.getPropertyValue("--text-primary")).toBe("#dfdfdf");
    expect(effectiveAppearanceColors().ink).toBe("#ffffff");
    applyAppearanceColors("dark", emptyAppearanceColors());
    expect(root.style.getPropertyValue("--codex-base-ink")).toBe("");
    expect(root.style.getPropertyValue("--text-primary")).toBe("");
    expect(effectiveAppearanceColors().ink).toBe("#ffffff");
    expect(getComputedStyle(root).getPropertyValue("--text-primary")).toBe("#dfdfdf");
  });

  it("replaces and resets the derived scrim while retaining the separate purple token owner", () => {
    const root = document.documentElement;
    root.style.setProperty("--app-color-accent-purple", "#123456");
    const colors = { accent: "#2468ac", surface: "#101010", ink: "#d0d0d0" };
    const dark = { codeThemeId: "codex" as const, ...defaultThemePreferences("dark"),
      semanticColors: { ...defaultThemePreferences("dark").semanticColors, skill: "#654321" } };
    applyAppearanceColors("dark", { light: null, dark: colors }, { light: null, dark });
    expect(root.style.getPropertyValue("--app-color-simple-scrim")).toBe("rgba(208, 208, 208, 0.104)");
    expect(root.style.getPropertyValue("--app-color-accent-purple")).toBe("#123456");
    applyAppearanceColors("light", { light: colors, dark: colors });
    expect(root.style.getPropertyValue("--app-color-simple-scrim")).toBe("rgba(0, 0, 0, 0.098)");
    expect(root.style.getPropertyValue("--app-color-accent-purple")).toBe("#123456");
    applyAppearanceColors("light", emptyAppearanceColors());
    expect(root.style.getPropertyValue("--app-color-simple-scrim")).toBe("");
    expect(root.style.getPropertyValue("--app-color-accent-purple")).toBe("#123456");
  });
});
