import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "../protocol/api";

export const CODE_NAVIGATION_SETTINGS_CHANGED_EVENT = "code-navigation:settings-changed";

export type CodeNavigationLanguageId = "python" | "yaml" | "c" | "cpp";
export type CodeNavigationServerId = "pyright" | "yaml-language-server" | "clangd";

export interface CodeNavigationProject {
  key: string;
  label: string;
  path: string;
  enabled: boolean;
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
  const url = new URL("/api/settings/code-navigation", apiBase());
  url.searchParams.set("host_id", hostId || "local");
  if (workspaceRoot) url.searchParams.set("workspace_root", workspaceRoot);
  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: authHeaders(),
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  }
  return await response.json() as CodeNavigationSnapshot;
}

export async function updateCodeNavigationSettings(
  payload: CodeNavigationUpdatePayload,
): Promise<CodeNavigationSnapshot> {
  const url = new URL("/api/settings/code-navigation", apiBase());
  const response = await fetchWithTimeout(url, {
    method: "PUT",
    headers: authHeaders({ "content-type": "application/json" }),
    cache: "no-store",
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  }
  const snapshot = await response.json() as CodeNavigationSnapshot;
  emitCodeNavigationSettingsChanged(snapshot);
  return snapshot;
}

export async function stopCodeNavigationServer(
  serverId: CodeNavigationServerId,
  hostId: string,
  workspaceRoot: string,
): Promise<CodeNavigationSnapshot> {
  const url = new URL("/api/settings/code-navigation/servers/stop", apiBase());
  const response = await fetchWithTimeout(url, {
    method: "POST",
    headers: authHeaders({ "content-type": "application/json" }),
    cache: "no-store",
    body: JSON.stringify({
      server_id: serverId,
      host_id: hostId || "local",
      workspace_root: workspaceRoot || "",
    }),
  });
  if (!response.ok) {
    throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  }
  const snapshot = await response.json() as CodeNavigationSnapshot;
  emitCodeNavigationSettingsChanged(snapshot);
  return snapshot;
}
