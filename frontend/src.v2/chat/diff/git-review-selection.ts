import { useEffect, useSyncExternalStore } from "react";
import type { GitDiffSource } from "../../stores/types";
import { workspaceRootsEqual } from "../../lib/workspace-path";

export interface ReviewSelection {
  source: GitDiffSource | "last-turn";
  baseBranch?: string;
  commitSha?: string;
}
export type ReviewScope = "review" | "history" | "git";
const key = "last-explicit-review-diff-filter";
const owners = new Map<string, { cwd: string; selection: ReviewSelection; scope?: ReviewScope }>();
const listeners = new Set<() => void>();
let revision = 0;
const notify = () => { revision++; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function save(owner: string, cwd: string, selection: ReviewSelection, scope?: ReviewScope) {
  const previous = owners.get(owner);
  owners.delete(owner);
  owners.set(owner, { cwd, selection, scope: scope ?? (previous && workspaceRootsEqual(previous.cwd, cwd) ? previous.scope : undefined) });
  if (owners.size > 20) owners.delete(owners.keys().next().value!);
  notify();
}

export function clearGitReviewSelection(owner: string) { owners.delete(owner); notify(); }

function readSelection(owner: string, cwd: string): ReviewSelection {
  const stored = owners.get(owner);
  return stored && workspaceRootsEqual(stored.cwd, cwd) ? stored.selection
    : { source: stored?.selection.source ?? JSON.parse(localStorage.getItem(key) ?? '"branch"') };
}

/** Review, history and Git use the same owner scope when opening file search. */
export function useGitReviewScope(owner: string, cwd: string, defaultScope: ReviewScope) {
  useSyncExternalStore(subscribe, () => revision);
  const stored = owners.get(owner);
  const scope = stored && workspaceRootsEqual(stored.cwd, cwd) ? stored.scope ?? defaultScope : defaultScope;
  const update = (next: ReviewScope | ((current: ReviewScope) => ReviewScope)) => {
    const value = typeof next === "function" ? next(scope) : next;
    const current = owners.get(owner);
    if (current?.scope === value && workspaceRootsEqual(current.cwd, cwd)) return;
    save(owner, cwd, readSelection(owner, cwd), value);
  };
  return [scope, update] as const;
}

/** Per-owner selections retain twenty owners; only the explicit source preference is global. */
export function useGitReviewSelection(owner: string, cwd: string) {
  useSyncExternalStore(subscribe, () => revision);
  const stored = owners.get(owner);
  const selection = readSelection(owner, cwd);
  useEffect(() => {
    if (stored && !workspaceRootsEqual(stored.cwd, cwd)) save(owner, cwd, selection);
  }, [owner, cwd]);
  const update = (next: ReviewSelection | ((current: ReviewSelection) => ReviewSelection), explicitSource = false) => {
    const value = typeof next === "function" ? next(selection) : next;
    // A selected commit belongs to its thread scope, never the global preference.
    if (explicitSource && value.source !== "commit") localStorage.setItem(key, JSON.stringify(value.source));
    save(owner, cwd, value);
  };
  return [selection, update] as const;
}
