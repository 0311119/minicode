import { type ReactNode } from "react";
import { useAppStore } from "../stores";
import { useI18n } from "../i18n";
import { SelectMenu } from "../components/SelectMenu";
import { usePanelVisible } from "../shell/panelVisibility";
import { officialAgentUnavailableMessage, useOfficialAgentSelection } from "../hooks/useOfficialAgentSelection";

/** Official runtimes own their model selection independently of API providers. */
export function OfficialAgentModelPicker({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const workspaceVisible = useAppStore(state => !state.modelsOpen && !state.settingsOpen && !state.skillsMarketplaceOpen && !state.projectsOpen);
  const panelVisible = usePanelVisible();
  const { owner, active, selection, error, busy, blocked, read, select } = useOfficialAgentSelection(workspaceVisible && panelVisible);
  if (!owner || !active) return <>{children}</>;
  if (!selection) return <button type="button" className="composer-model-select" disabled={!error} title={error}
    onClick={read}>{t(error ? "重试读取智能体模型" : "正在读取智能体模型")}</button>;
  if (!selection.binding) return <>{children}</>;
  const { binding, models } = selection;
  const selected = models.find(model => model.id === binding.model);
  const unavailable = officialAgentUnavailableMessage(selection.unavailable_reason);
  return <SelectMenu ariaLabel={t("官方智能体模型")} title={unavailable ? t(unavailable) : binding.label} className="composer-model-select" align="end"
    value={binding.model} selectedLabel={`${binding.label} · ${selected?.name || binding.model || t("默认模型")}${unavailable ? ` · ${t("不可用")}` : ""}`}
    disabled={blocked || busy || Boolean(unavailable) || models.length === 0}
    onValueChange={model => { void select(model); }}>
    {!selected && <option value={binding.model}>{binding.model || t("默认模型")}</option>}
    {models.map(model => <option key={model.id} value={model.id}>{model.name || model.id}</option>)}
  </SelectMenu>;
}
