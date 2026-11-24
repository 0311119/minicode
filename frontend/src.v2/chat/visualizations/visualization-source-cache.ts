import { readVisualization, type VisualizationReadOwner, type VisualizationReadResult } from "./visualization-service";

export interface VisualizationReadSnapshot {
  data: VisualizationReadResult | null | undefined;
  error: unknown;
  loading: boolean;
}

interface VisualizationSourceQuery {
  key: string;
  owner: VisualizationReadOwner;
  path: string;
  snapshot: VisualizationReadSnapshot;
  listeners: Set<() => void>;
  run: AbortController | null;
  gc: ReturnType<typeof setTimeout> | null;
}

export function visualizationSourceKey(owner: VisualizationReadOwner, path: string, instanceKey: string): string {
  // MiniCode's session selects the actual executor; it is part of the read
  // identity in addition to MBpz's source host/thread/path/turn query identity.
  return JSON.stringify(["visualization-file", owner.sessionId, owner.environmentId ?? owner.displayHostId,
    owner.sourceThreadId ?? owner.displayThreadId, path, owner.turnId ?? instanceKey]);
}

export function visualizationRetentionKey(owner: VisualizationReadOwner, path: string,
  surfaceId: string, instanceKey: string): string {
  return JSON.stringify([surfaceId, owner.displayHostId, owner.environmentId ?? owner.displayHostId,
    owner.displayThreadId, owner.sourceThreadId ?? owner.displayThreadId, path, owner.turnId ?? instanceKey]);
}

/**
 * The ordinary reader keeps real results indefinitely stale-free while it has
 * consumers, cancels reads with no observers and collects unused query entries
 * after native MBpz's fifteen seconds. Frame retention has no such timeout.
 * This is an owned read cache, not an asserted React Query implementation.
 */
export class VisualizationSourceCache {
  private queries = new Map<string, VisualizationSourceQuery>();
  constructor(private read = readVisualization) {}

  acquire(owner: VisualizationReadOwner, path: string, instanceKey: string, onReadStarted?: () => void) {
    const key = visualizationSourceKey(owner, path, instanceKey);
    let query = this.queries.get(key);
    if (query === undefined) {
      query = { key, owner: { ...owner }, path, snapshot: { data: undefined, error: null, loading: true },
        listeners: new Set(), run: null, gc: null };
      this.queries.set(key, query);
      const unobserved = query;
      unobserved.gc = setTimeout(() => {
        this.queries.delete(key);
        unobserved.gc = null;
      }, 15_000);
    }
    const entry = query;
    return {
      key,
      getSnapshot: () => entry.snapshot,
      subscribe: (listener: () => void) => {
        if (entry.gc !== null) clearTimeout(entry.gc);
        entry.gc = null;
        const firstObserver = entry.listeners.size === 0;
        entry.listeners.add(listener);
        if (entry.run === null && (entry.snapshot.loading || firstObserver && entry.snapshot.error !== null)) {
          this.start(entry, onReadStarted);
        }
        return () => {
          entry.listeners.delete(listener);
          if (entry.listeners.size !== 0) return;
          entry.run?.abort();
          entry.run = null;
          entry.gc = setTimeout(() => {
            this.queries.delete(entry.key);
            entry.gc = null;
          }, 15_000);
        };
      },
    };
  }

  private start(entry: VisualizationSourceQuery, onReadStarted?: () => void) {
    const run = new AbortController();
    entry.run = run;
    entry.snapshot = { data: entry.snapshot.data, error: null, loading: true };
    for (const listener of entry.listeners) listener();
    const reading = this.read(entry.owner, entry.path, run.signal);
    onReadStarted?.();
    void reading.then(data => {
      if (run.signal.aborted || entry.run !== run) return;
      entry.run = null;
      entry.snapshot = { data, error: null, loading: false };
      for (const listener of entry.listeners) listener();
    }, error => {
      if (run.signal.aborted || entry.run !== run) return;
      entry.run = null;
      entry.snapshot = { data: undefined, error, loading: false };
      for (const listener of entry.listeners) listener();
    });
  }
}
