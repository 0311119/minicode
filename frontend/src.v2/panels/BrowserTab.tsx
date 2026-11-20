import type { HTMLAttributes } from "react";
import { BrandIcon } from "../components/BrandIcon";
import { useI18n } from "../i18n";
import { LoaderCircle, X } from "../lib/icons";

export type BrowserTabSummary = {
  id: string; title: string; active: boolean; url: string; loading: boolean; faviconUrl?: string;
};

export function BrowserTab({ tab, selected, shared = false, disabled = false, interactions, onActivate, onClose }: {
  tab: BrowserTabSummary;
  selected: boolean;
  shared?: boolean;
  disabled?: boolean;
  interactions?: HTMLAttributes<HTMLDivElement>;
  onActivate: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return <div className="mc-browser-tab" {...interactions} data-sidebar-tab-frame="browser" data-active={selected ? "true" : "false"}>
    <button type="button" role="tab" disabled={disabled} id={shared ? `right-browser-tab-${tab.id}` : undefined}
      aria-controls={shared ? "right-panel-browser" : undefined} aria-selected={selected} tabIndex={selected ? 0 : -1}
      title={tab.title} onClick={onActivate}>
      {tab.loading ? <LoaderCircle className="mc-browser-spin" size={14} />
        : <BrandIcon value={`${tab.title} ${tab.url}`} iconUrl={tab.faviconUrl} websiteUrl={tab.url} fallback="web" size={14} />}
      <span>{tab.title || t("新标签页")}</span>
    </button>
    <button type="button" data-panel-tab-close disabled={disabled} aria-label={`关闭 ${tab.title || "标签页"}`} onClick={onClose}><X size={14} /></button>
  </div>;
}
