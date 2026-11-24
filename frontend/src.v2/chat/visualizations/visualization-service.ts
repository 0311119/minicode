import {
  ApiError,
  apiBase,
  authHeaders,
  errorMessageFromResponseText,
  fetchWithTimeout,
} from "../../protocol/api";
import { isAbsoluteVisualizationPath } from "./visualization-primitives";

export type VisualizationJson = null | boolean | number | string | VisualizationJson[]
  | { [key: string]: VisualizationJson };

export interface VisualizationReadOwner {
  sessionId: string;
  displayThreadId: string;
  displayHostId: string;
  sourceThreadId?: string;
  turnId?: string;
  environmentId?: string;
}

export type VisualizationDisplayOwner = Pick<VisualizationReadOwner,
  "sessionId" | "displayThreadId" | "displayHostId">;

export interface VisualizationReadResult {
  contents: string;
  path: string;
}

export interface VisualizationStateIdentity {
  hostId: string;
  threadId: string;
  path: string;
}

export type VisualizationWidgetState = {
  modelContent: VisualizationJson;
  privateContent: VisualizationJson;
  imageIds?: string[];
  [key: string]: VisualizationJson | undefined;
};

export type VisualizationStateSaveResult = { ok: true } | {
  ok: false;
  reason: "invalid_state" | "state_too_large" | "images_unsupported" | "storage_unavailable";
};

export type VisualizationModelStateRecord = VisualizationStateIdentity & {
  state: { modelContent: VisualizationJson };
};

export interface VisualizationStateRecords {
  state: Record<string, VisualizationModelStateRecord>;
  interaction: Record<string, VisualizationModelStateRecord>;
}

async function requestVisualization<T>(
  endpoint: string,
  body: unknown,
  sessionId: string,
  signal?: AbortSignal,
): Promise<T> {
  const url = new URL(endpoint, apiBase());
  url.searchParams.set("session_id", sessionId);
  const response = await fetchWithTimeout(url, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    throw new ApiError(response.status, errorMessageFromResponseText(
      await response.text(), response.statusText,
    ));
  }
  return response.json() as Promise<T>;
}

/** MBpz: the reader follows the source; state and messages follow the display. */
export function readVisualization(
  owner: VisualizationReadOwner,
  path: string,
  signal?: AbortSignal,
): Promise<VisualizationReadResult | null> {
  return requestVisualization("/api/visualizations/read", {
    thread_id: owner.sourceThreadId ?? owner.displayThreadId,
    path,
    ...(owner.turnId === undefined ? {} : { turn_id: owner.turnId }),
    ...(owner.environmentId === undefined ? {} : { environment_id: owner.environmentId }),
  }, owner.sessionId, signal);
}

/** Absolute authored paths keep their native identity; names use the actual read path. */
export function visualizationStateIdentity(
  owner: Pick<VisualizationReadOwner, "displayHostId" | "displayThreadId">,
  referencePath: string,
  read: VisualizationReadResult,
): VisualizationStateIdentity {
  return {
    hostId: owner.displayHostId,
    threadId: owner.displayThreadId,
    path: isAbsoluteVisualizationPath(referencePath) ? referencePath : read.path,
  };
}

const stateRequestBody = (owner: VisualizationDisplayOwner, path: string) => ({
  thread_id: owner.displayThreadId,
  host_id: owner.displayHostId,
  path,
});

export async function loadVisualizationState(
  owner: VisualizationDisplayOwner,
  path: string,
  signal?: AbortSignal,
): Promise<VisualizationWidgetState | null> {
  const result = await requestVisualization<{ state: VisualizationWidgetState | null }>(
    "/api/visualizations/state/load", stateRequestBody(owner, path), owner.sessionId, signal,
  );
  return result.state;
}

export function saveVisualizationState(
  owner: VisualizationDisplayOwner,
  path: string,
  state: unknown,
  signal?: AbortSignal,
): Promise<VisualizationStateSaveResult> {
  return requestVisualization("/api/visualizations/state/save", {
    ...stateRequestBody(owner, path), state,
  }, owner.sessionId, signal);
}

export function saveVisualizationInteraction(
  owner: VisualizationDisplayOwner,
  path: string,
  modelContent: VisualizationJson,
  signal?: AbortSignal,
): Promise<VisualizationStateSaveResult> {
  return requestVisualization("/api/visualizations/state/interaction", {
    ...stateRequestBody(owner, path), state: modelContent,
  }, owner.sessionId, signal);
}

export function readVisualizationStateRecords(
  owner: VisualizationDisplayOwner,
  signal?: AbortSignal,
): Promise<VisualizationStateRecords> {
  return requestVisualization("/api/visualizations/state/records", {
    thread_id: owner.displayThreadId,
    host_id: owner.displayHostId,
  }, owner.sessionId, signal);
}
