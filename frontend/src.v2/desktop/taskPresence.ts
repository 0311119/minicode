import { useAppStore } from "../stores";
import type { AppStore } from "../stores/types";
import { projectOwnsWorkspace } from "../lib/project-registry";
import { workspaceDisplayName } from "../lib/workspace-display";
import { orderSidebarItems } from "../shell/sidebarOrder";
import { desktop, runtime, type DesktopTaskPresence } from "./runtime";
import { pushToast } from "../overlays/ToastContainer";
import { translateApp } from "../i18n";

export function buildTaskPresenceSnapshot(state: AppStore): DesktopTaskPresence {
  const activeIds = new Set(state.isConnected ? state.runtimeSession?.active_stream_conversation_ids ?? [] : []);
  const runningChild = state.isConnected && state.runtimeSession?.active_subagents?.some(agent => agent.status === "running");
  const conversations = state.conversations.filter(conversation => !conversation.archived
    && !conversation.attachedToThreadId && conversation.conversationType !== "side_chat");
  const pins = new Map(state.pinnedConversationIds.map((id, index) => [id, index]));
  const pinned = conversations.filter(conversation => conversation.pinned).sort((left, right) =>
    state.pinnedConversationSortMode === "updated_at" ? right.updatedAt.localeCompare(left.updatedAt)
      : (pins.get(left.id) ?? pins.size) - (pins.get(right.id) ?? pins.size)
        || (left.pinnedAt ?? "").localeCompare(right.pinnedAt ?? ""));
  const unpinned = conversations.filter(conversation => !conversation.pinned).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const recent = state.sidebarOrder?.sort_mode === "manual"
    ? orderSidebarItems(unpinned, state.sidebarOrder.recent_thread_ids, conversation => conversation.id) : unpinned;
  const ordered = [...pinned, ...recent];
  const thread = (conversation: AppStore["conversations"][number]) => {
    const root = conversation.workspaceRoot || conversation.worktreePath || "";
    const project = state.recentWorkspaces.find(project => projectOwnsWorkspace(project, root));
    return {
      conversationId: conversation.id,
      title: conversation.title.trim() || translateApp("新聊天"),
      projectLabel: project?.name || workspaceDisplayName(root),
      isProjectless: Boolean(conversation.projectlessOutputDir) || !root,
    };
  };
  return {
    hasRunningLocalTask: !runtime()?.remoteHost && (activeIds.size > 0 || Boolean(runningChild)),
    runningThreads: ordered.filter(conversation => activeIds.has(conversation.id)).map(thread),
    unreadThreads: ordered.filter(conversation => conversation.hasUnreadTurn).map(thread),
    pinnedThreads: pinned.map(thread),
    recentThreads: recent.filter(conversation => !conversation.hasUnreadTurn).map(thread),
  };
}

export function startTaskPresenceMirror(): () => void {
  const native = desktop();
  if (!native) return () => {};
  let published = "";
  const publish = () => {
    const snapshot = buildTaskPresenceSnapshot(useAppStore.getState());
    const serialized = JSON.stringify(snapshot);
    if (serialized === published) return;
    published = serialized;
    void native.taskPresence.update(snapshot).catch(error => pushToast(String(error), "error"));
  };
  publish();
  const unsubscribe = useAppStore.subscribe(state => [state.isConnected, state.runtimeSession, state.conversations,
    state.pinnedConversationIds, state.pinnedConversationSortMode, state.sidebarOrder, state.recentWorkspaces], publish,
  { equalityFn: (left, right) => left.every((value, index) => value === right[index]) });
  return () => {
    unsubscribe();
    void native.taskPresence.clear().catch(error => pushToast(String(error), "error"));
  };
}
