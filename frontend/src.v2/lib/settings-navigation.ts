import { useAppStore } from "../stores";
import type { Tab } from "../overlays/settingsShared";
import type { RightStackTab } from "../stores/types";
import { isCompactWorkbenchViewport } from "../stores/shared-helpers";

export interface OpenSettingsOptions {
  integrationSearch?: string;
}

let pendingIntegrationSearch: string | null = null;

export const consumePendingIntegrationSearch = (): string | null => {
  const next = pendingIntegrationSearch;
  pendingIntegrationSearch = null;
  return next;
};

export const openModelsAccounts = (searchTarget?: string) => useAppStore.getState().openModelsAccounts(searchTarget);

export const openSettings = (tab?: Tab, options?: OpenSettingsOptions) => {
  if (tab === "provider") { openModelsAccounts(); return; }
  if (options?.integrationSearch !== undefined) {
    pendingIntegrationSearch = options.integrationSearch;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("settings:set-integration-search", { detail: { search: options.integrationSearch } }));
    }
  }
  const state = useAppStore.getState();
  if (tab) state.setSettingsTab(tab);
  if (!state.settingsOpen) state.toggleSettings();
};


export const openRightPanelFromSettings = (tab: RightStackTab) => {
  const state = useAppStore.getState();
  if (state.modelsOpen) useAppStore.setState({ modelsOpen: false });
  if (isCompactWorkbenchViewport()) {
    if (state.rightPanelOpen) state.toggleRightPanel();
    if (useAppStore.getState().settingsOpen) useAppStore.getState().toggleSettings();
    window.setTimeout(() => useAppStore.getState().setRightStackTab(tab), 0);
    return;
  }
  state.setRightStackTab(tab);
  if (useAppStore.getState().settingsOpen) useAppStore.getState().toggleSettings();
};
