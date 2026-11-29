/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { showChoice, showConfirm } from "./DialogService";

afterEach(cleanup);

describe("permission choice dialogs", () => {
  it.each(["继续", "使用完全访问", "Escape"] as const)("distinguishes %s from closing the dialog", async (action) => {
    let result!: Promise<boolean | null>;
    act(() => { result = showChoice({ title: "Ultra 权限选择", message: "当前使用完全访问", cancelLabel: "继续", confirmLabel: "使用完全访问", danger: true }); });
    const dialog = screen.getByRole("dialog", { name: "Ultra 权限选择" });
    expect(dialog.classList.contains("mc-service-dialog-panel")).toBe(true);
    expect(screen.getByRole("button", { name: "继续" }).getAttribute("data-variant")).toBe("ghost");
    const confirm = screen.getByRole("button", { name: "使用完全访问" });
    expect(confirm.getAttribute("data-variant")).toBe("danger");
    expect(confirm.style.background).toBe("");
    if (action === "Escape") fireEvent.keyDown(dialog, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: action }));
    expect(await result).toBe(action === "Escape" ? null : action === "使用完全访问");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uses primary confirm variant for non-danger confirmations", async () => {
    let result!: Promise<boolean>;
    act(() => { result = showConfirm({ title: "确认运行", message: "继续执行？", confirmLabel: "运行", cancelLabel: "取消" }); });
    expect(screen.getByRole("button", { name: "取消" }).getAttribute("data-variant")).toBe("ghost");
    const confirm = screen.getByRole("button", { name: "运行" });
    expect(confirm.getAttribute("data-variant")).toBe("primary");
    fireEvent.click(confirm);
    expect(await result).toBe(true);
  });

  it("renders long replacement goal previews in the clamped preview slot without hiding action buttons", async () => {
    const longPreview = ["BEGIN", ...Array.from({ length: 160 }, (_, idx) => `长😀 line ${idx}`), "END"].join("\n");
    let result!: Promise<boolean>;
    act(() => {
      result = showConfirm({
        title: "替换当前目标？",
        message: "此操作会保留聊天，并用当前输入内容替换已保存的目标。",
        preview: longPreview,
        confirmLabel: "替换目标",
        cancelLabel: "取消",
      });
    });
    const preview = document.querySelector(".mc-service-dialog-preview");
    expect(preview).toBeTruthy();
    expect(preview?.textContent).toBe(longPreview);
    expect(document.querySelector(".mc-service-dialog-message")?.textContent).toBe("此操作会保留聊天，并用当前输入内容替换已保存的目标。");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(await result).toBe(false);
  });

  it("upgrades an idle confirmation to danger when state changes and requires explicit danger confirmation", async () => {
    let running = false;
    const listeners = new Set<() => void>();
    const optionsFor = (isRunning: boolean) => (isRunning
      ? { title: "停止并归档 1 个聊天？", message: "归档会停止所有正在进行的工作。", confirmLabel: "停止并归档", danger: true }
      : { title: "要归档 1 个优先聊天吗？", message: "最近的聊天不会被归档", confirmLabel: "归档" });
    let result!: Promise<boolean>;
    act(() => {
      result = showConfirm({
        ...optionsFor(false),
        subscribe: listener => {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        resolveOptions: () => optionsFor(running),
      });
    });

    const initialConfirm = screen.getByRole("button", { name: "归档" });
    expect(initialConfirm.getAttribute("data-variant")).toBe("primary");
    expect(document.activeElement).toBe(initialConfirm);

    // Clicking confirm when running became true synchronously before subscribe fires must upgrade instead of resolving true.
    running = true;
    fireEvent.click(initialConfirm);
    expect(screen.getByRole("dialog", { name: "停止并归档 1 个聊天？" })).toBeTruthy();
    const cancelBtn = screen.getByRole("button", { name: "取消" });
    const dangerConfirm = screen.getByRole("button", { name: "停止并归档" });
    expect(dangerConfirm.getAttribute("data-variant")).toBe("danger");
    expect(document.activeElement).toBe(cancelBtn);

    fireEvent.click(dangerConfirm);
    expect(await result).toBe(true);
    expect(listeners.size).toBe(0);
  });
});
