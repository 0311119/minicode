/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n";
import { NewTabPage, newTabShortcuts, type NewTabAction } from "./NewTabPage";

const actions = (changes: boolean): NewTabAction[] => [
  { id: "sidechat", title: "聊天", icon: null },
  { id: "diff", title: "变更", isDefaultShortcut: changes, icon: null },
  { id: "terminal", title: "终端", icon: null },
  { id: "files", title: "文件", icon: null },
  { id: "browser", title: "浏览器", icon: null },
];
afterEach(() => { cleanup(); localStorage.removeItem("minicode.newTab.clicks"); });

it("shows the Codex default four shortcuts and drops review without changes", () => {
  expect(newTabShortcuts(actions(true), Date.now()).map(action => action.id)).toEqual(["sidechat", "diff", "terminal", "files"]);
  expect(newTabShortcuts(actions(false), Date.now()).map(action => action.id)).toEqual(["sidechat", "terminal", "files", "browser"]);
});

it("ranks shortcuts by clicks from the last week and reports the choice", () => {
  const now = Date.now();
  localStorage.setItem("minicode.newTab.clicks", JSON.stringify([
    { id: "browser", at: now - 1000 }, { id: "browser", at: now - 2000 }, { id: "terminal", at: now - 8 * 24 * 60 * 60 * 1000 },
  ]));
  const onSelect = vi.fn();
  render(<NewTabPage actions={actions(false)} onSelect={onSelect} />);
  expect(Array.from(document.querySelectorAll(".mc-new-tab-grid > button")).map(button => button.textContent)).toEqual(["浏览器", "聊天", "终端", "文件"]);
  fireEvent.click(screen.getByRole("button", { name: "终端" }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("terminal");
  expect(JSON.parse(localStorage.getItem("minicode.newTab.clicks")!).filter((click: { id: string }) => click.id === "terminal")).toHaveLength(1);
});

it("pins shortcuts from the Codex options menu and the customize mode, then resets", () => {
  localStorage.removeItem("minicode.newTab.pins");
  render(<NewTabPage actions={actions(false)} onSelect={vi.fn()} />);
  const tiles = () => Array.from(document.querySelectorAll(".mc-new-tab-grid > button")).map(button => button.textContent);
  fireEvent.click(screen.getByRole("button", { name: "更多工具和快捷方式选项" }));
  fireEvent.click(screen.getByRole("button", { name: "取消固定 浏览器" }));
  expect(tiles()).toEqual(["聊天", "终端", "文件"]);
  const stored = JSON.parse(localStorage.getItem("minicode.newTab.pins")!);
  expect(stored.pins).toEqual(["sidechat", "terminal", "files"]);
  expect(stored.order).toEqual(["sidechat", "terminal", "files", "browser", "diff"]);
  fireEvent.click(screen.getByRole("menuitem", { name: "自定义" }));
  expect(screen.getByRole("heading", { name: "自定义" })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "变更" }));
  expect(screen.getByRole("checkbox", { name: "变更" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "完成" }));
  expect(tiles()).toEqual(["聊天", "终端", "文件", "变更"]);
  fireEvent.click(screen.getByRole("button", { name: "更多工具和快捷方式选项" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "恢复默认" }));
  expect(tiles()).toEqual(["聊天", "终端", "文件", "浏览器"]);
  expect(localStorage.getItem("minicode.newTab.pins")).toBeNull();
});

it("localizes Open and menu headings in both zh-CN and en-US", () => {
  const { rerender } = render(<LanguageProvider locale="zh-CN"><NewTabPage actions={actions(false)} onSelect={vi.fn()} /></LanguageProvider>);
  expect(screen.getByRole("heading", { name: "打开" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "更多工具和快捷方式选项" }));
  expect(screen.getByRole("menuitem", { name: "自定义" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "恢复默认" })).toBeTruthy();

  rerender(<LanguageProvider locale="en-US"><NewTabPage actions={actions(false)} onSelect={vi.fn()} /></LanguageProvider>);
  expect(screen.getByRole("heading", { name: "Open" })).toBeTruthy();
});

it("lists files and images created in this chat and opens the chosen one", () => {
  const onOpenArtifact = vi.fn();
  render(<NewTabPage actions={actions(false)} onSelect={vi.fn()} onOpenArtifact={onOpenArtifact} artifacts={[
    { artifactId: "image-1", title: "pelican.png", kind: "image", generated: true },
    { artifactId: "file-1", title: "report.md", kind: "file" },
  ]} />);
  const section = screen.getByRole("heading", { name: "在聊天中创建" }).closest("section")!;
  expect(section.textContent).toContain("生成的图像");
  fireEvent.click(screen.getByRole("button", { name: /report\.md/ }));
  expect(onOpenArtifact).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ artifactId: "file-1" }));
});
