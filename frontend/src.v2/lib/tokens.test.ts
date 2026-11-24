/* @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { blend, oklch, parse, wcagContrast, formatHex, type Color } from "culori";

const tokensCss = readFileSync(
  resolve(process.cwd(), "src.v2/styles/tokens.css"),
  "utf8",
);
const tailwindConfig = readFileSync(resolve(process.cwd(), "tailwind.config.js"), "utf8");
const designTokensCss = readFileSync(
  resolve(process.cwd(), "src.v2/styles/design-tokens.css"),
  "utf8",
);
interface TokenMap {
  [name: string]: string;
}

const extractScope = (source: string, scope: string): TokenMap => {
  const escaped = scope.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "s");
  const m = source.match(re);
  if (!m) throw new Error(`scope ${scope} not found in tokens.css`);
  const body = m[1];
  const tokens: TokenMap = {};
  const decl = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let match: RegExpExecArray | null;
  while ((match = decl.exec(body)) !== null) {
    tokens[match[1].trim()] = match[2].trim();
  }
  return tokens;
};

const dark = extractScope(tokensCss, ":root");
const light = extractScope(tokensCss, '[data-theme="light"]');

const resolveValue = (theme: TokenMap, raw: string): string => {
  let value = raw;
  let depth = 0;
  while (value.includes("var(") && depth < 10) {
    value = value.replace(/var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([^)]*))?\s*\)/gi, (_m, name, fallback) =>
      theme[name] ?? fallback ?? "transparent",
    );
    depth += 1;
  }
  return value;
};

const tryParseColor = (raw: string): Color | undefined => {
  const transparentMix = raw.match(/^color-mix\(in oklab,\s*(.+)\s+([\d.]+)%,\s*transparent\)$/);
  if (transparentMix) {
    const color = parse(transparentMix[1]);
    return color && { ...color, alpha: (color.alpha ?? 1) * Number(transparentMix[2]) / 100 };
  }
  return parse(raw);
};

describe("Native desktop token contracts and property tests", () => {
  it("P1.1 token coverage: dark ≥ 32 distinct tokens across 5 prefixes", () => {
    const prefixes = ["--surface-", "--text-", "--border-", "--accent-", "--state-"];
    const counts: Record<string, number> = {};
    let total = 0;
    for (const p of prefixes) {
      counts[p] = Object.keys(dark).filter((n) => n.startsWith(p)).length;
      total += counts[p];
    }
    expect(counts["--surface-"]).toBeGreaterThanOrEqual(8);
    expect(counts["--text-"]).toBeGreaterThanOrEqual(4);
    expect(counts["--border-"]).toBeGreaterThanOrEqual(4);
    expect(counts["--accent-"]).toBeGreaterThanOrEqual(7);
    expect(counts["--state-"]).toBeGreaterThanOrEqual(8);
    expect(total).toBeGreaterThanOrEqual(32);
  });

  it("P1.7 light parity: every theme-bound color token in dark exists in light", () => {
    const textColorNames = new Set([
      "--text-primary",
      "--text-secondary",
      "--text-muted",
      "--text-disabled",
    ]);
    const isThemeBound = (name: string) =>
      name.startsWith("--surface-") ||
      name.startsWith("--border-") ||
      name.startsWith("--accent-") ||
      name.startsWith("--state-") ||
      textColorNames.has(name);
    const darkColorNames = Object.keys(dark).filter(isThemeBound);
    const missingInLight = darkColorNames.filter((n) => !(n in light));
    expect(missingInLight).toEqual([]);
  });

  it("keeps native content canvases equal while retaining the chrome interaction hierarchy", () => {
    const darkOrder = [
      "--surface-base",
      "--surface-sidebar",
      "--surface-soft",
      "--surface-panel",
      "--surface-raised",
      "--surface-hover",
      "--surface-active",
    ];

    const luminance = (theme: TokenMap, name: string) =>
      oklch(tryParseColor(resolveValue(theme, theme[name])) as Color)?.l ?? Number.NaN;
    expect(formatHex(parse(resolveValue(dark, dark["--surface-base"]))!)).toBe("#181818");
    expect(dark["--surface-page"]).toBe("var(--surface-base)");
    expect(luminance(dark, "--surface-page")).toBe(luminance(dark, "--surface-base"));
    for (const theme of [dark, light]) {
      expect(formatHex(parse(resolveValue(theme, theme["--surface-page"]))!))
        .toBe(formatHex(parse(resolveValue(theme, theme["--surface-base"]))!));
    }
    const darkLs = darkOrder.map((name) => luminance(dark, name));
    for (let i = 1; i < darkLs.length; i++) {
      const delta = darkLs[i] - darkLs[i - 1];
      expect(delta).toBeGreaterThanOrEqual(0.005);
      expect(delta).toBeLessThanOrEqual(0.08);
    }

    // Content canvases stay pure white in light theme — text sits on paper.
    for (const name of ["--surface-base", "--surface-page", "--surface-raised"]) {
      expect(luminance(light, name), name).toBeGreaterThanOrEqual(0.99);
    }

    // Chrome (sidebar) is deliberately NOT a canvas: it reads as a neutral grey
    // frame the white content floats above (macOS/Linear sidebar model), so
    // hierarchy is carried by planes rather than by 1px hairlines. It must stay
    // light, but must be distinguishably darker than the content it frames.
    const sidebarL = luminance(light, "--surface-sidebar");
    expect(sidebarL).toBeGreaterThanOrEqual(0.93);
    expect(sidebarL).toBeLessThan(luminance(light, "--surface-base"));

    const lightInteractionOrder = ["--surface-soft", "--surface-panel", "--surface-hover", "--surface-active"];
    const lightLs = lightInteractionOrder.map((name) => luminance(light, name));
    for (let i = 1; i < lightLs.length; i++) {
      const delta = lightLs[i - 1] - lightLs[i];
      expect(delta).toBeGreaterThanOrEqual(0.004);
      expect(delta).toBeLessThanOrEqual(0.04);
    }
  });

  it("P1.3 WCAG: text-primary ≥ 4.5:1 vs every surface (both themes)", () => {
    for (const theme of [dark, light] as const) {
      const fg = formatHex(parse(theme["--text-primary"]) as Color);
      const surfaces = Object.keys(theme).filter((n) => n.startsWith("--surface-"));
      for (const s of surfaces) {
        const color = tryParseColor(resolveValue(theme, theme[s]));
        expect(color, s).toBeDefined();
        const bg = formatHex(blend([parse(theme["--surface-base"]) as Color, color as Color]));
        const ratio = wcagContrast(fg, bg);
        expect(ratio).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("uses a 5% primary-text selection overlay in both themes", () => {
    for (const theme of [dark, light]) {
      const selected = tryParseColor(resolveValue(theme, theme["--surface-selected"]));
      expect(selected).toEqual({ ...parse(theme["--text-primary"]), alpha: 0.05 });
    }
  });

  it("uses native blue as the authored accent and neutral secondary interaction tones", () => {
    for (const theme of [dark, light] as const) {
      expect(theme["--codex-base-accent"]).toBe("#339cff");
      expect(resolveValue(theme, theme["--accent-primary"])).toBe(theme["--codex-base-accent"]);
      expect(formatHex(parse(resolveValue(theme, theme["--accent-primary"]))!)).toBe("#339cff");
      for (const name of ["--accent-secondary", "--accent-strong", "--accent-hover", "--accent-active"]) {
        const c = oklch(parse(resolveValue(theme, theme[name])) as Color);
        expect(c, name).toBeDefined();
        expect(c!.c ?? 0, name).toBeLessThanOrEqual(0.005);
      }
    }
  });

  it("keeps readable link and keyboard focus colors separate from neutral primary actions", () => {
    for (const theme of [dark, light]) {
      const link = parse(resolveValue(theme, theme["--text-info"]))!;
      const focus = parse(resolveValue(theme, theme["--focus-ring"]))!;
      expect(oklch(link)?.c).toBeGreaterThan(0.05);
      expect(formatHex(focus)).toBe(formatHex(link));
      for (const name of ["--surface-base", "--surface-sidebar", "--surface-hover", "--surface-active"]) {
        const background = parse(resolveValue(theme, theme[name]))!;
        expect(wcagContrast(link, background), name).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("P2.6 font-size scale matches the native F1Ti monotonic ladder", () => {
    const expectedSteps: ReadonlyArray<readonly [string, number]> = [
      ["--text-xs", 12],
      ["--text-sm", 13],
      ["--text-base", 14],
      ["--text-lg", 16],
      ["--text-heading-sm", 18],
      ["--text-heading-md", 20],
      ["--text-heading-lg", 24],
      ["--text-xl", 28],
      ["--text-2xl", 36],
      ["--text-3xl", 48],
      ["--text-4xl", 72],
    ];
    const readPx = (name: string) => {
      const v = resolveValue(dark, dark[name]);
      const m = v.match(/(\d+(?:\.\d+)?)\s*px/);
      return m ? parseFloat(m[1]) : Number.NaN;
    };
    expect(readPx("--font-ui-size")).toBe(14);
    expect(readPx("--text-heading-app")).toBe(28);
    expect(readPx("--text-md")).toBe(16);
    const px = expectedSteps.map(([name, expected]) => {
      const actual = readPx(name);
      expect(actual, name).toBe(expected);
      return actual;
    });
    for (let i = 1; i < px.length; i++) {
      expect(px[i]).toBeGreaterThan(px[i - 1]);
    }
  });

  it("keeps native authored primitives and canvas aliases independent of the default painted text", () => {
    for (const [theme, surface, ink, foreground] of [
      [dark, "#181818", "#ffffff", "#dfdfdf"],
      [light, "#ffffff", "#1a1c1f", "#1a1c1f"],
    ] as const) {
      expect(theme["--codex-base-accent"]).toBe("#339cff");
      expect(theme["--codex-base-surface"]).toBe(surface);
      expect(theme["--codex-base-ink"]).toBe(ink);
      expect(resolveValue(theme, theme["--surface-base"])).toBe(surface);
      expect(resolveValue(theme, theme["--text-primary"])).toBe(foreground);
      expect(formatHex(tryParseColor(resolveValue(theme, theme["--surface-page"]))!)).toBe(surface);
    }
  });

  it("PBT: every surface token in both themes is parsable as a color", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...Object.keys(dark).filter((n) => n.startsWith("--surface-"))),
        fc.constantFrom("dark", "light"),
        (name, theme) => {
          const map = theme === "dark" ? dark : light;
          const raw = resolveValue(map, map[name] ?? "");
          if (!raw) return true;
          const c = tryParseColor(raw);
          return c !== undefined;
        },
      ),
      { numRuns: 50 },
    );
  });

  it("keeps Tailwind and polish layers from redefining canonical color tokens", () => {
    expect(tailwindConfig).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    const canonicalDeclaration =
      /(?:^|\n)\s*--(?:accent|surface|text|border|state)-(?:primary|secondary|strong|hover|active|soft|sunken|base|sidebar|page|panel|raised|muted|subtle|success|danger|warning|info)\s*:/;
    expect(designTokensCss).not.toMatch(canonicalDeclaration);

    const bannedWarmAccent = /#(?:A89278|C4A882|8C7A64|B9986F)\b/i;
    expect(tailwindConfig).not.toMatch(bannedWarmAccent);
    expect(designTokensCss).not.toMatch(bannedWarmAccent);
  });
});
