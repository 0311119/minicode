/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentProcessSummary } from "./AgentProcessSummary";
import { projectMessagesToTurns } from "../../chat/chatSurfaceState";
import type { ChatMessage } from "../../stores/types";

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("AgentProcessSummary", () => {
  it("updates real elapsed time while running and switches to settled worked copy at completion", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const props = { processExpanded: true, hasTimelineItems: true, startedAt: 53_000, onToggle: () => undefined };
    const view = render(<AgentProcessSummary {...props} status="running" durationMs={null} />);
    expect(screen.getByText("已处理 47秒")).toBeTruthy();
    expect(view.container.querySelector('[data-running="true"]')).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText("已处理 48秒")).toBeTruthy();
    view.rerender(<AgentProcessSummary {...props} status="completed" durationMs={48_000} />);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText("用时 48秒")).toBeTruthy();
  });

  it("shows only completed state and elapsed seconds in the settled heading", () => {
    render(
      <AgentProcessSummary
        status="completed"
        processExpanded={false}
        hasTimelineItems
        durationMs={26_000}
        onToggle={() => undefined}
      />,
    );

    expect(screen.getByText("用时 26秒")).toBeTruthy();
    expect(screen.queryByText(/个工具|个失败|输入|输出|推理/)).toBeNull();
  });

  it("waits for a full elapsed second and freezes whole seconds at completion", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const props = { processExpanded: true, hasTimelineItems: true, startedAt: 99_050, onToggle: () => undefined };
    const view = render(<AgentProcessSummary {...props} status="running" durationMs={null} />);
    expect(screen.getByText("处理中")).toBeTruthy();
    expect(screen.queryByText(/不到|0秒|0\.9/)).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText("已处理 1秒")).toBeTruthy();
    view.rerender(<AgentProcessSummary {...props} status="completed" durationMs={1_950} />);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText("用时 1秒")).toBeTruthy();
    view.rerender(<AgentProcessSummary {...props} status="completed" durationMs={950} />);
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.queryByText(/不到|0秒/)).toBeNull();
  });

  it("shows Codex-aligned plain stopped wording without an alert icon", () => {
    const { container, rerender } = render(
      <AgentProcessSummary
        status="stopped"
        processExpanded={false}
        hasTimelineItems={false}
        durationMs={null}
        onToggle={() => undefined}
      />,
    );
    expect(screen.getByText("你已停止")).toBeTruthy();
    expect(container.querySelector(".agent-loop-process-summary-icon")).toBeNull();
    rerender(
      <AgentProcessSummary
        status="stopped"
        processExpanded={false}
        hasTimelineItems={false}
        durationMs={5_000}
        onToggle={() => undefined}
      />,
    );
    expect(screen.getByText("你在 5秒 后停止了")).toBeTruthy();
  });

  it("shows only the animated processing status when no activity has arrived", () => {
    const onToggle = vi.fn();
    const { container } = render(
      <AgentProcessSummary
        status="running"
        processExpanded={false}
        hasTimelineItems={false}
        durationMs={null}
        onToggle={onToggle}
      />,
    );

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status", { name: "处理中" })).toBeTruthy();
    const processingStatus = container.querySelector(".agent-loop-process-summary-status");
    expect(processingStatus?.getAttribute("data-running")).toBe("true");
    expect(processingStatus?.querySelector(".agent-loop-process-summary-status-label")?.textContent)
      .toBe("处理中");
    expect(processingStatus?.querySelector(".agent-loop-process-summary-status-sheen"))
      .toBeNull();
    expect(container.querySelector(".agent-loop-thinking-spinner")).toBeNull();
    expect(container.querySelector(".agent-loop-process-summary-icon")).toBeNull();
    expect(screen.queryByText("正在连接模型")).toBeNull();
    expect(screen.queryByText("模型生成中")).toBeNull();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("lets the reader reopen running work before a final answer exists", () => {
    const onToggle = vi.fn();
    render(
      <AgentProcessSummary
        status="running"
        processExpanded={false}
        hasTimelineItems
        durationMs={null}
        onToggle={onToggle}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "展开处理步骤" }));
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("keeps the running heading compact above an expanded authoritative timeline", () => {
    const { container } = render(
      <AgentProcessSummary
        status="running"
        processExpanded
        hasTimelineItems
        durationMs={null}
        onToggle={() => undefined}
      />,
    );

    expect(container.querySelector(".agent-loop-process-summary-status-label")?.textContent)
      .toBe("处理中");
    expect(screen.queryByText(/个工具|个失败/)).toBeNull();
  });

  it("shows localized failed and incomplete labels with or without elapsed seconds and never labels crash recovery completed", () => {
    const view = render(
      <AgentProcessSummary
        status="failed"
        processExpanded={false}
        hasTimelineItems={false}
        durationMs={1_500}
        onToggle={() => undefined}
      />,
    );

    expect(screen.getByRole("status", { name: "处理失败（用时 1秒）" })).toBeTruthy();
    expect(screen.getByText("处理失败（用时 1秒）")).toBeTruthy();
    expect(view.container.querySelector('.agent-loop-process-summary-status[data-status="failed"]')).toBeTruthy();
    expect(view.container.querySelector(".agent-loop-process-summary-icon")).toBeNull();
    expect(screen.queryByText(/已完成/)).toBeNull();

    view.rerender(
      <AgentProcessSummary
        status="failed"
        processExpanded={false}
        hasTimelineItems={false}
        durationMs={500}
        onToggle={() => undefined}
      />,
    );
    expect(screen.getByRole("status", { name: "处理失败" })).toBeTruthy();

    view.rerender(
      <AgentProcessSummary
        status="partial"
        processExpanded={false}
        hasTimelineItems
        durationMs={138}
        onToggle={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "展开处理步骤" })).toBeTruthy();
    expect(screen.getByText("处理未完成")).toBeTruthy();
    expect(view.container.querySelector('.agent-loop-process-summary-status[data-status="partial"]')).toBeTruthy();
    expect(screen.queryByText(/已完成|你已停止/)).toBeNull();

    view.rerender(
      <AgentProcessSummary
        status="partial"
        processExpanded={true}
        hasTimelineItems
        durationMs={5_000}
        onToggle={() => undefined}
      />,
    );
    expect(screen.getByText("处理未完成（用时 5秒）")).toBeTruthy();
    expect(screen.queryByText(/已完成|你已停止/)).toBeNull();
  });

  it("maps crash-recovered partial and runtime_interrupted assistant messages to partial turn status distinct from manual stop", () => {
    const partialMessages: ChatMessage[] = [
      { id: "u-crash-1", role: "user", content: "Run crash check", artifacts: [], timestamp: 100 },
      {
        id: "a-crash-1",
        role: "assistant",
        content: "",
        artifacts: [],
        timestamp: 200,
        durationMs: 138,
        terminalStatus: "partial",
        terminationReason: "run_in_progress",
        blocks: [
          {
            type: "tool_call",
            record: { id: "call-1", name: "run_command", args: { command: "sleep 90" }, status: "partial", resultKind: "command" },
          },
          { type: "text", itemId: "iter:1:agent-message:1", content: "Partial output preserved", source: "model_final", status: "completed", isStreaming: false },
        ],
      },
    ];
    const [partialTurn] = projectMessagesToTurns(partialMessages, false, "/repo");
    expect(partialTurn.status).toBe("partial");
    expect(partialTurn.committedCells.some((cell) => cell.kind === "exec" && cell.status === "partial")).toBe(true);
    expect(partialTurn.finalAnswerCell?.markdownSource).toContain("Partial output preserved");

    const runtimeInterruptedMessages: ChatMessage[] = [
      { id: "u-crash-2", role: "user", content: "Second run", artifacts: [], timestamp: 300 },
      {
        id: "a-crash-2",
        role: "assistant",
        content: "",
        artifacts: [],
        timestamp: 400,
        durationMs: 250,
        terminalStatus: "interrupted",
        terminationReason: "runtime_interrupted",
        blocks: [],
      },
    ];
    const [interruptedCrashTurn] = projectMessagesToTurns(runtimeInterruptedMessages, false, "/repo");
    expect(interruptedCrashTurn.status).toBe("partial");

    const [manualStopTurn] = projectMessagesToTurns([
      { id: "u-stop", role: "user", content: "Manual stop", artifacts: [], timestamp: 500 },
      { id: "a-stop", role: "assistant", content: "", artifacts: [], timestamp: 600, terminalStatus: "interrupted", terminationReason: "user_cancelled", blocks: [] },
    ], false, "/repo");
    expect(manualStopTurn.status).toBe("interrupted");
  });
});
