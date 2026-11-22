/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolCallRecord } from "../../lib/tool-call-reducer";
import type { McpToolResult } from "../../protocol/mcp-tool-result";
import { useAppStore } from "../../stores";
import type { ChatMessage } from "../../stores/types";
import * as clipboard from "../../lib/clipboard";
import * as preview from "../../chat/openAttachmentPreview";
import { SourcesTab } from "./SourcesTab";
import { McpSourceCallDetails } from "./sources/McpSourceCallDetails";

const wave = "UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YRAAAAAAAOgDGPz0AQz++gAG/wAA";
const call = (id: string, result?: McpToolResult, tool = "read"): ToolCallRecord => ({ id, name: `mcp__actual__${tool}`, args: { actual: id }, status: "success", startedAt: 1, durationMs: 1275,
  mcpSource: { server: "actual", tool, result_meta: {} }, mcpResult: result, output: "Flattened output must not be reconstructed", summary: "Flattened summary" });
const message = (id: string, records: ToolCallRecord[]): ChatMessage => ({ id, role: "assistant", content: "", timestamp: 1, terminalStatus: "completed",
  blocks: records.map(record => ({ type: "tool_call", record })) });
const setSources = (messages: ChatMessage[]) => useAppStore.setState({ conversationMessages: { owner: messages } });

beforeEach(() => {
  useAppStore.setState({ conversationId: "different-active-owner", conversations: [{ id: "owner", title: "Owner", updatedAt: "", executionCwd: "/captured" }],
    messages: [], conversationMessages: {}, sideChats: {}, conversationHistoryPages: {}, isConnected: false, reducedMotion: true, resolvedTheme: "light", draft: "Unsaved draft" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.style.overflow = ""; });

describe("ordinary MCP Sources content and raw output", () => {
  it("owns a single result under one disclosure and displays genuine structured and nontext content", () => {
    setSources([message("answer", [call("one", { content: [{ type: "text", text: "Duplicated text" },
      { type: "resource_link", uri: "resource://actual", title: "Actual resource" }, { type: "unknown-native-block", actual: true }], structuredContent: { total: 3 } })])]);
    const { container } = render(<SourcesTab conversationId="owner" />);
    expect(screen.queryByRole("button", { name: "actual" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "read 1 次" }));
    expect(screen.queryByText("Duplicated text")).toBeNull();
    expect(screen.getByText("读取 Actual resource")).toBeTruthy();
    expect(container.textContent).toContain('"total": 3');
    expect(container.textContent).toContain('"unknown-native-block"');
    expect(container.textContent).not.toContain("Flattened");
    expect(container.querySelectorAll(".mc-conversation-source-call-disclosure")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "显示原始工具调用输出" })).toHaveLength(1);
  });

  it("groups repeated calls with individual genuine results and excludes failed requests", () => {
    setSources([message("first", [call("one", { content: [{ type: "text", text: "First real body" }] })]),
      message("second", [call("two", { content: [{ type: "text", text: "Second real body" }] }), { ...call("failed", { content: [{ type: "text", text: "Failed body" }] }), status: "failed" }])]);
    const { container } = render(<SourcesTab conversationId="owner" />);
    fireEvent.click(screen.getByRole("button", { name: "read 2 次" }));
    expect(container.querySelectorAll(".mc-conversation-source-call-disclosure")).toHaveLength(1);
    expect(container.querySelectorAll(".mc-conversation-source-mcp")).toHaveLength(2);
    expect(screen.getByText("First real body")).toBeTruthy();
    expect(screen.getByText("Second real body")).toBeTruthy();
    expect(screen.queryByText("Failed body")).toBeNull();
    expect(screen.getAllByRole("button", { name: "显示原始工具调用输出" })).toHaveLength(2);
  });

  it("keeps old calls without a native result empty and never substitutes their flattened logs", () => {
    const { container } = render(<McpSourceCallDetails record={call("legacy")} conversationId="owner" />);
    expect(screen.getByText("工具未返回内容")).toBeTruthy();
    expect(container.textContent).not.toContain("Flattened");
  });

  it("copies the actual raw result once, handles copy failure truthfully, and restores focus on Escape", async () => {
    const result = { content: [{ type: "text", text: "Actual returned body", _meta: { retained: true } }], structuredContent: { total: 3 }, extension: { retained: true } };
    const copy = vi.spyOn(clipboard, "copyText");
    let finishCopy!: (success: boolean) => void;
    copy.mockImplementationOnce(() => new Promise(resolve => { finishCopy = resolve; }));
    render(<McpSourceCallDetails record={call("actual-call", result)} conversationId="owner" />);
    document.body.style.overflow = "clip";
    const trigger = screen.getByRole("button", { name: "显示原始工具调用输出" });
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "原始 actual.read 工具调用输出" });
    const close = within(dialog).getByRole("button", { name: "关闭对话框" });
    await waitFor(() => expect(document.activeElement).toBe(close));
    expect(document.body.style.overflow).toBe("hidden");
    vi.useFakeTimers();
    const copyButton = within(dialog).getByRole("button", { name: "复制代码" });
    fireEvent.click(copyButton);
    fireEvent.click(copyButton);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copyButton.getAttribute("aria-busy")).toBe("true");
    expect(JSON.parse(copy.mock.calls[0][0]).result).toEqual(result);
    expect(copy.mock.calls[0][0]).not.toContain("Flattened");
    await act(async () => finishCopy(true));
    fireEvent.click(within(dialog).getByRole("button", { name: "已复制" }));
    expect(copy).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(2000));
    copy.mockResolvedValueOnce(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "复制代码" }));
    await act(async () => {});
    expect(within(dialog).queryByRole("button", { name: "已复制" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "复制代码" }).getAttribute("aria-busy")).toBeNull();
    expect(copy).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe("clip");
    expect(useAppStore.getState().draft).toBe("Unsaved draft");
  });

  it("opens a returned image through the shared image menu with the actual owner", async () => {
    const open = vi.spyOn(preview, "openLocalFilePreview").mockReturnValue(true);
    render(<McpSourceCallDetails conversationId="owner" record={call("image-call", { content: [{ type: "image", mimeType: "image/png", data: "actual-base64" }] })} />);
    const image = screen.getByRole("img", { name: "工具返回的图像" });
    fireEvent.contextMenu(image, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "在新标签页中打开图像" }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: "image-call:0", conversationId: "owner", mediaType: "image/png", kind: "image", url: "data:image/png;base64,actual-base64" }));
  });
});

