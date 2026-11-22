/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "../../i18n";
import { useAppStore } from "../../stores";
import type { ServerEvent } from "../../protocol/events";
import type { StreamBuffer } from "../../lib/stream-buffer";
import { handleRuntimeEvent } from "../runtimeEvents";
import { handleChatStreamEvent } from "../chatStreamEvents";
import { projectMessagesToTurns } from "../chatSurfaceState";
import { releaseConversationReadingState } from "../transcriptReadingState";
import { ChatTurn } from "./ChatTurn";

vi.hoisted(() => Object.defineProperty(globalThis, "matchMedia", {
  configurable: true, value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
}));
vi.mock("../../protocol/ws-outbox", () => ({ sendClientCommand: vi.fn(() => true) }));
vi.mock("../../overlays/ToastContainer", () => ({ pushToast: vi.fn() }));

const owner = "reference-2-3-retry";
const otherOwner = "reference-2-3-other";
const buffers = (): StreamBuffer => ({ push: vi.fn(), flush: vi.fn(), destroy: vi.fn() });
const handlers = { textStreamBuffer: buffers(), thinkingStreamBuffer: buffers() };
const currentTurn = () => projectMessagesToTurns(useAppStore.getState().messages, useAppStore.getState().isStreaming)[0];
const view = (conversationId = owner, child = false) => <LanguageProvider locale="zh-CN">
  <ChatTurn turn={currentTurn()} conversationId={conversationId} isTranscriptMode={child} />
</LanguageProvider>;
const retry = (attempt: number, detail: string) => {
  expect(handleRuntimeEvent({
    type: "agent.progress", conversation_id: owner, message_id: "assistant", turn_id: "actual-retry-turn",
    id: `provider:connection:actual-retry-turn:iteration:error:request-${attempt}:reconnecting`,
    operation_id: "provider:connection:actual-retry-turn:iteration", stage: "status", phase: "recover",
    status: "info", visibility: "timeline", provider_state: "reconnecting", message: `Reconnecting ${attempt}/5`,
    retry_attempt: attempt, max_retries: 5, error_message: detail, detail, timestamp: attempt * 1000,
  } as ServerEvent, owner)).toBe(true);
};
const complete = () => {
  handleChatStreamEvent({
    type: "item.completed", conversation_id: owner, message_id: "assistant", turn_id: "actual-retry-turn",
    item: { id: "model-final", type: "agent_message", text: "已完成验证。", source: "model_final", status: "completed" },
    finish_reason: "stop",
  } as ServerEvent, owner, handlers);
  handleChatStreamEvent({
    type: "done", conversation_id: owner, message_id: "assistant", turn_id: "actual-retry-turn", status: "completed", usage: {},
  } as ServerEvent, owner, handlers);
};

beforeEach(() => {
  releaseConversationReadingState(owner);
  releaseConversationReadingState(otherOwner);
  useAppStore.setState({
    conversationId: owner, pendingConversationSwitchId: null, isStreaming: true,
    conversationStreaming: { [owner]: true }, conversationMessages: {}, sideChats: {}, agentProgress: [],
    draft: "保留的主聊天草稿", viewMode: "normal", messages: [
      { id: "user", role: "user", content: "核对真实重试记录", timestamp: 1 },
      { id: "assistant", role: "assistant", content: "", timestamp: 2, isStreaming: true, turnId: "actual-retry-turn", blocks: [] },
    ],
  });
});
afterEach(() => {
  cleanup();
  releaseConversationReadingState(owner);
  releaseConversationReadingState(otherOwner);
});

it.each([false, true])("keeps explicitly read retry errors through live updates, final completion and owner remount, child=%s", async child => {
  const firstError = "rate limit exceeded: token rate limit in eastus2";
  const nextError = "Second actual gateway interruption";
  retry(1, firstError);
  let rendered = render(view(owner, child));
  if (!child) await screen.findByText("核对真实重试记录");
  const summary = screen.getByRole("button", { name: /正在重新连接 1\/5/ });
  expect(summary.querySelector('[data-source-icon="wifi-light-16"]')).toBeTruthy();
  expect(screen.queryByText(firstError)).toBeNull();
  fireEvent.click(summary);
  expect(screen.getByText(firstError)).toBeTruthy();
  expect(rendered.container.querySelector(".error-cell-danger")).toBeNull();
  act(() => retry(2, nextError));
  rendered.rerender(view(owner, child));
  expect(screen.getByRole("button", { name: /正在重新连接 2\/5/ })).toBe(summary);
  expect(summary.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText(firstError)).toBeTruthy();
  expect(screen.getByText(nextError)).toBeTruthy();

  act(complete);
  rendered.rerender(view(owner, child));
  expect(screen.getByRole("button", { name: "收起处理步骤" })).toBeTruthy();
  expect(screen.getByText("已完成验证。")).toBeTruthy();
  expect(screen.getByText(firstError)).toBeTruthy();
  expect(screen.getByText(nextError)).toBeTruthy();
  expect(rendered.container.querySelector(".user-cell-wrap") !== null).toBe(!child);
  rendered.unmount();
  rendered = render(view(otherOwner, child));
  expect(screen.getByRole("button", { name: "展开处理步骤" })).toBeTruthy();
  expect(screen.queryByText(firstError)).toBeNull();
  rendered.unmount();
  rendered = render(view(owner, child));
  expect(screen.getByText(firstError)).toBeTruthy();
  expect(screen.getByText(nextError)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "收起处理步骤" }));
  expect(screen.queryByText(firstError)).toBeNull();
  rendered.unmount();
  render(view(owner, child));
  expect(screen.getByRole("button", { name: "展开处理步骤" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "展开处理步骤" }));
  expect(screen.getByRole("button", { name: /正在重新连接 2\/5/ }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText(firstError)).toBeTruthy();
  expect(useAppStore.getState().draft).toBe("保留的主聊天草稿");
});

it("folds an unread retry when the complete final item arrives and keeps its original evidence on reopen", () => {
  const originalError = "Actual disconnected response stream";
  retry(1, originalError);
  const rendered = render(view());
  expect(screen.getByRole("button", { name: /正在重新连接 1\/5/ })).toBeTruthy();
  act(complete);
  rendered.rerender(view());
  expect(screen.getByRole("button", { name: "展开处理步骤" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /正在重新连接 1\/5/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "展开处理步骤" }));
  fireEvent.click(screen.getByRole("button", { name: /正在重新连接 1\/5/ }));
  expect(screen.getByText(originalError)).toBeTruthy();
});
