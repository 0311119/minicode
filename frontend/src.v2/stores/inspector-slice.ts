import type { StateCreator } from "zustand";
import { getToolCallsFromMessage } from "../lib/content-blocks";
import type { AppStore, ChatMessage, InspectorEntry, InspectorSlice } from "./types";

export function entryMatchesInspectorFocus(
  entry: InspectorEntry,
  focus: InspectorSlice["inspectorFocus"],
  activeConversationId?: string | null,
): boolean {
  if (!focus) return false;
  const activeOwner = (activeConversationId ?? "").trim();
  const focusOwner = (focus.conversationId ?? activeOwner).trim();
  if (focusOwner !== activeOwner) return false;
  const entryOwner = (entry.conversationId ?? "").trim();
  return (
    entry.targetKind === focus.kind
    && entry.targetId === focus.id
    && (!entryOwner || entryOwner === focusOwner)
  );
}

export function hasFocusedInspectorRecord(
  focus: InspectorSlice["inspectorFocus"],
  entries: InspectorEntry[],
  messages: ChatMessage[],
  activeConversationId?: string | null,
): boolean {
  if (!focus) return false;
  const activeOwner = (activeConversationId ?? "").trim();
  const focusOwner = (focus.conversationId ?? activeOwner).trim();
  if (focusOwner !== activeOwner) return false;
  if (entries.some((entry) => entryMatchesInspectorFocus(entry, focus, activeConversationId))) {
    return true;
  }
  if (focus.kind === "tool_call") {
    return messages.some((message) =>
      getToolCallsFromMessage(message).some((record) => record.id === focus.id),
    );
  }
  return false;
}

export const createInspectorSlice: StateCreator<AppStore, [], [], InspectorSlice> = (set, get) => ({
  inspectorEntries: [],
  inspectorFocus: null,
  addInspectorEntry: (entry) => get().addInspectorEntries([entry]),
  addInspectorEntries: (entries) => {
    if (!entries.length) return;
    set((s) => ({
      inspectorEntries: entries.reduce((current, entry) => {
        const rawOwner = entry.conversationId ?? entry.payload.conversation_id ?? entry.payload.conversationId;
        const conversationId = typeof rawOwner === "string" ? rawOwner.trim() || undefined : undefined;
        const ownedEntry = conversationId ? { ...entry, conversationId } : entry;
        const deduped = current.filter((candidate) => !(
          candidate.conversationId === conversationId
          && candidate.targetKind === entry.targetKind && candidate.targetId === entry.targetId
        ));
        if (deduped.length <= 49) {
          return [...deduped, ownedEntry];
        }
        const retained = deduped.slice(-49);
        const pinned = deduped.find((candidate) =>
          entryMatchesInspectorFocus(candidate, s.inspectorFocus, s.conversationId),
        );
        if (!pinned || retained.includes(pinned)) {
          return [...retained, ownedEntry];
        }
        const unpinned = deduped.filter((candidate) => candidate !== pinned).slice(-48);
        return [pinned, ...unpinned, ownedEntry];
      }, s.inspectorEntries),
    }));
  },
  setInspectorFocus: (focus) => set({ inspectorFocus: focus
    ? { ...focus, conversationId: focus.conversationId ?? get().conversationId ?? undefined }
    : null }),
  clearInspector: () => set({ inspectorEntries: [], inspectorFocus: null }),
});
