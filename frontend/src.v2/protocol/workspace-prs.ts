import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "./api";
import { appendWorkspaceOwner, workspaceRequestOwner } from "./workspace-owner";

export type PullRequestFilterState = "open" | "closed" | "merged" | "all";

export interface WorkspacePullRequestItem {
  number: number;
  title: string;
  state: string;
  isDraft?: boolean;
  url: string;
  headRefName: string;
  baseRefName: string;
  author?: { login?: string; name?: string } | null;
  updatedAt?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  reviewDecision?: string;
  mergeable?: string;
}

export interface WorkspacePullRequestListResponse {
  available: boolean;
  eligible: boolean;
  authenticated: boolean;
  items: WorkspacePullRequestItem[];
  message: string;
}

export interface WorkspacePullRequestFile {
  path: string;
  additions?: number;
  deletions?: number;
}

export interface WorkspacePullRequestCheck {
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
}

export interface WorkspacePullRequestDetail extends WorkspacePullRequestItem {
  body?: string;
  createdAt?: string;
  files?: WorkspacePullRequestFile[];
  statusCheckRollup?: WorkspacePullRequestCheck[];
}

export async function fetchWorkspacePullRequests(
  workingDirectory: string,
  state: PullRequestFilterState = "open",
  limit = 30,
): Promise<WorkspacePullRequestListResponse> {
  const url = new URL("/api/workspace/github/prs", apiBase());
  url.searchParams.set("workspace_root", workingDirectory);
  url.searchParams.set("state", state);
  url.searchParams.set("limit", String(limit));
  appendWorkspaceOwner(url, workspaceRequestOwner());
  const response = await fetchWithTimeout(url, { headers: authHeaders() });
  if (!response.ok) {
    throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  }
  const data = (await response.json()) as Partial<WorkspacePullRequestListResponse>;
  return {
    available: Boolean(data?.available),
    eligible: Boolean(data?.eligible),
    authenticated: Boolean(data?.authenticated),
    items: Array.isArray(data?.items) ? data.items : [],
    message: typeof data?.message === "string" ? data.message : "",
  };
}

export async function fetchWorkspacePullRequestDetail(
  workingDirectory: string,
  prNumber: number,
): Promise<WorkspacePullRequestDetail> {
  const url = new URL(`/api/workspace/github/prs/${prNumber}`, apiBase());
  url.searchParams.set("workspace_root", workingDirectory);
  appendWorkspaceOwner(url, workspaceRequestOwner());
  const response = await fetchWithTimeout(url, { headers: authHeaders() });
  if (!response.ok) {
    throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  }
  return (await response.json()) as WorkspacePullRequestDetail;
}

export async function checkoutWorkspacePullRequest(
  workingDirectory: string,
  prNumber: number,
): Promise<{ ok: boolean; number: number; output: string }> {
  const url = new URL(`/api/workspace/github/prs/${prNumber}/checkout`, apiBase());
  url.searchParams.set("workspace_root", workingDirectory);
  appendWorkspaceOwner(url, workspaceRequestOwner());
  const response = await fetchWithTimeout(url, { method: "POST", headers: authHeaders() });
  if (!response.ok) {
    throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
  }
  return (await response.json()) as { ok: boolean; number: number; output: string };
}
