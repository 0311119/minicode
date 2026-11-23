import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "../protocol/api";
import { openPreferredWebLink } from "../lib/open-preferred-target";
import type { OfficialAgentConnection } from "./OfficialAgentsSettings";
import "./OfficialAgentRegistry.css";

type Agent = { id: string; name: string; description: string; version: string; installation_url: string;
  available: boolean; unavailable_reason?: string; distribution?: string };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function OfficialAgentRegistry({ active, onInstalled }: {
  active: boolean; onInstalled: (connection: OfficialAgentConnection) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState<string>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const owner = useRef(0), activeRef = useRef(active), installation = useRef<AbortController>();
  activeRef.current = active;
  useEffect(() => {
    ++owner.current;
    if (!active) { installation.current?.abort(); installation.current = undefined; setInstalling(undefined); }
    return () => { ++owner.current; installation.current?.abort(); installation.current = undefined; };
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController(), requestOwner = owner.current;
    setLoading(true); setError("");
    const timer = setTimeout(() => {
      const url = new URL("/api/official-agents/registry", apiBase()); url.searchParams.set("query", query);
      void fetchWithTimeout(url, { headers: authHeaders(), signal: controller.signal, cache: "no-store" }).then(async response => {
        if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
        return await response.json() as { agents: Agent[] };
      }).then(result => { if (!controller.signal.aborted && owner.current === requestOwner) setAgents(result.agents); })
        .catch(reason => { if (!controller.signal.aborted && owner.current === requestOwner) setError(errorText(reason)); })
        .finally(() => { if (!controller.signal.aborted && owner.current === requestOwner) setLoading(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, query, revision]);
  const install = async (agent: Agent) => {
    if (!activeRef.current || installation.current || !agent.available) return;
    const controller = installation.current = new AbortController(), requestOwner = owner.current;
    setInstalling(agent.id); setError(""); setNotice("");
    const current = () => activeRef.current && owner.current === requestOwner && installation.current === controller && !controller.signal.aborted;
    try {
      const response = await fetchWithTimeout(new URL(`/api/official-agents/registry/${encodeURIComponent(agent.id)}/install`, apiBase()),
        { method: "POST", headers: authHeaders(), signal: controller.signal }, { timeoutMs: 20 * 60 * 1000 });
      if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
      const result = await response.json() as { connection: OfficialAgentConnection };
      if (current()) { onInstalled(result.connection); setNotice(t("已安装。请验证连接并按智能体要求登录。")); }
    } catch (reason) { if (current()) setError(errorText(reason)); }
    finally { if (current()) { installation.current = undefined; setInstalling(undefined); } }
  };
  if (!active) return null;
  return <section className="settings-group official-agent-registry" aria-label={t("智能体目录")}>
    <div className="settings-card">
      <div className="settings-row"><label className="official-agent-registry-search"><span className="settings-row-title">{t("智能体目录")}</span>
        <input className="settings-input" type="search" aria-label={t("搜索智能体目录")} placeholder={t("搜索智能体目录")} value={query} onChange={event => setQuery(event.target.value)} /></label></div>
      {error && <div className="official-agent-registry-message"><p className="official-agents-error" role="alert">{error}</p><button type="button" className="settings-action-button" onClick={() => setRevision(value => value + 1)}>{t("重试")}</button></div>}
      {notice && <p className="official-agent-registry-message settings-row-description" role="status">{notice}</p>}
      {loading && <p className="official-agent-registry-message settings-row-description" role="status">{t("正在读取智能体目录…")}</p>}
      {!loading && !error && agents.length === 0 && <p className="official-agent-registry-message settings-row-description">{t("没有找到匹配的智能体。")}</p>}
      {agents.map(agent => <div key={agent.id} className="settings-row official-agent-registry-entry"><div className="settings-row-copy">
        <div className="settings-row-title">{agent.name}{agent.version && <span className="settings-row-description"> · {agent.version}</span>}</div>
        <div className="settings-row-description">{agent.description}</div>
        {!agent.available && <div className="settings-row-description">{agent.unavailable_reason || t("当前设备不支持此智能体。")}</div>}
      </div><div className="official-agent-actions">
        {agent.installation_url && <button type="button" className="settings-action-button" onClick={() => {
          void openPreferredWebLink(agent.installation_url).catch(reason => { if (activeRef.current) setError(errorText(reason)); });
        }}>{t("安装指南")}</button>}
        <button type="button" className="settings-action-button" disabled={Boolean(installing) || !agent.available} onClick={() => void install(agent)}>{t(installing === agent.id ? "正在安装…" : "安装")}</button>
      </div></div>)}
    </div>
  </section>;
}
