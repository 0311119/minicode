/* @vitest-environment node */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const tokens = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");
const faces = readFileSync(new URL("../styles/fonts.css", import.meta.url), "utf8");

it("uses the desktop system font for UI and prose", () => {
  expect(tokens).toMatch(/--font-app:\s*-apple-system,\s*BlinkMacSystemFont,\s*"Segoe UI",\s*sans-serif;/);
  expect(tokens).toMatch(/--font-ui:\s*var\(--font-app\)/);
  expect(tokens).toMatch(/--font-prose:\s*var\(--font-app\)/);
  expect(tokens).toMatch(/--font-mono-default:\s*ui-monospace,\s*"SFMono-Regular",\s*"SF Mono",\s*Menlo,\s*Consolas,\s*"Liberation Mono",\s*monospace;/);
  expect(tokens).toMatch(/--font-mono:\s*var\(--font-mono-default\);/);
});

it("ships optional faces locally with non-blocking loading", () => {
  for (const name of ["openai-sans-regular.woff2", "openai-sans-medium.woff2", "openai-sans-semibold.woff2", "anthropic-sans-roman.woff2", "anthropic-sans-italic.woff2", "noto-sans-sc-variable.ttf"]) {
    expect(faces).toContain(`/fonts/${name}`);
    expect(existsSync(fileURLToPath(new URL(`../../public/fonts/${name}`, import.meta.url)))).toBe(true);
  }
  expect(faces).toContain("font-display: swap");
  expect(faces).not.toMatch(/url\(["']?https?:/);
});
