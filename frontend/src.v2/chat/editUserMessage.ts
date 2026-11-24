import { useAppStore } from "../stores";
import type { ChatMessage } from "../stores/types";
import { getChatSendBlockReason, sendChatMessage } from "./sendChatMessage";
import { replaceAuthoredUserMessage, userMessageAttachmentsForTransport } from "./userMessageInput";
import type { LocalUserMessageFormat } from "./localUserMessageFormats";

export function editableUserMessage(
  state: ReturnType<typeof useAppStore.getState>, conversationId: string, messageId: string, turnId?: string,
): ChatMessage | undefined {
  if (!conversationId || !turnId || !state.composerDraftsReady) return;
  const messages = state.getVisibleMessages(conversationId);
  const latest = messages.filter(message => message.role === "user" && !message.queueState && !message.asyncRequestId).at(-1);
  if (!latest || latest.id !== messageId || latest.deliveryStatus === "sending"
    || latest.messageSource?.kind === "codex_delegation" || latest.messageSource?.kind === "scheduled_task"
    || latest.content.startsWith("PLEASE IMPLEMENT THIS PLAN:\n")) return;
  const streaming = conversationId === state.conversationId ? state.isStreaming
    : state.sideChats[conversationId]?.isStreaming ?? state.conversationStreaming[conversationId];
  if (streaming || messages.some(message => message.turnId === turnId && (message.isStreaming || message.isThinkingStreaming))) return;
  return latest;
}

export async function submitEditedUserMessage({ conversationId, messageId, turnId, message, userMessageFormat, onAccepted }: {
  conversationId: string;
  messageId: string;
  turnId: string;
  message: string;
  userMessageFormat: LocalUserMessageFormat;
  onAccepted(): void;
}): Promise<boolean> {
  const original = editableUserMessage(useAppStore.getState(), conversationId, messageId, turnId);
  if (!original || getChatSendBlockReason(conversationId)) return false;
  let admitted = false;
  await sendChatMessage({
    conversationId,
    displayContent: message,
    backendContent: replaceAuthoredUserMessage(original, message),
    quotedMessage: original.quotedMessage,
    contextRefs: original.contextRefs,
    attachmentRefs: original.attachmentRefs,
    attachments: userMessageAttachmentsForTransport(original),
    codeReview: original.codeReview,
    retryFromMessageId: original.id,
    turnTrigger: "edit_user_message",
    userMessageFormat,
    awaitAdmission: true,
    active: () => Boolean(editableUserMessage(useAppStore.getState(), conversationId, messageId, turnId))
      && !getChatSendBlockReason(conversationId),
    onModelAccepted: () => {
      admitted = true;
      onAccepted();
    },
  });
  return admitted;
}
