/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../stores";
import { projectContextUsage, UsageRing } from "./UsageRing";

function hoverUsage() {
  const indicator = screen.getByRole("img", { name: /^上下文占用：/ });
  fireEvent.pointerEnter(indicator.parentElement!, { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(150));
  return document.querySelector<HTMLSpanElement>(".mc-context-usage-tooltip")!;
}

describe("UsageRing authoritative context projection", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it.each([null, { used: 0, limit: 0 }, { used: -1, limit: 128_000 }, { used: 100, limit: -1 },
    { used: Number.NaN, limit: 128_000 }, { used: 100, limit: Number.NaN }])(
    "hides an unknown context or an unavailable ratio: %s", contextUsage => {
      const { container } = render(<UsageRing contextUsage={contextUsage} />);
      expect(projectContextUsage(contextUsage)).toBeNull();
      expect(container.childElementCount).toBe(0);
      expect(screen.queryByRole("img")).toBeNull();
    },
  );

  it("retains a known empty context as a non-clickable zero-percent glyph", () => {
    const { container } = render(<UsageRing contextUsage={{ used: 0, limit: 128_000 }} />);
    expect(screen.getByRole("img", { name: "上下文占用：0%" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(container.querySelector(".mc-usage-ring-label")).toBeNull();
    const circles = container.querySelectorAll("circle");
    expect(circles[0].getAttribute("opacity")).toBe("0.16");
    expect(circles[1].getAttribute("stroke-dashoffset")).toBe("100");
    expect(circles[1].getAttribute("opacity")).toBe("0");
    expect(hoverUsage().textContent).toBe("背景信息窗口：0% 已用（剩余 100%）已用 0k 标记，共 128k");
  });

  it("uses the native three-line tooltip and rounds token totals to whole thousands", () => {
    render(<UsageRing contextUsage={{ used: 165_999, limit: 257_999 }} />);
    expect(screen.getByRole("img", { name: "上下文占用：64%" })).toBeTruthy();
    const bubble = hoverUsage();
    expect(Array.from(bubble.querySelectorAll(".mc-context-usage-details > span"), item => item.textContent))
      .toEqual(["背景信息窗口：", "64% 已用", "已用 166k 标记，共 258k"]);
    expect(bubble.querySelectorAll(".mc-context-usage-muted")).toHaveLength(2);
    expect(bubble.textContent).not.toContain("剩余");
  });

  it.each([{ used: 49_499, status: "49% 已用（剩余 51%）" }, { used: 49_500, status: "50% 已用" }])(
    "switches the remaining-percent wording at the native rounded threshold: $used", ({ used, status }) => {
      render(<UsageRing contextUsage={{ used, limit: 100_000 }} />);
      expect(hoverUsage().textContent).toContain(status);
    },
  );

  it("clips usage to the real window without exposing backend ledger details", () => {
    const contextUsage = { used: 150_000, limit: 100_000,
      ledger: { schema_version: 1, estimated_tokens: 150_000, actual_tokens: 150_000, compaction_count: 0,
        native_attachment_tokens: 0, native_attachment_count: 0,
        entries: [{ category: "skills", label: "技能", estimated_tokens: 30_000, item_count: 1, source_count: 1 }] } };
    expect(projectContextUsage(contextUsage)).toEqual({ percent: 100, usedTokens: 100_000, contextWindow: 100_000, remainingTokens: 0 });
    render(<UsageRing contextUsage={contextUsage} />);
    expect(hoverUsage().textContent).toBe("背景信息窗口：100% 已用已用 100k 标记，共 100k");
    expect(screen.queryByText("技能")).toBeNull();
  });

  it("keeps fractional geometry and disables progress animation when motion is reduced", () => {
    useAppStore.setState({ reducedMotion: false });
    const { container } = render(<UsageRing contextUsage={{ used: 12_345, limit: 100_000 }} />);
    const svg = container.querySelector("svg")!;
    const progress = container.querySelector<SVGCircleElement>(".mc-context-usage-progress")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 12 12");
    expect(progress.getAttribute("stroke-width")).toBe("2");
    expect(progress.getAttribute("pathLength")).toBe("100");
    expect(Number(progress.getAttribute("stroke-dashoffset"))).toBeCloseTo(87.655, 8);
    expect(progress.getAttribute("transform")).toBe("rotate(-90 6 6)");
    expect(progress.style.transition).toBe("stroke-dashoffset 120ms ease-out, opacity 120ms ease-out");
    act(() => useAppStore.setState({ reducedMotion: true }));
    expect(progress.style.transition).toBe("none");
  });
});
