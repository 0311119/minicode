/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../stores";
import { ConversationResourceRow } from "./ConversationResourceRow";
import { collectConversationResourceProvenance, type ConversationResourceItem } from "./conversationSources";
import { useMcpAppSurfaces } from "./mcp-apps/app-surfaces";
import * as preview from "./openAttachmentPreview";

beforeEach(() => {
  useMcpAppSurfaces.setState({ entries: [] });
  useAppStore.setState({ conversationId: "different-active", conversations: [], workingDirectory: "/different", isConnected: false, resolvedTheme: "light", rightStackTab: "tasks" });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("resource row ownership and actual targets", () => {
  it("keeps captured file roots and exact selection ranges after a workspace switch", () => {
    const [item] = collectConversationResourceProvenance([{ id: "input", role: "user", content: "", timestamp: 1,
      contextRefs: [{ kind: "file", name: "a.ts", path: "src/a.ts", workspaceRoot: "/captured",
        range: { startLineNumber: 7, startColumn: 3, endLineNumber: 10, endColumn: 1 } }] }], { conversationId: "owner", workspaceRoot: "/captured" }).sources;
    useAppStore.setState({ conversations: [{ id: "owner", title: "Owner", updatedAt: "", executionCwd: "/moved", projectlessBrowserRoot: "/moved-browser" }] });
    const open = vi.spyOn(preview, "openWorkspaceFilePreview").mockReturnValue(true);
    render(<ConversationResourceRow item={item} />);
    fireEvent.click(screen.getByText("a.ts:7–9"));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ path: "src/a.ts", conversationId: "owner", workspaceRoot: "/captured", pathRoot: "/captured",
      fileOwner: { scopeId: "conversation:owner", conversationId: "owner", executionCwd: "/captured", browserRoot: "/captured" },
      line: 7, column: 3, endLine: 10, endColumn: 1 }));
  });

  it("retains a projectless browser namespace while resolving files from the frozen execution cwd", () => {
    useAppStore.setState({ conversations: [{ id: "owner", title: "Owner", updatedAt: "", executionCwd: "/captured", projectlessBrowserRoot: "/projectless/browser" }] });
    const [item] = collectConversationResourceProvenance([{ id: "answer", role: "assistant", content: "", timestamp: 1, terminalStatus: "completed",
      replyAttachments: [{ path: "reports/final.txt", size: 1, isImage: false, purpose: "output" }] }], { conversationId: "owner", workspaceRoot: "/captured" }).outputs;
    const open = vi.spyOn(preview, "openWorkspaceFilePreview").mockReturnValue(true);
    render(<ConversationResourceRow item={item} output />);
    fireEvent.click(screen.getByText("final.txt"));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ pathRoot: "/captured", fileOwner: {
      scopeId: "conversation:owner", conversationId: "owner", executionCwd: "/captured", browserRoot: "/projectless/browser",
    } }));
  });

  it("keeps ordinary MCP rows static and opens only a genuine app registered for that owner", () => {
    const app = { id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", server: "actual", tool: "read", resourceUri: "ui://actual/report", displayMode: "inline" as const, title: "Actual app", readOnly: false };
    const item: ConversationResourceItem = { id: "mcp:actual", label: "Actual provider", kind: "mcp", source: "mcp", detail: "actual.read", messageId: "answer", conversationId: "owner",
      references: [{ messageId: "answer", toolCallId: "call" }], mcpAppId: app.id };
    render(<ConversationResourceRow item={item} details />);
    expect(screen.queryByRole("button", { name: "Actual provider" })).toBeNull();
    const entry = { app, conversationId: "other-owner", scopeId: "different-active", readOnly: false, inlineTarget: null, panelTarget: null, panelOpen: false };
    act(() => useMcpAppSurfaces.setState({ entries: [entry] }));
    expect(screen.queryByRole("button", { name: "Actual provider" })).toBeNull();
    act(() => useMcpAppSurfaces.setState({ entries: [{ ...entry, conversationId: "owner" }] }));
    fireEvent.click(screen.getByRole("button", { name: "Actual provider" }));
    expect(useAppStore.getState().rightStackTab).toBe(`mcp-app:${app.id}`);
    expect(useMcpAppSurfaces.getState().entries[0].panelOpen).toBe(true);
  });

  it("selects declared light/dark artwork and falls back after a real load failure without inferring a brand", () => {
    const item: ConversationResourceItem = { id: "mcp:actual", label: "OpenAI-looking name", kind: "mcp", source: "mcp", detail: "actual.read", messageId: "answer",
      references: [], provider: { id: "actual", title: "Actual", icons: [{ src: "https://actual.test/light.svg", theme: "light" }, { src: "https://actual.test/dark.svg", theme: "dark" }] } };
    const { container } = render(<ConversationResourceRow item={item} details />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://actual.test/light.svg");
    act(() => useAppStore.setState({ resolvedTheme: "dark" }));
    const dark = container.querySelector("img")!;
    expect(dark.getAttribute("src")).toBe("https://actual.test/dark.svg");
    fireEvent.error(dark);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".brand-icon")?.getAttribute("data-brand")).toBe("generic");
    expect(container.querySelector("svg")).toBeTruthy();
  });
});
