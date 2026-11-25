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
});
