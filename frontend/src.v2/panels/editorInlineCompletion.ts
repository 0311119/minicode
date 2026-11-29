import { appendWorkspaceOwner, workspaceRequestPath } from "../protocol/workspace-owner";
import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { useAppStore } from "../stores";
import { apiBase, authHeaders, errorMessageFromResponseText } from "../protocol/api";
import { workspacePathWithin } from "../lib/workspace-path";

export async function generateEditorCode(workspaceRoot: string, data: { path: string; prefix: string; suffix: string; selected?: string; instruction?: string; mode?: "complete" | "edit" }, signal: AbortSignal) {
  const state = useAppStore.getState();
  const preferences = state.workbenchPreferences;
  const url = new URL("/api/workspace/inline-completion", apiBase());
  url.searchParams.set("workspace_root", workspaceRoot);
  appendWorkspaceOwner(url);
  useAppStore.setState((current) => ({ inlineCompletionUsage: { ...current.inlineCompletionUsage,
    requests: current.inlineCompletionUsage.requests + 1, pending: true, lastError: "" } }));
  try {
    const response = await fetch(url, { method: "POST", signal, headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ ...data, path: workspaceRequestPath(data.path, workspaceRoot), prefix: data.prefix.slice(-16000), suffix: data.suffix.slice(0, 8000), max_tokens: data.mode === "edit" ? 4096 : preferences.aiMaxTokens,
        model: preferences.aiModel || state.currentModel, provider: preferences.aiProvider || state.currentProviderId || state.currentProvider }) });
    if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
    const result = await response.json() as { text?: unknown; error?: unknown; usage?: { input_tokens?: unknown; output_tokens?: unknown } | null; model?: unknown } | null;
    if (result && typeof result === "object" && "error" in result && result.error !== undefined && result.error !== null) {
      const message = typeof result.error === "string" && result.error.trim() ? result.error.trim() : "代码预测请求失败，请重试。";
      throw new Error(message);
    }
    if (!result || typeof result !== "object" || typeof result.text !== "string") {
      throw new Error("代码预测返回了无效响应，请重试。");
    }
    const rawUsage = result.usage && typeof result.usage === "object" ? result.usage : null;
    const inputTokens = typeof rawUsage?.input_tokens === "number" && Number.isFinite(rawUsage.input_tokens) ? rawUsage.input_tokens : 0;
    const outputTokens = typeof rawUsage?.output_tokens === "number" && Number.isFinite(rawUsage.output_tokens) ? rawUsage.output_tokens : 0;
    useAppStore.setState((current) => ({ inlineCompletionUsage: { ...current.inlineCompletionUsage,
      inputTokens: current.inlineCompletionUsage.inputTokens + inputTokens,
      outputTokens: current.inlineCompletionUsage.outputTokens + outputTokens, lastError: "" } }));
    return { text: result.text, usage: { input_tokens: inputTokens, output_tokens: outputTokens }, model: typeof result.model === "string" ? result.model : "" };
  } finally {
    useAppStore.setState((current) => ({ inlineCompletionUsage: { ...current.inlineCompletionUsage, pending: false } }));
  }
}

export function triggerInlinePrediction(target: {
  getModel?: () => { isDisposed?: () => boolean } | null;
  getContribution?: (id: string) => unknown;
  trigger: (source: string | null, handlerId: string, payload: unknown) => void;
}) {
  const store = useAppStore.getState();
  if (store.inlineCompletionUsage.pending) return;
  if (!store.workbenchPreferences.aiEnabled) store.setWorkbenchPreferences({ aiEnabled: true });
  requestAnimationFrame(() => {
    if (useAppStore.getState().inlineCompletionUsage.pending) return;
    if (target.getModel?.()?.isDisposed?.()) return;
    target.trigger("minicode", "hideSuggestWidget", null);
    const controller = target.getContribution?.("editor.contrib.inlineCompletionsController") as
      | { model?: { get?: () => { stop?: (reason?: string) => void } | undefined } }
      | null
      | undefined;
    const inlineModel = controller?.model?.get?.();
    if (typeof inlineModel?.stop === "function") inlineModel.stop("automatic");
    else target.trigger("minicode", "editor.action.inlineSuggest.hide", null);
    target.trigger("minicode", "editor.action.inlineSuggest.trigger", null);
  });
}

export function registerInlinePrediction(monaco: typeof Monaco) {
  return monaco.languages.registerInlineCompletionsProvider({ pattern: "**" }, {
    displayName: "MiniCode", debounceDelayMs: 650,
    async provideInlineCompletions(model, position, context, token) {
      const state = useAppStore.getState();
      if (!state.workbenchPreferences.aiEnabled || model.uri.scheme !== "file" || !workspacePathWithin(model.uri.fsPath, state.workingDirectory)) return { items: [] };
      const version = model.getVersionId();
      const controller = new AbortController();
      const cancellation = token.onCancellationRequested(() => controller.abort());
      const unsubscribe = useAppStore.subscribe((next) => {
        if (next.workingDirectory !== state.workingDirectory || !next.workbenchPreferences.aiEnabled) controller.abort();
      });
      try {
        const content = model.getValue();
        const offset = model.getOffsetAt(position);
        const suggestion = context.selectedSuggestionInfo;
        const start = suggestion ? model.getOffsetAt({ lineNumber: suggestion.range.startLineNumber, column: suggestion.range.startColumn }) : offset;
        const end = suggestion ? model.getOffsetAt({ lineNumber: suggestion.range.endLineNumber, column: suggestion.range.endColumn }) : offset;
        const result = await generateEditorCode(state.workingDirectory, { path: model.uri.fsPath,
          prefix: content.slice(0, start) + (suggestion?.text ?? ""), suffix: content.slice(end) }, controller.signal);
        if (token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version) return { items: [] };
        const text = (suggestion?.text ?? "") + result.text;
        return { items: result.text ? [{ insertText: suggestion?.isSnippetText ? { snippet: text } : text,
          range: suggestion?.range ?? new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] : [] };
      } catch (error) {
        if (!controller.signal.aborted) useAppStore.setState((current) => ({ inlineCompletionUsage: { ...current.inlineCompletionUsage, lastError: error instanceof Error ? error.message : String(error) } }));
        return { items: [] };
      } finally { cancellation.dispose(); unsubscribe(); }
    },
    disposeInlineCompletions() {},
  });
}
