/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../stores";
import { DiffCell } from "./DiffCell";
import type { DiffCellState } from "./cellTypes";
import { TranscriptReadingContext } from "../transcriptReadingState";
import * as attachmentPreview from "../openAttachmentPreview";

const cell: DiffCellState = {
  kind: "diff",
  id: "diff-all",
  status: "updated",
  files: [
    { path: "src/a.ts", patch: "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-oldA\n+newA", additions: 1, deletions: 1 },
    { path: "src/b.ts", patch: "diff --git a/src/b.ts b/src/b.ts\n@@ -4,0 +5 @@\n+newB", additions: 1, deletions: 0, changeType: "created" },
  ],
  summary: { added: 2, deleted: 1, modifiedFiles: 2 },
  collapsed: false,
  createdAt: 1,
};

function diffText(text: string): HTMLElement[] {
  return [...document.querySelectorAll(".inline-diff-render-scope")]
    .flatMap(host => within(host.shadowRoot!.firstElementChild as HTMLElement).queryAllByText(text));
}

describe("DiffCell", () => {
  beforeEach(() => useAppStore.setState({ workingDirectory: "", activeEditorPath: null, diffReview: null }));
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("renders a collapsed final card with review and revert actions", () => {
    const { container } = render(<DiffCell cell={cell} />);
    expect(screen.getByText("已编辑 2 个文件")).toBeTruthy();
    expect(container.querySelectorAll(".diff-file-section")).toHaveLength(2);
    expect(diffText("oldA")).toHaveLength(0);
    expect(diffText("newA")).toHaveLength(0);
    expect(diffText("newB")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "查看变更" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "撤销" })).toBeTruthy();
    expect(container.querySelectorAll('.diff-file-toggle[aria-expanded="false"]')).toHaveLength(2);
    expect(container.querySelectorAll(".diff-file-section")).toHaveLength(2);
    expect(container.querySelectorAll(".diff-file-section-header")).toHaveLength(2);
    expect(container.querySelectorAll(".diff-file-section-header > .diff-file-path-controls > .diff-cell-file-path")).toHaveLength(2);
  });

  it("updates the same completed file row and static count without replaying animation history", () => {
    const { container, rerender } = render(<DiffCell cell={cell} />);
    const firstRow = container.querySelector(".diff-file-section");
    const count = firstRow?.querySelector(".diff-cell-added");
    expect(count?.textContent).toBe("+1");
    expect(count?.hasAttribute("data-animating")).toBe(false);
    rerender(<DiffCell cell={{
      ...cell,
      files: [{ ...cell.files[0], additions: 3 }, cell.files[1]],
      summary: { ...cell.summary, added: 4 },
    }} />);
    expect(container.querySelector(".diff-file-section")).toBe(firstRow);
    expect(firstRow?.querySelector(".diff-cell-added")).toBe(count);
    expect(count?.textContent).toBe("+3");
    expect(count?.querySelector(".rolling-number-old")).toBeNull();
    expect(count?.hasAttribute("data-animating")).toBe(false);
  });

  it("expands each file independently without opening review", () => {
    render(<DiffCell cell={cell} />);
    expect(screen.getByText("src/a.ts")).toBeTruthy();
    expect(diffText("oldA")).toHaveLength(0);
    expect(diffText("newA")).toHaveLength(0);
    const disclosure = screen.getByRole("button", { name: "展开 src/a.ts 的差异" });
    fireEvent.focus(disclosure);
    expect(document.querySelector(".diff-cell-hover-preview")).toBeNull();
    fireEvent.click(disclosure);
    expect(diffText("oldA")).toHaveLength(1);
    expect(diffText("newA")).toHaveLength(1);
    expect(diffText("newB")).toHaveLength(0);
    expect(useAppStore.getState().diffReview).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开 src/b.ts 的差异" }));
    expect(diffText("newB")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "收起 src/a.ts 的差异" }));
    expect(diffText("oldA")).toHaveLength(0);
    expect(diffText("newA")).toHaveLength(0);
    expect(diffText("newB")).toHaveLength(1);
  });

  it("retains file disclosure after a virtual row remount without borrowing another transcript's choice", () => {
    const reading = new Map<string, unknown>();
    const mount = (preferences = reading) => render(<TranscriptReadingContext.Provider value={preferences}>
      <DiffCell cell={cell} conversationId="A" />
    </TranscriptReadingContext.Provider>);
    let view = mount();
    fireEvent.click(screen.getByRole("button", { name: "展开 src/b.ts 的差异" }));
    view.unmount();
    view = mount(new Map());
    expect(diffText("newB")).toHaveLength(0);
    view.unmount();
    mount();
    expect(diffText("newB")).toHaveLength(1);
    expect(diffText("newA")).toHaveLength(0);
  });

  it("allows disclosure in a read-only transcript without review or revert actions", () => {
    render(<DiffCell cell={cell} showActions={false} />);
    expect(screen.queryByRole("button", { name: "查看变更" })).toBeNull();
    expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开 src/a.ts 的差异" }));
    expect(diffText("newA")).toHaveLength(1);
  });

  it("shows three files by default and can fold the remaining file rows again", () => {
    const files = Array.from({ length: 5 }, (_,index) => ({ ...cell.files[0], path: `src/${index}.ts` }));
    const { container } = render(<DiffCell cell={{ ...cell, files }} />);
    expect(container.querySelectorAll(".diff-file-section")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "再显示 2 个文件" }));
    expect(container.querySelectorAll(".diff-file-section")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "收起文件列表" }));
    expect(container.querySelectorAll(".diff-file-section")).toHaveLength(3);
  });

  it("opens the selected file's patch rather than the first file", () => {
    useAppStore.setState({ workingDirectory: "C:/Desktop/MiniCode", conversationId: "diff-owner", workspaceFileTabs: [] });
    render(<DiffCell cell={cell} conversationId="owner" workspaceRoot="/review-workspace" />);
    fireEvent.click(screen.getByRole("button", { name: "src/b.ts" }));
    expect(useAppStore.getState().diffReview).toMatchObject({ conversationId: "owner", workspaceRoot: "/review-workspace", selectedPath: "src/b.ts", diff: cell.files[1].patch, mode: "view" });
    expect(screen.getByRole("button", { name: "展开 src/b.ts 的差异" }).getAttribute("aria-expanded")).toBe("false");
  });

  it.each(["metaKey", "ctrlKey"] as const)("opens the source file with %s without switching to review", modifier => {
    const preview = vi.spyOn(attachmentPreview, "openWorkspaceFilePreview").mockReturnValue(true);
    render(<DiffCell cell={cell} conversationId="owner" workspaceRoot="/review-workspace" />);
    fireEvent.click(screen.getByRole("button", { name: "src/b.ts" }), { [modifier]: true });
    expect(preview).toHaveBeenCalledWith({ path: "src/b.ts", workspaceRoot: "/review-workspace", conversationId: "owner", isPreview: false });
    expect(useAppStore.getState().diffReview).toBeNull();
    expect(screen.getByRole("button", { name: "展开 src/b.ts 的差异" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("pins modified file opens to the captured review owner while preserving the selected diff", () => {
    useAppStore.setState({ workingDirectory: "C:/Desktop/MiniCode", conversationId: "diff-owner", workspaceFileTabs: [], diffReview: null });
    render(<DiffCell cell={cell} />);
    fireEvent.click(screen.getByRole("button", { name: "src/b.ts" }));
    fireEvent.click(screen.getByRole("button", { name: "src/a.ts" }), { ctrlKey: true });
    let state = useAppStore.getState();
    expect(state.workspaceFileTabs).toMatchObject([{ path: "src/a.ts", open: true, isPreview: false,
      owner: { conversationId: "diff-owner", executionCwd: "C:/Desktop/MiniCode" } }]);
    expect(state.rightStackTab).toBe(`file:${state.workspaceFileTabs[0].id}`);
    expect(state.diffReview?.selectedPath).toBe("src/b.ts");
    fireEvent.click(screen.getByRole("button", { name: "src/b.ts" }), { metaKey: true });
    state = useAppStore.getState();
    expect(state.workspaceFileTabs).toMatchObject([{ path: "src/a.ts", open: true, isPreview: false },
      { path: "src/b.ts", open: true, isPreview: false, owner: { conversationId: "diff-owner" } }]);
    expect(state.rightStackTab).toBe(`file:${state.workspaceFileTabs[1].id}`);
    expect(state.diffReview?.selectedPath).toBe("src/b.ts");
  });

  it("shows rename evidence as one file section", () => {
    render(<DiffCell cell={{ ...cell, files: [{ path: "src/new.ts", oldPath: "src/old.ts", additions: 0, deletions: 0, changeType: "renamed" }], summary: { added: 0, deleted: 0, modifiedFiles: 1 } }} />);
    expect(screen.getByText("old.ts → new.ts")).toBeTruthy();
    expect(screen.queryByText("重命名")).toBeNull();
  });
});
