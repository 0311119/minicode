import { useSyncExternalStore } from "react";
import { useAppStore } from "../stores";

export interface PlanSidePanelEntry {
  key: string;
  tabId: `plan:${string}`;
  conversationId: string;
  planKey: string;
  title: string;
  content: string;
  cwd?: string;
  open: boolean;
}

export interface OpenPlanSidePanelInput {
  key: string;
  conversationId?: string;
  planKey?: string;
  title: string;
  content: string;
  cwd?: string;
}

let entries: PlanSidePanelEntry[] = [];
const listeners = new Set<() => void>();
const closeHandlers = new Set<(tabId: `plan:${string}`) => void>();

const publish = (next: PlanSidePanelEntry[]) => {
  entries = next;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const snapshot = () => entries;

export const usePlanSidePanels = () => useSyncExternalStore(subscribe, snapshot);

export function getPlanSidePanelEntry(key: string): PlanSidePanelEntry | undefined {
  return entries.find((entry) => entry.key === key);
}

export function planSidePanelTabId(key: string): `plan:${string}` {
  return `plan:${key}`;
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function resolvePlanSidePanelKey({
  conversationId,
  turnId,
  content,
}: {
  conversationId?: string;
  turnId?: string;
  content: string;
}): string {
  const normalizedTurn = (turnId || "").trim();
  if (normalizedTurn) return normalizedTurn;
  const owner = (conversationId || "thread").trim();
  return `${owner}:${stableHash(content)}`;
}

export function registerPlanSidePanelCloseHandler(
  handler: (tabId: `plan:${string}`) => void,
): () => void {
  closeHandlers.add(handler);
  return () => {
    closeHandlers.delete(handler);
  };
}

export function openPlanSidePanel(input: OpenPlanSidePanelInput): PlanSidePanelEntry {
  const key = input.key;
  const tabId = planSidePanelTabId(key);
  const nextEntry: PlanSidePanelEntry = {
    key,
    tabId,
    conversationId: input.conversationId ?? "",
    planKey: input.planKey ?? key,
    title: input.title,
    content: input.content,
    cwd: input.cwd,
    open: true,
  };
  const existing = entries.some((entry) => entry.key === key);
  publish(
    existing
      ? entries.map((entry) => (entry.key === key ? nextEntry : entry))
      : [...entries, nextEntry],
  );
  useAppStore.getState().setRightStackTab(tabId);
  return nextEntry;
}

export function markPlanSidePanelClosed(key: string): void {
  if (!entries.some((entry) => entry.key === key && entry.open)) return;
  publish(entries.map((entry) => (entry.key === key ? { ...entry, open: false } : entry)));
}

export function closePlanSidePanel(key: string): void {
  const tabId = planSidePanelTabId(key);
  markPlanSidePanelClosed(key);
  if (closeHandlers.size > 0) {
    closeHandlers.forEach((handler) => handler(tabId));
    return;
  }
  const state = useAppStore.getState();
  if (state.rightStackTab === tabId) {
    useAppStore.setState({
      rightStackTab: "tasks",
      rightPanelOpen: false,
    });
  }
}

export function downloadPlanMarkdown(content: string, filename = "PLAN.md"): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function resetPlanSidePanels(): void {
  if (entries.length > 0) {
    publish([]);
  }
}
