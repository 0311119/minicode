/* @vitest-environment jsdom */
import { sidebarWidthHost } from "../../test/sidebar-width-host";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppStore } from "../stores";
import { buildTaskPresenceSnapshot, startTaskPresenceMirror } from "./taskPresence";
import type { AppStore } from "../stores/types";

const bridge = vi.hoisted(() => ({ update: vi.fn(), clear: vi.fn(), remote: false }));
vi.mock("./runtime", () => ({
  desktop: () => ({ preferences: sidebarWidthHost, taskPresence: { update: bridge.update, clear: bridge.clear } }),
  runtime: () => bridge.remote ? { remoteHost: { id: "ssh-original" } } : {},
}));

let initial: AppStore;
let stop: (() => void) | undefined;
beforeEach(() => {
  initial = useAppStore.getState();
  bridge.remote = false;
  bridge.update.mockReset().mockResolvedValue(undefined);
  bridge.clear.mockReset().mockResolvedValue(undefined);
  useAppStore.setState({ isConnected: true, runtimeSession: { active_stream_conversation_ids: [], active_subagents: [] },
    conversations: [{ id: "original", title: "Original", updatedAt: "2026-11-14" },
      { id: "hidden", title: "Hidden workspace task", updatedAt: "2026-11-13", workspaceRoot: "/original/project" }],
    pinnedConversationIds: [], pinnedConversationSortMode: "manual", sidebarOrder: null, recentWorkspaces: [],
    conversationId: "original", isStreaming: false, conversationStreaming: {}, backgroundTasks: [], subagents: [],
  });
});
afterEach(() => { stop?.(); stop = undefined; useAppStore.setState(initial, true); });

it("uses confirmed runtime tasks, including hidden owners, and ignores optimistic, queued and cleanup work", () => {
  useAppStore.setState({ isStreaming: true, conversationStreaming: { original: true },
    backgroundTasks: [{ id: "cleanup", command: "Original command", status: "running", timestamp: 1, cleanupPending: true }],
    runtimeSession: { active_stream_conversation_ids: [], queued_user_messages: [{ message_id: "queued", conversation_id: "original" }],
      active_subagents: [{ id: "pending", status: "pending" }, { id: "cleanup", status: "completed", cleanup_pending: true }] },
  } as Partial<AppStore>);
  expect(buildTaskPresenceSnapshot(useAppStore.getState())).toMatchObject({ hasRunningLocalTask: false, runningThreads: [] });
  useAppStore.setState({ runtimeSession: { active_stream_conversation_ids: ["hidden"], active_subagents: [] } });
  expect(buildTaskPresenceSnapshot(useAppStore.getState())).toMatchObject({ hasRunningLocalTask: true,
    runningThreads: [{ conversationId: "hidden", title: "Hidden workspace task" }] });
  useAppStore.setState({ runtimeSession: { active_stream_conversation_ids: [], active_subagents: [{ id: "real-child", status: "running" }] } });
  expect(buildTaskPresenceSnapshot(useAppStore.getState())).toMatchObject({ hasRunningLocalTask: true, runningThreads: [] });
  bridge.remote = true;
  expect(buildTaskPresenceSnapshot(useAppStore.getState()).hasRunningLocalTask).toBe(false);
  bridge.remote = false;
  useAppStore.setState({ isConnected: false });
  expect(buildTaskPresenceSnapshot(useAppStore.getState()).hasRunningLocalTask).toBe(false);
});

it("retains pin order and separates unread chats from recent chats using actual metadata", () => {
  useAppStore.setState({ conversations: [
    { id: "pin-a", title: "First pin", pinned: true, updatedAt: "2026-11-13" },
    { id: "pin-b", title: "Second pin", pinned: true, updatedAt: "2026-11-14" },
    { id: "unread", title: "Unread", hasUnreadTurn: true, updatedAt: "2026-11-14" },
    { id: "recent", title: "Recent", updatedAt: "2026-11-14", workspaceRoot: "/original/project" },
    { id: "archived", title: "Archived", archived: true, updatedAt: "2026-11-14" },
    { id: "child", title: "Child", attachedToThreadId: "recent", updatedAt: "2026-11-14" },
  ], pinnedConversationIds: ["pin-a", "pin-b"],
  recentWorkspaces: [{ path: "/original/project", name: "Original project", projectType: "local", named: true, lastOpened: 1 }] });
  const snapshot = buildTaskPresenceSnapshot(useAppStore.getState());
  expect(snapshot.pinnedThreads.map(thread => thread.conversationId)).toEqual(["pin-a", "pin-b"]);
  expect(snapshot.unreadThreads.map(thread => thread.conversationId)).toEqual(["unread"]);
  expect(snapshot.recentThreads).toEqual([{ conversationId: "recent", title: "Recent", projectLabel: "Original project", isProjectless: false }]);
});

it("publishes native presence changes without retransmitting text-stream updates and clears the owner on teardown", async () => {
  stop = startTaskPresenceMirror();
  expect(bridge.update).toHaveBeenCalledTimes(1);
  useAppStore.setState({ isStreaming: true, draft: "Keep this unsent draft" });
  expect(bridge.update).toHaveBeenCalledTimes(1);
  useAppStore.setState({ runtimeSession: { active_stream_conversation_ids: ["hidden"] } });
  expect(bridge.update).toHaveBeenLastCalledWith(expect.objectContaining({ hasRunningLocalTask: true }));
  useAppStore.setState({ runtimeSession: { active_stream_conversation_ids: ["hidden"] } });
  expect(bridge.update).toHaveBeenCalledTimes(2);
  useAppStore.setState({ runtimeSession: { active_stream_conversation_ids: [] } });
  expect(bridge.update).toHaveBeenLastCalledWith(expect.objectContaining({ hasRunningLocalTask: false }));
  stop(); stop = undefined;
  await Promise.resolve();
  expect(bridge.clear).toHaveBeenCalledOnce();
  expect(useAppStore.getState().draft).toBe("Keep this unsent draft");
});
