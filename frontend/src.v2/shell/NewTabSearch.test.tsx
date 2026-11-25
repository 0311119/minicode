/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n";
import { useAppStore } from "../stores";
import { NewTabSearch } from "./NewTabSearch";

const fixture = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("../desktop/runtime", async importOriginal => ({ ...await importOriginal<object>(), isDesktop: () => false }));
vi.mock("../protocol/workspace", async importOriginal => ({ ...await importOriginal<object>(), searchWorkspaceFiles: fixture.search }));

beforeEach(() => {
  fixture.search.mockReset().mockResolvedValue([{ path: "C:/workspace-a/README.md", name: "README.md" }]);
  useAppStore.setState({ workingDirectory: "C:/workspace-a", conversationId: "owner-a", pendingConversationSwitchId: null,
    editorTabs: [], runtimeCapabilities: null });
});
afterEach(cleanup);

it("opens a result through the current workspace file owner", async () => {
  const onOpenFile = vi.fn();
  render(<NewTabSearch active onOpenFile={onOpenFile} onOpenUrl={vi.fn()} />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input); fireEvent.change(input, { target: { value: "readme" } });
  const option = await screen.findByRole("option", { name: "README.md" });
  expect(fixture.search).toHaveBeenCalledWith("C:/workspace-a", "readme", 8, "file", undefined, expect.any(AbortSignal));
  fireEvent.click(option);
  expect(onOpenFile).toHaveBeenCalledExactlyOnceWith({ path: "C:/workspace-a/README.md", name: "README.md" });
});

it("discards late file suggestions after switching chats", async () => {
  let resolve!: (files: { path: string; name: string }[]) => void;
  fixture.search.mockImplementation(() => new Promise(result => { resolve = result; }));
  const onOpenFile = vi.fn();
  render(<NewTabSearch active onOpenFile={onOpenFile} onOpenUrl={vi.fn()} />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input); fireEvent.change(input, { target: { value: "readme" } });
  await waitFor(() => expect(fixture.search).toHaveBeenCalledOnce());
  const signal = fixture.search.mock.calls[0][5] as AbortSignal;
  act(() => useAppStore.setState({ conversationId: "owner-b", workingDirectory: "C:/workspace-b" }));
  await act(async () => resolve([{ path: "C:/workspace-a/README.md", name: "README.md" }]));
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole("option")).toBeNull();
  expect(input).toHaveProperty("value", "");
  expect(onOpenFile).not.toHaveBeenCalled();
});

it("passes a typed URL to the browser without a file request", () => {
  const onOpenUrl = vi.fn();
  render(<NewTabSearch active onOpenFile={vi.fn()} onOpenUrl={onOpenUrl} />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input); fireEvent.change(input, { target: { value: "https://example.test/path" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenUrl).toHaveBeenCalledExactlyOnceWith("https://example.test/path");
  expect(fixture.search).not.toHaveBeenCalled();
});

it.each([
  ["localhost:43176/page", "http://localhost:43176/page"],
  ["[::1]:43176/page", "http://[::1]:43176/page"],
  ["example.test:8443/path", "https://example.test:8443/path"],
  ["file:///tmp/reference.html", "file:///tmp/reference.html"],
])("uses the browser address rules for %s", (value, expected) => {
  const onOpenUrl = vi.fn();
  render(<NewTabSearch active onOpenFile={vi.fn()} onOpenUrl={onOpenUrl} />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input); fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenUrl).toHaveBeenCalledExactlyOnceWith(expected);
});

it("does not reuse a previous workspace's cached results for the same query", async () => {
  const onOpenFile = vi.fn();
  render(<NewTabSearch active onOpenFile={onOpenFile} onOpenUrl={vi.fn()} />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input); fireEvent.change(input, { target: { value: "readme" } });
  await screen.findByRole("option", { name: "README.md" });
  fixture.search.mockImplementation(() => new Promise(() => {}));
  act(() => useAppStore.setState({ conversationId: "owner-b", workingDirectory: "C:/workspace-b" }));
  fireEvent.focus(input); fireEvent.change(input, { target: { value: "readme" } });
  expect(screen.queryByRole("option", { name: "README.md" })).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenFile).not.toHaveBeenCalled();
});

it("localizes search input accessible label and placeholder across zh-CN and en-US", () => {
  const { rerender } = render(<LanguageProvider locale="zh-CN"><NewTabSearch active onOpenFile={vi.fn()} onOpenUrl={vi.fn()} /></LanguageProvider>);
  expect(screen.getByRole("combobox", { name: "搜索文件或输入网址" })).toHaveProperty("placeholder", "搜索文件或输入网址");

  rerender(<LanguageProvider locale="en-US"><NewTabSearch active onOpenFile={vi.fn()} onOpenUrl={vi.fn()} /></LanguageProvider>);
  expect(screen.getByRole("combobox", { name: "Search files or enter a URL" })).toHaveProperty("placeholder", "Search files or enter a URL");
});
