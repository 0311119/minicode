import { setConversationArchived } from "../chat/archiveConversation";
import { recordQueuedMessageUndo } from "../composer/queued-message-undo";
import { translateApp as tr } from "../i18n";
import type { ConversationPinSetCommand } from "../protocol/conversation-types";
import type { CommandResultEvent } from "../protocol/events";
import { useAppStore } from "../stores";

const THREAD_UNDO_EXPIRES_MS = 60_000;

export function survivingBeforeId(
  previousIds: readonly string[],
  previousIndex: number,
  currentIds: readonly string[],
): string | null {
  if (previousIndex < 0 || previousIndex >= previousIds.length) return null;
  const targetId = previousIds[previousIndex];
  const remaining = currentIds.filter((id) => id !== targetId);
  const remainingSet = new Set(remaining);
  const nextSurviving = previousIds.slice(previousIndex + 1).find((id) => remainingSet.has(id));
  if (nextSurviving !== undefined) return nextSurviving;
  const previousSurviving = [...previousIds.slice(0, previousIndex)]
    .reverse()
    .find((id) => remainingSet.has(id));
  if (previousSurviving === undefined) return null;
  return remaining[remaining.indexOf(previousSurviving) + 1] ?? null;
}

export function currentPinnedIdsFromStore(): string[] {
  const state = useAppStore.getState();
  const pinnedActive = state.conversations.filter(
    (item) => item.pinned && !item.archived && item.conversationType !== "side_chat",
  );
  const pinnedSet = new Set(pinnedActive.map((item) => item.id));
  const ordered: string[] = [];
  for (const id of state.pinnedConversationIds) {
    if (pinnedSet.has(id) && !ordered.includes(id)) ordered.push(id);
  }
  for (const item of pinnedActive) {
    if (!ordered.includes(item.id)) ordered.push(item.id);
  }
  return ordered;
}

export async function executePinWithUndo({
  conversationId,
  pinned,
  sendPinCommand,
  isSucceeded,
  onError,
}: {
  conversationId: string;
  pinned: boolean;
  sendPinCommand: (command: ConversationPinSetCommand) => Promise<CommandResultEvent>;
  isSucceeded: (event: CommandResultEvent) => boolean;
  onError: (message: string) => void;
}): Promise<CommandResultEvent | undefined> {
  const state = useAppStore.getState();
  const target = state.conversations.find((item) => item.id === conversationId);
  const eligible = Boolean(target && !target.archived && target.conversationType !== "side_chat");
  const previousPinnedIds = currentPinnedIdsFromStore();
  const previousIndex = previousPinnedIds.indexOf(conversationId);

  const result = await sendPinCommand({
    type: "conversation.pin.set",
    conversation_id: conversationId,
    pinned,
  });
  if (!isSucceeded(result)) {
    onError(result.message || tr("聊天操作未完成，请重试。"));
    return result;
  }
  if (!eligible) return result;

  const previousSectionId = typeof result.data?.previous_section_id === "string"
    ? result.data.previous_section_id
    : undefined;
  const previousSectionItemKeys = Array.isArray(result.data?.previous_section_item_keys)
    ? result.data.previous_section_item_keys.filter((item): item is string => typeof item === "string")
    : undefined;

  recordQueuedMessageUndo({
    ownerId: conversationId,
    expiresAfterMs: THREAD_UNDO_EXPIRES_MS,
    switchToOwnerOnRestore: false,
    undoToast: tr(pinned ? "已取消固定聊天" : "已固定聊天"),
    undo: async () => {
      const latest = useAppStore.getState().conversations.find((item) => item.id === conversationId);
      if (latest?.archived) {
        throw new Error(tr("无法撤销固定状态，请重试。"));
      }
      let undoCommand: ConversationPinSetCommand;
      if (!pinned && previousIndex >= 0) {
        const beforeId = survivingBeforeId(previousPinnedIds, previousIndex, currentPinnedIdsFromStore());
        undoCommand = {
          type: "conversation.pin.set",
          conversation_id: conversationId,
          pinned: true,
          ...(beforeId ? { before_conversation_id: beforeId } : {}),
        };
      } else {
        undoCommand = {
          type: "conversation.pin.set",
          conversation_id: conversationId,
          pinned: !pinned,
          ...(pinned && previousSectionId
            ? {
                restore_section_id: previousSectionId,
                ...(previousSectionItemKeys ? { previous_section_item_keys: previousSectionItemKeys } : {}),
              }
            : {}),
        };
      }
      const undoResult = await sendPinCommand(undoCommand);
      if (!isSucceeded(undoResult)) {
        throw new Error(undoResult.message || tr("无法撤销固定状态，请重试。"));
      }
    },
    redo: async () => {
      const redoResult = await sendPinCommand({
        type: "conversation.pin.set",
        conversation_id: conversationId,
        pinned,
      });
      if (!isSucceeded(redoResult)) {
        throw new Error(redoResult.message || tr("无法重做固定状态，请重试。"));
      }
    },
  });
  return result;
}

