import { isDesktop } from "../desktop/runtime";
import { sendClientCommandAwaitResult } from "../protocol/ws-outbox";

/** Archive acknowledgement follows the host's scoped resource shutdown. */
export const setConversationArchived = (
  conversationId: string,
  archived: boolean,
  archiveNavigation?: "home",
  options?: { restorePin?: boolean; beforeConversationId?: string | null },
) => {
  const command = archived ? "conversation.archive" : "conversation.unarchive";
  return sendClientCommandAwaitResult({
    type: command,
    conversation_id: conversationId,
    archived,
    ...(archived && archiveNavigation ? { archive_navigation: archiveNavigation } : {}),
    ...(!archived && options?.restorePin ? { restore_pin: true } : {}),
    ...(!archived && options?.beforeConversationId ? { before_conversation_id: options.beforeConversationId } : {}),
    ...(archived && isDesktop() ? { client_resource_cleanup: true } : {}),
  }, command);
};
