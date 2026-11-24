/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
  expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual(["浏览器", "聊天", "终端", "文件"]);
  fireEvent.click(screen.getByRole("button", { name: "终端" }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("terminal");
  expect(JSON.parse(localStorage.getItem("minicode.newTab.clicks")!).filter((click: { id: string }) => click.id === "terminal")).toHaveLength(1);
});
