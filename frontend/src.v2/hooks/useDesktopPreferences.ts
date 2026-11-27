import { useSyncExternalStore } from "react";
import { desktop, type DesktopPreferences, type DesktopPreferencesPatch, type MiniCodeDesktop } from "../desktop/runtime";
import { pushToast } from "../overlays/ToastContainer";

const EMPTY_PENDING_KEYS: ReadonlySet<keyof DesktopPreferencesPatch> = new Set();

type Snapshot = {
  preferences: DesktopPreferences | null;
  error: string;
  pendingKeys: ReadonlySet<keyof DesktopPreferencesPatch>;
};
export type DesktopPreferenceUpdateOptions = { silent?: boolean; rethrow?: boolean };

function createPreferencesOwner(api: MiniCodeDesktop) {
  let snapshot: Snapshot = { preferences: null, error: "", pendingKeys: EMPTY_PENDING_KEYS };
  let revision = 0;
  let stop: (() => void) | undefined;
  let reading: Promise<DesktopPreferences> | undefined;
  const listeners = new Set<() => void>();
  const pendingCounts = new Map<keyof DesktopPreferencesPatch, number>();
  const pendingKeySet = (): ReadonlySet<keyof DesktopPreferencesPatch> =>
    pendingCounts.size > 0 ? new Set(pendingCounts.keys()) : EMPTY_PENDING_KEYS;
  const publish = (next: Snapshot) => { snapshot = next; for (const listener of listeners) listener(); };
  const receive = (preferences: DesktopPreferences) => {
    revision++;
    publish({ preferences, error: "", pendingKeys: pendingKeySet() });
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        stop = api.preferences.onChanged(receive);
        const requested = revision;
        reading ??= api.preferences.get().finally(() => { reading = undefined; });
        void reading.then(preferences => {
          if (revision === requested) receive(preferences);
        }, reason => {
          if (revision === requested) publish({ ...snapshot, error: String(reason), pendingKeys: pendingKeySet() });
        });
      }
      return () => { listeners.delete(listener); if (!listeners.size) { revision++; stop!(); stop = undefined; } };
    },
    async update(patch: DesktopPreferencesPatch, options?: DesktopPreferenceUpdateOptions) {
      const patchKeys = Object.keys(patch) as Array<keyof DesktopPreferencesPatch>;
      for (const key of patchKeys) {
        pendingCounts.set(key, (pendingCounts.get(key) ?? 0) + 1);
      }
      if (patchKeys.length > 0) {
        publish({ ...snapshot, pendingKeys: pendingKeySet() });
      }
      const requested = revision;
      try {
        const preferences = await api.preferences.set(patch);
        if (revision === requested) receive(preferences);
      } catch (reason) {
        if (!options?.silent) {
          pushToast(reason instanceof Error ? reason.message : String(reason), "error");
        }
        if (options?.rethrow) throw reason;
      } finally {
        for (const key of patchKeys) {
          const nextCount = (pendingCounts.get(key) ?? 1) - 1;
          if (nextCount > 0) pendingCounts.set(key, nextCount);
          else pendingCounts.delete(key);
        }
        if (patchKeys.length > 0) {
          publish({ ...snapshot, pendingKeys: pendingKeySet() });
        }
      }
    },
  };
}

const owners = new WeakMap<MiniCodeDesktop, ReturnType<typeof createPreferencesOwner>>();
const webSnapshot: Snapshot = { preferences: null, error: "", pendingKeys: EMPTY_PENDING_KEYS };
const webOwner = { getSnapshot: () => webSnapshot, subscribe: () => () => {}, update: async (_patch: DesktopPreferencesPatch, _options?: DesktopPreferenceUpdateOptions) => {} };

export function useDesktopPreferences() {
  const api = desktop();
  let owner: ReturnType<typeof createPreferencesOwner> = webOwner;
  if (api) {
    if (!owners.has(api)) owners.set(api, createPreferencesOwner(api));
    owner = owners.get(api)!;
  }
  return { ...useSyncExternalStore(owner.subscribe, owner.getSnapshot), update: owner.update };
}
