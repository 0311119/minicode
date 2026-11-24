import { useMemo, type ReactNode } from "react";
import { useAppStore } from "../stores";
import { useI18n } from "../i18n";
import { SelectMenu } from "../components/SelectMenu";
import { OfficialAccountIcon } from "../components/OfficialAccountIcon";
import { Cpu } from "../lib/icons";
import { usePanelVisible } from "../shell/panelVisibility";
import { officialAgentUnavailableMessage, useOfficialAgentSelection } from "../hooks/useOfficialAgentSelection";
import { useOfficialAccounts } from "../hooks/useOfficialAccounts";
import { rememberDefaultOfficialAccount } from "../lib/new-conversation";
import { isOfficialAccountReady, type OfficialAgentConnection } from "../protocol/official-agents";
import { editConversationDraftOfficialAccount } from "../stores/conversation-drafts";
import "./OfficialAgentModelPicker.css";

const API_UNBIND_VALUE = "__api__";
const SWITCH_PREFIX = "__switch__:";

function encodeSwitchValue(connectionId: string, modelId: string) {
  return `${SWITCH_PREFIX}${connectionId}:${modelId}`;
}

function decodeSwitchValue(value: string): { connectionId: string; modelId: string } | null {
  if (!value.startsWith(SWITCH_PREFIX)) return null;
  const rest = value.slice(SWITCH_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep < 0) return null;
  return { connectionId: rest.slice(0, sep), modelId: rest.slice(sep + 1) };
}

