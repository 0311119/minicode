import type { SetStateAction } from "react";
import { create, useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { readLS, writeLS } from "../stores/shared-helpers";
import type { WorkspaceFileOwner } from "../stores/types";

const FILE_TREE_OPEN_KEY = "app-shell-file-tree-open";
const FILE_TREE_WIDTH_KEY = "app-shell-file-tree-width";
const DEFAULT_FILE_TREE_WIDTH = 250;
const MIN_FILE_TREE_WIDTH = 200;

function readTreeWidth() {
  const raw = readLS(FILE_TREE_WIDTH_KEY);
  if (raw == null) return DEFAULT_FILE_TREE_WIDTH;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= MIN_FILE_TREE_WIDTH ? parsed : DEFAULT_FILE_TREE_WIDTH;
}

interface FileBrowserShell {
  treeVisible: boolean;
  treeWidth: number;
  animateTree: boolean;
  setTreeVisible: (visible: boolean, options?: { animate?: boolean; persist?: boolean }) => void;
  setTreeWidth: (width: number) => void;
}

// Native gbrq owns this preference at the shell boundary, across file tabs.
export const useFileBrowserShell = create<FileBrowserShell>((set) => ({
  treeVisible: readLS(FILE_TREE_OPEN_KEY) === "true",
  treeWidth: readTreeWidth(),
  animateTree: false,
  setTreeVisible: (treeVisible, options = {}) => {
    if (options.persist !== false) writeLS(FILE_TREE_OPEN_KEY, String(treeVisible));
    set({ treeVisible, animateTree: options.animate !== false });
  },
  setTreeWidth: (treeWidth) => {
    if (!Number.isFinite(treeWidth)) return;
    writeLS(FILE_TREE_WIDTH_KEY, String(treeWidth));
    set({ treeWidth });
  },
}));

export interface FileBrowserTreeView {
  query: string;
  expanded: Set<string>;
  selected: string | null;
  selectedSection: "changed" | "all";
  changedCollapsed: boolean;
  allCollapsed: boolean;
  collapsedChangedPaths: Set<string>;
  scrollTop: number;
  setQuery: (query: string) => void;
  setExpanded: (next: SetStateAction<Set<string>>) => void;
  setSelected: (next: SetStateAction<string | null>) => void;
  setSelectedSection: (selectedSection: "changed" | "all") => void;
  setChangedCollapsed: (changedCollapsed: boolean) => void;
  setAllCollapsed: (allCollapsed: boolean) => void;
  setCollapsedChangedPaths: (next: SetStateAction<Set<string>>) => void;
  setScrollTop: (scrollTop: number) => void;
}

function createTreeView() {
  return createStore<FileBrowserTreeView>((set) => ({
    query: "", expanded: new Set(), selected: null, selectedSection: "changed",
    changedCollapsed: false, allCollapsed: false, collapsedChangedPaths: new Set(), scrollTop: 0,
    setQuery: query => set({ query }),
    setExpanded: next => set(state => ({ expanded: typeof next === "function" ? next(state.expanded) : next })),
    setSelected: next => set(state => ({ selected: typeof next === "function" ? next(state.selected) : next })),
    setSelectedSection: selectedSection => set({ selectedSection }),
    setChangedCollapsed: changedCollapsed => set({ changedCollapsed }),
    setAllCollapsed: allCollapsed => set({ allCollapsed }),
    setCollapsedChangedPaths: next => set(state => ({ collapsedChangedPaths: typeof next === "function" ? next(state.collapsedChangedPaths) : next })),
    setScrollTop: scrollTop => set({ scrollTop }),
  }));
}

// Native VPAs/yQ1y retain browsing state per real file owner and root, not tab.
const treeViews = new Map<string, ReturnType<typeof createTreeView>>();
export function useFileBrowserTreeView(owner: WorkspaceFileOwner, browserRoot: string) {
  const key = JSON.stringify([owner.scopeId, owner.conversationId, owner.environmentId, owner.executionCwd, owner.browserRoot, browserRoot]);
  let view = treeViews.get(key);
  if (!view) { view = createTreeView(); treeViews.set(key, view); }
  return useStore(view);
}
