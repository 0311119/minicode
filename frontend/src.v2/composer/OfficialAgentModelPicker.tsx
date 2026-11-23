import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../stores";
import { useI18n } from "../i18n";
import { getWebSocket } from "../hooks/useWebSocket";
import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "../protocol/api";
import { SelectMenu } from "../components/SelectMenu";
import { usePanelVisible } from "../shell/panelVisibility";
import { pushToast } from "../overlays/ToastContainer";

type Binding = { connection_id: string; provider: string; label: string; model: string };
type Selection = { binding: Binding | null; models: { id: string; name: string }[] };
type Snapshot = { owner: string; selection?: Selection; error?: string };

/** Official runtimes own their model selection independently of API providers. */
export function OfficialAgentModelPicker({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const conversationId = useAppStore(state => state.conversationId);
  const isConnected = useAppStore(state => state.isConnected);
  const blocked = useAppStore(state => Boolean(state.pendingConversationSwitchId) || state.isStreaming);
  const workspaceVisible = useAppStore(state => !state.modelsOpen && !state.settingsOpen && !state.skillsMarketplaceOpen && !state.projectsOpen);
  const panelVisible = usePanelVisible();
  const sessionId = getWebSocket()?.sessionId;
  const owner = conversationId && sessionId && isConnected ? JSON.stringify([sessionId, conversationId]) : "";
  const active = Boolean(owner) && workspaceVisible && panelVisible;
  const currentOwner = useRef(""); currentOwner.current = active ? owner : "";
  const request = useRef<AbortController>();
  const epoch = useRef(0);
  const mutation = useRef<symbol>();
  const [snapshot, setSnapshot] = useState<Snapshot>({ owner: "" });
  const [busy, setBusy] = useState(false);
  const current = snapshot.owner === owner ? snapshot : undefined;
  const route = useCallback(() => {
    const url = new URL(`/api/official-agents/conversations/${encodeURIComponent(conversationId!)}`, apiBase());
    url.searchParams.set("session_id", sessionId!); return url;
  }, [conversationId, sessionId]);

  const read = useCallback(() => {
    if (!active || mutation.current) return;
    request.current?.abort(); const controller = request.current = new AbortController(), revision = ++epoch.current;
    void fetchWithTimeout(route(), { headers: authHeaders(), signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
      return await response.json() as Selection;
    }).then(selection => {
      if (!controller.signal.aborted && currentOwner.current === owner && epoch.current === revision) setSnapshot({ owner, selection });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && currentOwner.current === owner && epoch.current === revision) setSnapshot(previous => ({
        ...(previous.owner === owner ? previous : {}), owner, error: error instanceof Error ? error.message : String(error),
      }));
    });
  }, [active, owner, route]);

  useEffect(() => {
    currentOwner.current = active ? owner : "";
    setBusy(false); mutation.current = undefined;
    if (!active) return;
    read();
    return () => { currentOwner.current = ""; epoch.current += 1; request.current?.abort(); mutation.current = undefined; };
  }, [active, owner, read]);

  const select = async (model: string) => {
    if (!active || blocked || mutation.current || !current?.selection?.binding || model === current.selection.binding.model) return;
    const operation = mutation.current = Symbol(); setBusy(true);
    epoch.current += 1; request.current?.abort();
    const controller = request.current = new AbortController();
    const owned = () => currentOwner.current === owner && mutation.current === operation;
    try {
      const response = await fetchWithTimeout(route(), { method: "PATCH", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ model }), signal: controller.signal });
      if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
      const selection = await response.json() as Selection;
      if (owned()) setSnapshot({ owner, selection });
    } catch (error) {
      if (owned()) pushToast(error instanceof Error ? error.message : String(error), "error");
    } finally { if (owned()) { mutation.current = undefined; setBusy(false); } }
  };

  if (!owner || !active) return <>{children}</>;
  if (!current?.selection) return <button type="button" className="composer-model-select" disabled={!current?.error} title={current?.error}
    onClick={read}>{t(current?.error ? "重试读取智能体模型" : "正在读取智能体模型")}</button>;
  if (!current.selection.binding) return <>{children}</>;
  const { binding, models } = current.selection;
  const selected = models.find(model => model.id === binding.model);
  return <SelectMenu ariaLabel={t("官方智能体模型")} title={binding.label} className="composer-model-select" align="end"
    value={binding.model} selectedLabel={`${binding.label} · ${selected?.name || binding.model || t("默认模型")}`} disabled={blocked || busy || models.length === 0}
    onValueChange={model => { void select(model); }}>
    {!selected && <option value={binding.model}>{binding.model || t("默认模型")}</option>}
    {models.map(model => <option key={model.id} value={model.id}>{model.name || model.id}</option>)}
  </SelectMenu>;
}