describe("returned audio lifetime", () => {
  it("releases validated audio after a genuine playback error and rejects a mismatched replacement", async () => {
    const OriginalUrl = URL;
    const create = vi.fn((_blob: Blob) => "blob:actual-audio");
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends OriginalUrl { static createObjectURL = create; static revokeObjectURL = revoke; });
    const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const view = render(<McpSourceCallDetails record={call("audio-call", { content: [{ type: "audio", mimeType: "audio/wav", data: wave }] })} conversationId="owner" />);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const audio = view.container.querySelector("audio")!;
    expect(audio.getAttribute("src")).toBe("blob:actual-audio");
    expect(create.mock.calls[0][0]).toMatchObject({ type: "audio/wav", size: 60 });
    fireEvent.error(audio);
    expect(screen.getByText("音频不可用")).toBeTruthy();
    expect(revoke).toHaveBeenCalledWith("blob:actual-audio");
    expect(load).toHaveBeenCalledTimes(1);
    view.rerender(<McpSourceCallDetails record={call("audio-call", { content: [{ type: "audio", mimeType: "audio/mpeg", data: wave }] })} conversationId="owner" />);
    await waitFor(() => expect(screen.getByText("音频不可用")).toBeTruthy());
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("releases the previous source on replacement and the current source on unmount", async () => {
    const OriginalUrl = URL;
    let sequence = 0;
    const create = vi.fn((_blob: Blob) => `blob:validated-${++sequence}`);
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends OriginalUrl { static createObjectURL = create; static revokeObjectURL = revoke; });
    const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const record = (mimeType: string) => call("audio-call", { content: [{ type: "audio", mimeType, data: wave }] });
    const view = render(<McpSourceCallDetails record={record("audio/wav")} conversationId="owner" />);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const audio = view.container.querySelector("audio")!;
    expect(audio.getAttribute("src")).toBe("blob:validated-1");

    view.rerender(<McpSourceCallDetails record={record("audio/x-wav")} conversationId="owner" />);
    expect(audio.getAttribute("src")).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:validated-1");
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(audio.getAttribute("src")).toBe("blob:validated-2");

    view.unmount();
    expect(audio.getAttribute("src")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    expect(revoke.mock.calls).toEqual([["blob:validated-1"], ["blob:validated-2"]]);
  });
});
