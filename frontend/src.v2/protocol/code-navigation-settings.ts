import { currentSettingsHost, settingsRequest } from "./settings-host";

export const CODE_NAVIGATION_SETTINGS_CHANGED_EVENT = "code-navigation:settings-changed";

export type CodeNavigationLanguageId = "python" | "yaml" | "c" | "cpp";
export type CodeNavigationServerId = "pyright" | "yaml-language-server" | "clangd";

export interface CodeNavigationProject {
  key: string;
  label: string;
  path: string;
  enabled: boolean;
  disabled_by?: string | null;
  disabled_by_label?: string | null;
  is_current?: boolean;
  saved?: boolean;
}

export interface CodeNavigationLanguage {
  id: CodeNavigationLanguageId;
  label: string;
  server_id: CodeNavigationServerId;
  server_name: string;
  enabled: boolean;
}

export interface CodeNavigationServer {
  id: CodeNavigationServerId;
  name: string;
  languages: string[];
  version: string;
  installed: boolean;
  status: "running" | "installed" | "not_installed";
  running_count: number;
  path: string | null;
  can_remove: boolean;
}

export interface CodeNavigationSnapshot {
  host_id: string;
  enabled: boolean;
  projects: CodeNavigationProject[];
  languages: CodeNavigationLanguage[];
  servers: CodeNavigationServer[];
}

export interface CodeNavigationUpdatePayload {
  host_id: string;
  workspace_root: string;
  enabled?: boolean;
  project?: { key: string; enabled: boolean };
  language?: { id: CodeNavigationLanguageId; enabled: boolean };
}

export function emitCodeNavigationSettingsChanged(snapshot?: CodeNavigationSnapshot): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(CODE_NAVIGATION_SETTINGS_CHANGED_EVENT, { detail: snapshot ?? null }));
}

export async function fetchCodeNavigationSettings(
  hostId: string,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<CodeNavigationSnapshot> {
  const targetHost = hostId || currentSettingsHost().id;
  const snapshot = await settingsRequest<CodeNavigationSnapshot>(
    targetHost,
    "read-code-navigation",
    { workspace_root: workspaceRoot || "" },
    signal,
  );
  return { ...snapshot, host_id: targetHost };
}

export async function updateCodeNavigationSettings(
  payload: CodeNavigationUpdatePayload,
): Promise<CodeNavigationSnapshot> {
  const targetHost = payload.host_id || currentSettingsHost().id;
  const snapshot = await settingsRequest<CodeNavigationSnapshot>(
    targetHost,
    "update-code-navigation",
    { ...payload, host_id: targetHost },
  );
  const normalized: CodeNavigationSnapshot = { ...snapshot, host_id: targetHost };
  if (targetHost === currentSettingsHost().id) {
    emitCodeNavigationSettingsChanged(normalized);
  }
  return normalized;
}

export async function stopCodeNavigationServer(
  serverId: CodeNavigationServerId,
  hostId: string,
  workspaceRoot: string,
): Promise<CodeNavigationSnapshot> {
  const targetHost = hostId || currentSettingsHost().id;
  const snapshot = await settingsRequest<CodeNavigationSnapshot>(
    targetHost,
    "stop-code-navigation-server",
    {
      server_id: serverId,
      host_id: targetHost,
      workspace_root: workspaceRoot || "",
    },
  );
  const normalized: CodeNavigationSnapshot = { ...snapshot, host_id: targetHost };
  if (targetHost === currentSettingsHost().id) {
    emitCodeNavigationSettingsChanged(normalized);
  }
  return normalized;
}