export async function executeArchiveWithUndo({
  conversationId,
  archiveNavigation,
  archiveCommand = setConversationArchived,
  isSucceeded,
  onError,
}: {
  conversationId: string;
  archiveNavigation?: "home";
  archiveCommand?: typeof setConversationArchived;
  isSucceeded: (event: CommandResultEvent) => boolean;
  onError: (message: string) => void;
}): Promise<CommandResultEvent | undefined> {
  const initial = useAppStore.getState();
  const target = initial.conversations.find((item) => item.id === conversationId);
  const wasActive = initial.conversationId === conversationId;
  const wasPinned = Boolean(target?.pinned);
  const previousPinnedIds = currentPinnedIdsFromStore();
  const previousPinnedIndex = previousPinnedIds.indexOf(conversationId);
  const eligible = Boolean(target && !target.archived && target.conversationType !== "side_chat");

  const result = await archiveCommand(conversationId, true, archiveNavigation);
  if (!isSucceeded(result)) {
    onError(result.message || tr("聊天操作未完成，请重试。"));
    return result;
  }
  if (!eligible) return result;

  // Track whether the user actively navigated to a different chat after archiving.
  let landingConversationId: string | null | undefined;
  let userNavigatedElsewhere = false;
  let unsubscribeNavigation: (() => void) | undefined;
  if (wasActive) {
    landingConversationId = useAppStore.getState().conversationId;
    unsubscribeNavigation = useAppStore.subscribe((next, previous) => {
      if (next.conversationId === previous.conversationId) return;
      if (next.conversationId === null) {
        if (landingConversationId === conversationId) landingConversationId = null;
        return;
      }
      if (landingConversationId === conversationId && next.conversationId !== conversationId) {
        landingConversationId = next.conversationId;
        return;
      }
      if (next.conversationId !== landingConversationId && next.conversationId !== conversationId) {
        userNavigatedElsewhere = true;
      }
    });
  }

  recordQueuedMessageUndo({
    ownerId: conversationId,
    expiresAfterMs: THREAD_UNDO_EXPIRES_MS,
    switchToOwnerOnRestore: false,
    undoToast: tr("已恢复聊天"),
    onFinalize: () => {
      unsubscribeNavigation?.();
    },
    undo: async () => {
      const beforeId = wasPinned && previousPinnedIndex >= 0
        ? survivingBeforeId(previousPinnedIds, previousPinnedIndex, currentPinnedIdsFromStore())
        : null;
      const undoResult = await archiveCommand(
        conversationId,
        false,
        undefined,
        wasPinned
          ? {
              restorePin: true,
              ...(beforeId ? { beforeConversationId: beforeId } : {}),
            }
          : undefined,
      );
      if (!isSucceeded(undoResult)) {
        throw new Error(undoResult.message || tr("无法取消归档聊天，请重试。"));
      }
    },
    onUndoSuccess: () => {
      if (wasActive && !userNavigatedElsewhere) {
        const current = useAppStore.getState();
        if (!current.pendingConversationSwitchId && current.conversationId !== conversationId) {
          current.requestConversationSwitch(conversationId);
        }
      }
    },
    redo: async () => {
      const redoResult = await archiveCommand(conversationId, true, archiveNavigation);
      if (!isSucceeded(redoResult)) {
        throw new Error(redoResult.message || tr("无法重新归档聊天，请重试。"));
      }
    },
  });
  return result;
}
