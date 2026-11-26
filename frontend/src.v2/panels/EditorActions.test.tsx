/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorActions } from "./EditorActions";

afterEach(cleanup);
const props = {
  onAction: vi.fn(), supportedActions: [], wordWrap: true, onToggleWordWrap: vi.fn(),
  minimap: false, onToggleMinimap: vi.fn(), showMinimap: false, readOnly: false,
};

describe("editor Save All action", () => {
  it("uses compact grouped ghost controls and keeps the live wrap and search actions", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const style = document.createElement("style");
    style.textContent = readFileSync(resolve(process.cwd(), "src.v2/panels/EditorActions.css"), "utf8");
    document.head.appendChild(style);
    try {
      const onAction = vi.fn();
      const toggle = vi.fn();
      const view = render(<EditorActions {...props} onAction={onAction} supportedActions={["find", "gotoLine"]} onToggleWordWrap={toggle} onSaveAll={vi.fn()} dirtyCount={0} />);
      const toolbar = screen.getByRole("toolbar", { name: "编辑器操作" });
      expect(getComputedStyle(toolbar).gap).toBe("6px");
      for (const button of toolbar.querySelectorAll("button")) {
        const computed = getComputedStyle(button);
        expect([computed.width, computed.height]).toEqual(["28px", "28px"]);
        expect(computed.borderRadius).toBe("9999px");
        expect(computed.borderWidth).toBe("0px");
        expect(computed.boxShadow).toBe("none");
      }
      fireEvent.click(screen.getByRole("button", { name: "查找" }));
      expect(onAction).toHaveBeenCalledExactlyOnceWith("find");
      const wrap = screen.getByRole("button", { name: "自动换行" });
      expect(getComputedStyle(wrap).background).toBe("var(--codex-background-secondary-ghost-hover)");
      fireEvent.click(wrap);
      expect(toggle).toHaveBeenCalledOnce();
      view.rerender(<EditorActions {...props} wordWrap={false} onAction={onAction} supportedActions={["find", "gotoLine"]} onToggleWordWrap={toggle} onSaveAll={vi.fn()} dirtyCount={0} />);
      expect(screen.getByRole("button", { name: "自动换行" })).toBe(wrap);
      expect(wrap.getAttribute("aria-pressed")).toBe("false");
      expect(getComputedStyle(wrap).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    } finally { style.remove(); }
  });

  it("shows the actual dirty-file count and invokes one explicit Save All action", () => {
    const onSaveAll = vi.fn();
    render(<EditorActions {...props} onSaveAll={onSaveAll} dirtyCount={3} />);
    fireEvent.click(screen.getByRole("button", { name: "更多编辑器操作" }));
    const save = screen.getByRole("menuitem", { name: /保存全部（3）/ });
    expect(save.textContent).toContain("Ctrl+Shift+S");
    fireEvent.click(save);
    expect(onSaveAll).toHaveBeenCalledOnce();
  });

  it("disables Save All when every file is already saved", () => {
    const onSaveAll = vi.fn();
    render(<EditorActions {...props} onSaveAll={onSaveAll} dirtyCount={0} />);
    fireEvent.click(screen.getByRole("button", { name: "更多编辑器操作" }));
    const save = screen.getByRole("menuitem", { name: /保存全部（0）/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(onSaveAll).not.toHaveBeenCalled();
  });
});
