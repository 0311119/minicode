/* @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { afterEach, expect, it } from "vitest";
import { useAppStore } from "../stores";
import files from "../../test/appearance-motion-files.json";

const entryStyles = [...readFileSync("src.v2/main.tsx", "utf8").matchAll(/import "\.\/(.+\.css)"/g)]
  .map(match => `frontend/src.v2/${match[1]}`);

afterEach(() => document.querySelectorAll("[data-motion-fixture]").forEach(element => element.remove()));

it("uses actual disclosure and connection spinner rules when explicit motion preference overrides OS reduce", () => {
  const sidebar = postcss.parse(readFileSync("src.v2/shell/shell.css", "utf8"));
  const components = postcss.parse(readFileSync("src.v2/styles/components.css", "utf8"));
  const motionTokens = postcss.rule({ selector: ":root" });
  const tokenNames = ["--duration-fast", "--easing-in-out", "--duration-spin"];
  postcss.parse(readFileSync("src.v2/styles/tokens.css", "utf8")).walkDecls(declaration => {
    if (tokenNames.includes(declaration.prop)) motionTokens.append(declaration.clone());
  });
  // This fixture represents the browser having matched OS reduce=true. The
  // real reduced-motion selectors and declarations are used without edits.
  sidebar.walkAtRules("media", media => { if (media.params.includes("prefers-reduced-motion")) media.replaceWith(...media.nodes!); });
  components.walkAtRules("media", media => { if (media.params.includes("prefers-reduced-motion")) media.replaceWith(...media.nodes!); });
  const spinnerRules = postcss.root();
  components.walkRules(rule => { if (rule.selector.includes(".mc-connection-status-spinner")) spinnerRules.append(rule.clone()); });
  const style = document.createElement("style"); style.dataset.motionFixture = "true"; style.textContent = motionTokens.toString() + sidebar.toString() + spinnerRules.toString(); document.head.appendChild(style);
  const disclosure = document.createElement("span"); disclosure.dataset.motionFixture = "true"; disclosure.className = "mc-sidebar-section-disclosure"; document.body.appendChild(disclosure);
  const spinner = document.createElement("span"); spinner.dataset.motionFixture = "true"; spinner.className = "mc-connection-status-spinner"; document.body.appendChild(spinner);
  useAppStore.getState().setReducedMotionPreference("off");
  expect(document.documentElement.dataset.reducedMotion).toBe("false");
  const rootStyle = getComputedStyle(document.documentElement);
  expect(rootStyle.getPropertyValue("--duration-fast").trim()).toBe("150ms");
  expect(rootStyle.getPropertyValue("--easing-in-out").replace(/\s+/g, "")).toBe("cubic-bezier(.4,0,.2,1)");
  expect(rootStyle.getPropertyValue("--duration-spin").trim()).toBe("1s");
  expect(getComputedStyle(disclosure).transition).toBe("transform var(--duration-fast) var(--easing-in-out)");
  expect(getComputedStyle(spinner).animation).toBe("spin var(--duration-spin) linear infinite");
  useAppStore.getState().setReducedMotionPreference("on");
  expect(document.documentElement.dataset.reducedMotion).toBe("true");
  expect(getComputedStyle(disclosure).transition).toBe("none");
  expect(getComputedStyle(spinner).animation).toBe("none");
});

it("keeps every audited OS media rule conditional on the explicit application preference", () => {
  expect(files).toContain("frontend/src.v2/panels/BrowserPanel.css");
  expect(files).toContain("frontend/src.v2/composer/composer.css");
  // Include every stylesheet loaded by the real entry. A new global style
  // must not bypass the user's explicit preference by missing the fixture list.
  for (const file of new Set([...files, ...entryStyles])) {
    const style = postcss.parse(readFileSync(`../${file}`, "utf8"));
    style.walkAtRules("media", media => {
      if (!/prefers-reduced-motion\s*:\s*reduce/.test(media.params)) return;
      media.walkRules(rule => expect(rule.selector, file).toContain('data-reduced-motion="false"'));
    });
  }
});
