import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "./api";

export type AgentConfigFields = {
  approval_policy: string | Record<string, unknown>;
  sandbox_mode: string;
  network_access: boolean;
  web_search: string;
  model_verbosity: string | null;
  model_reasoning_summary: string;
};
export type ConfigSource = { type: string; display: string; file?: string | null; profile?: string | null };
export type ConfigOrigin = { source: ConfigSource; version: string };
export type ConfigScope = { id: string; kind: "project" | "user" | "managed"; path: string | null;
  workspace_root: string | null; disabled_reason: string | null;
  version: string; values: Partial<AgentConfigFields>; readonly: boolean; source: ConfigSource };
export type WriteField = { requested_value: unknown; effective_value: unknown; overriding_source?: ConfigOrigin };
export type AgentConfigSnapshot = AgentConfigFields & {
  path: string;
  default_scope_id: string;
  effective: AgentConfigFields;
  scopes: ConfigScope[];
  origins: Partial<Record<keyof AgentConfigFields, ConfigOrigin>>;
  warnings: string[];
  requirements: { allowed_approval_policies?: Array<string | Record<string, unknown>>;
    allowed_sandbox_modes?: string[]; allowed_web_search_modes?: string[]; allow_appshots?: boolean };
  write?: { status: "applied" | "overridden"; path: string; version: string;
    fields: Partial<Record<keyof AgentConfigFields, WriteField>> };
};

export async function readAgentConfigSettings(workspaceRoot: string, signal?: AbortSignal): Promise<AgentConfigSnapshot> {
  const url = new URL("/api/settings/agent-config", apiBase());
  url.searchParams.set("workspace_root", workspaceRoot);
  const response = await fetchWithTimeout(url, { headers: authHeaders(), signal });
  if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  return response.json() as Promise<AgentConfigSnapshot>;
}
