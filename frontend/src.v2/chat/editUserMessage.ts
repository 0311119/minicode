import { useSyncExternalStore } from "react";
import { useAppStore } from "../stores";
import type { ChatMessage } from "../stores/types";
import { getChatSendBlockReason, sendChatMessage } from "./sendChatMessage";
import { replaceAuthoredUserMessage, userMessageAttachmentsForTransport } from "./userMessageInput";
import type { LocalUserMessageFormat } from "./localUserMessageFormats";

const pendingUserMessageEdits = new Map<string, Promise<boolean>>();
const pendingEditListeners = new Set<() => void>();

function editSubmissionKey(conversationId: string, messageId: string): string {
  return `${conversationId}\0${messageId}`;
}

function notifyPendingEdits(): void {
  for (const listener of pendingEditListeners) listener();
}

export function isUserMessageEditPending(conversationId: string, messageId: string): boolean {
  return Boolean(conversationId && messageId) && pendingUserMessageEdits.has(editSubmissionKey(conversationId, messageId));
}

export function subscribePendingUserMessageEdits(listener: () => void): () => void {
  pendingEditListeners.add(listener);
  return () => { pendingEditListeners.delete(listener); };
}

export function useUserMessageEditPending(conversationId: string, messageId: string): boolean {
  return useSyncExternalStore(
    subscribePendingUserMessageEdits,
    () => isUserMessageEditPending(conversationId, messageId),
    () => false,
  );
}

export function resetPendingUserMessageEditsForTests(): void {
  pendingUserMessageEdits.clear();
  notifyPendingEdits();
}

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
  const key = editSubmissionKey(conversationId, messageId);
  if (pendingUserMessageEdits.has(key)) return false;
  const original = editableUserMessage(useAppStore.getState(), conversationId, messageId, turnId);
  if (!original || getChatSendBlockReason(conversationId)) return false;
  let admitted = false;
  let submission!: Promise<boolean>;
  submission = (async () => {
    try {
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
    } finally {
      if (pendingUserMessageEdits.get(key) === submission) {
        pendingUserMessageEdits.delete(key);
        notifyPendingEdits();
      }
    }
  })();
  pendingUserMessageEdits.set(key, submission);
  notifyPendingEdits();
  return submission;
}