/** Official runtimes own model and reasoning selection independently of API providers. */
export function OfficialAgentModelPicker({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const isConnected = useAppStore(state => Boolean(state.isConnected));
  const workspaceVisible = useAppStore(state => !state.modelsOpen && !state.settingsOpen && !state.skillsMarketplaceOpen && !state.projectsOpen);
  const panelVisible = usePanelVisible();
  const draft = useAppStore(state => !state.conversationId && state.activeConversationDraftId ? state.conversationDrafts[state.activeConversationDraftId] : undefined);
  const account = draft?.officialAccount;
  const accounts = useOfficialAccounts(workspaceVisible && panelVisible && (Boolean(account) || isConnected));
  const existing = useOfficialAgentSelection(!account && workspaceVisible && panelVisible);
  const allConnections = accounts.connections ?? [];
  const connection = allConnections.find(row => row.id === account?.connectionId);
  const selection = account ? { binding: { ...account, connection_id: account.connectionId }, models: connection?.models ?? [],
    unavailable_reason: connection ? isOfficialAccountReady(connection) ? null : connection.state ?? "unverified" : "removed" } : existing.selection;
  const blocked = existing.blocked || Boolean(draft?.materializing);

  const otherReadyConnections = useMemo(
    () => allConnections.filter(row => row.id !== selection?.binding?.connection_id && isOfficialAccountReady(row)),
    [allConnections, selection?.binding?.connection_id]
  );

  const select = (model: string, effort?: string | null) => {
    if (account && draft) {
      const { reasoning_effort: _previous, ...base } = account;
      editConversationDraftOfficialAccount({ ...base, model, ...(effort ? { reasoning_effort: effort } : {}) }, draft.id);
    } else void existing.select(model, effort);
  };

  const unbindToApi = () => {
    if (blocked || existing.busy) return;
    if (account && draft) {
      editConversationDraftOfficialAccount(null, draft.id);
      rememberDefaultOfficialAccount(null);
      return;
    }
    void existing.unbind();
  };

  const switchConnection = (target: OfficialAgentConnection, modelId: string) => {
    if (blocked || existing.busy) return;
    if (account && draft) {
      editConversationDraftOfficialAccount({
        connectionId: target.id,
        provider: target.provider,
        label: target.name || target.provider,
        model: modelId,
      }, draft.id);
      return;
    }
    void existing.rebind(target.id, modelId);
  };

  if (!account && (!existing.owner || !existing.active)) return <>{children}</>;
  if (!selection) return <button type="button" className="composer-model-select" disabled={!existing.error} title={existing.error}
    onClick={existing.read}>{t(existing.error ? "重试读取智能体模型" : "正在读取智能体模型")}</button>;
  if (!selection.binding) return <>{children}</>;
  const { binding, models } = selection;
  const selected = models.find(model => model.id === binding.model);
  const unavailable = officialAgentUnavailableMessage(selection.unavailable_reason);
  const disabled = blocked || existing.busy || Boolean(unavailable);
  const efforts = selected?.reasoning_efforts ?? [];

  const switchIconByValue = new Map<string, { provider: string; name: string }>();
  for (const conn of otherReadyConnections) {
    const connModels = conn.models.length > 0 ? conn.models : [{ id: "", name: t("默认模型") }];
    for (const m of connModels) {
      switchIconByValue.set(encodeSwitchValue(conn.id, m.id), { provider: conn.provider, name: conn.name || conn.provider });
    }
  }

  const handleModelMenuChange = (nextValue: string) => {
    if (nextValue === API_UNBIND_VALUE) {
      unbindToApi();
      return;
    }
    const targetSwitch = decodeSwitchValue(nextValue);
    if (targetSwitch) {
      const targetConn = otherReadyConnections.find(row => row.id === targetSwitch.connectionId);
      if (targetConn) switchConnection(targetConn, targetSwitch.modelId);
      return;
    }
    select(nextValue);
  };

  const showGroups = otherReadyConnections.length > 0;

  return <div className="composer-official-picker-group">
    <SelectMenu ariaLabel={t("官方智能体模型")} title={unavailable ? t(unavailable) : binding.label} className="composer-model-select" align="end"
      value={binding.model} selectedLabel={`${binding.label} · ${selected?.name || binding.model || t("默认模型")}${unavailable ? ` · ${t("不可用")}` : ""}`}
      disabled={disabled || (models.length === 0 && otherReadyConnections.length === 0)}
      renderOptionIcon={optionValue => {
        if (optionValue === API_UNBIND_VALUE) return <Cpu size={14} />;
        const target = switchIconByValue.get(optionValue);
        if (target) return <OfficialAccountIcon provider={target.provider} name={target.name} size={14} />;
        return <OfficialAccountIcon provider={binding.provider} name={binding.label} size={14} />;
      }}
      onValueChange={handleModelMenuChange}>
      {!selected && <option value={binding.model}>{binding.model || t("默认模型")}</option>}
      {showGroups ? (
        <optgroup label={binding.label}>
          {models.map(model => <option key={model.id} value={model.id}>{model.name || model.id}</option>)}
        </optgroup>
      ) : (
        models.map(model => <option key={model.id} value={model.id}>{model.name || model.id}</option>)
      )}
      {otherReadyConnections.map(conn => {
        const connModels = conn.models.length > 0 ? conn.models : [{ id: "", name: t("默认模型") }];
        return <optgroup key={conn.id} label={conn.name || conn.provider}>
          {connModels.map(model => (
            <option key={`${conn.id}:${model.id}`} value={encodeSwitchValue(conn.id, model.id)}>
              {model.name || model.id || t("默认模型")}
            </option>
          ))}
        </optgroup>;
      })}
      <hr />
      <option value={API_UNBIND_VALUE}>{t("切换回 API 服务（解绑订阅）")}</option>
    </SelectMenu>
    {efforts.length > 0 && <SelectMenu ariaLabel={t("推理强度")} className="composer-model-select" align="end"
      value={binding.reasoning_effort ?? ""} disabled={disabled}
      onValueChange={effort => select(binding.model, effort || null)}>
      <option value="">{t("默认")}</option>
      {efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}
    </SelectMenu>}
    {Boolean(unavailable) && (
      <button type="button" className="composer-official-unbind-btn" disabled={blocked || existing.busy}
        title={t("切换回 API 服务（解绑订阅）")} onClick={unbindToApi}>
        {t("切回 API")}
      </button>
    )}
  </div>;
}
