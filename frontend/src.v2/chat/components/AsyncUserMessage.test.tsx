/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppStore } from "../../stores";
import { loadPromptDrafts } from "../../stores/prompt-drafts";
import type { TextContentBlock } from "../../stores/types";
import { AsyncUserMessage } from "./AsyncUserMessage";
import { sendChatMessage } from "../sendChatMessage";

vi.mock("../sendChatMessage", () => ({ sendChatMessage: vi.fn(async () => false) }));
beforeEach(() => { vi.clearAllMocks(); localStorage.removeItem("minicode.agentPromptDrafts"); useAppStore.setState({ promptDrafts: {}, conversationId: "question-owner", messages: [
  { id: "new-answer", turnId: "new-unrelated-turn", role: "assistant", content: "new work", artifacts: [], timestamp: 2, isStreaming: true },
], conversationMessages: {}, sideChats: {} }); });
afterEach(() => { cleanup(); localStorage.removeItem("minicode.agentPromptDrafts"); });

it("answers the question's original owning turn even when another turn is now visible", async () => {
  render(<AsyncUserMessage conversationId="question-owner" turnId="question-original-turn" readOnly={false}
    message={{ type: "text", itemId: "original-question", content: "Select a choice", delivery: "async", questions: [{ title: "Choice", options: ["Keep original"] }] }} />);
  fireEvent.click(screen.getByRole("button", { name: "发送回答" }));
  await waitFor(() => expect(sendChatMessage).toHaveBeenCalledWith(expect.objectContaining({ asyncRequestId: "original-question",
    busyBehavior: "steer", expectedTurnId: "question-original-turn" })));
  expect((screen.getByRole("radio", { name: "Keep original" }) as HTMLInputElement).checked).toBe(true);
});

const questionMessage: TextContentBlock = { type: "text", itemId: "draft-question", content: "Select a choice", delivery: "async",
  questions: [{ title: "Choice", options: ["Keep original", "Change scope"] }] };

it("restores each question's saved draft after the message remounts", () => {
  const message: TextContentBlock = { ...questionMessage, questions: [...questionMessage.questions!, { title: "Timing" }] };
  const props = { conversationId: "question-owner", turnId: "question-original-turn", readOnly: false, message };
  const first = render(<AsyncUserMessage {...props} />);
  fireEvent.click(screen.getByRole("radio", { name: "其他" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Choice" }), { target: { value: "Keep the draft scope" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Timing" }), { target: { value: "Next week" } });
  first.unmount();
  useAppStore.setState({ promptDrafts: loadPromptDrafts() });
  render(<AsyncUserMessage {...props} />);

  expect((screen.getByRole("radio", { name: "其他" }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("textbox", { name: "Choice" }) as HTMLTextAreaElement).value).toBe("Keep the draft scope");
  expect((screen.getByRole("textbox", { name: "Timing" }) as HTMLTextAreaElement).value).toBe("Next week");
});

it("preserves freeform text while a suggested answer is selected and restores it on Other", async () => {
  const props = { conversationId: "question-owner", turnId: "question-original-turn", readOnly: false, message: questionMessage };
  const first = render(<AsyncUserMessage {...props} />);
  fireEvent.click(screen.getByRole("radio", { name: "其他" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Choice" }), { target: { value: "A retained custom answer" } });
  fireEvent.click(screen.getByRole("radio", { name: "Change scope" }));
  expect(screen.queryByRole("textbox", { name: "Choice" })).toBeNull();
  first.unmount();
  render(<AsyncUserMessage {...props} />);
  expect((screen.getByRole("radio", { name: "Change scope" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "其他" }));
  expect((screen.getByRole("textbox", { name: "Choice" }) as HTMLTextAreaElement).value).toBe("A retained custom answer");
  fireEvent.click(screen.getByRole("button", { name: "发送回答" }));
  await waitFor(() => expect(sendChatMessage).toHaveBeenCalledWith(expect.objectContaining({
    displayContent: "Choice\nA retained custom answer", backendContent: "Choice\nA retained custom answer", expectedTurnId: "question-original-turn",
  })));
});

it("keeps drafts isolated by their actual conversation and turn owners", () => {
  const props = { conversationId: "question-owner", turnId: "question-original-turn", readOnly: false, message: questionMessage };
  const view = render(<AsyncUserMessage {...props} />);
  fireEvent.click(screen.getByRole("radio", { name: "其他" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Choice" }), { target: { value: "Original owner draft" } });

  view.rerender(<AsyncUserMessage {...props} conversationId="another-conversation" />);
  expect((screen.getByRole("radio", { name: "Keep original" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "其他" }));
  expect((screen.getByRole("textbox", { name: "Choice" }) as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(screen.getByRole("textbox", { name: "Choice" }), { target: { value: "Other conversation draft" } });

  view.rerender(<AsyncUserMessage {...props} turnId="another-turn" />);
  expect((screen.getByRole("radio", { name: "Keep original" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "其他" }));
  expect((screen.getByRole("textbox", { name: "Choice" }) as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(screen.getByRole("textbox", { name: "Choice" }), { target: { value: "Other turn draft" } });

  view.rerender(<AsyncUserMessage {...props} />);
  expect((screen.getByRole("textbox", { name: "Choice" }) as HTMLTextAreaElement).value).toBe("Original owner draft");
  view.rerender(<AsyncUserMessage {...props} conversationId="another-conversation" />);
  expect((screen.getByRole("textbox", { name: "Choice" }) as HTMLTextAreaElement).value).toBe("Other conversation draft");
  view.rerender(<AsyncUserMessage {...props} turnId="another-turn" />);
  expect((screen.getByRole("textbox", { name: "Choice" }) as HTMLTextAreaElement).value).toBe("Other turn draft");
});

it("keeps an unadmitted answer pending and restores the draft after rejection", () => {
  const props = { conversationId: "question-owner", turnId: "question-original-turn", readOnly: false, message: questionMessage };
  const view = render(<AsyncUserMessage {...props} />);
  fireEvent.click(screen.getByRole("radio", { name: "其他" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Choice" }), { target: { value: "Keep my rejected answer" } });
  act(() => useAppStore.setState(state => ({ messages: [...state.messages, {
    id: "pending-answer", role: "user", asyncRequestId: questionMessage.itemId, content: "Keep my rejected answer",
    artifacts: [], timestamp: 3, deliveryStatus: "sending",
  }] })));
  expect((screen.getByRole("button", { name: "发送中…" }) as HTMLButtonElement).disabled).toBe(true);
  view.unmount();
  render(<AsyncUserMessage {...props} />);
  expect(screen.queryByRole("button", { name: "已回答" })).toBeNull();
  act(() => useAppStore.setState(state => ({ messages: state.messages.map(item => item.id === "pending-answer"
    ? { ...item, deliveryStatus: "failed" as const } : item) })));
  expect((screen.getByRole("button", { name: "发送回答" }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole("textbox", { name: "Choice" }) as HTMLTextAreaElement).value).toBe("Keep my rejected answer");
  act(() => useAppStore.setState(state => ({ messages: state.messages.map(item => item.id === "pending-answer"
    ? { ...item, deliveryStatus: "sent" as const } : item) })));
  expect((screen.getByRole("button", { name: "已回答" }) as HTMLButtonElement).disabled).toBe(true);
});
