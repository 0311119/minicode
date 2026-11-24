import type { CSSProperties } from "react";
import "./BrandIcon.css";
import codexIcon from "@lobehub/icons-static-svg/icons/codex.svg?url";
import antigravityIcon from "@lobehub/icons-static-svg/icons/antigravity-color.svg?url";
import claudeIcon from "@lobehub/icons-static-svg/icons/claude-color.svg?url";
import cursorIcon from "@lobehub/icons-static-svg/icons/cursor.svg?url";
import grokIcon from "@lobehub/icons-static-svg/icons/grok.svg?url";
import kiroIcon from "@lobehub/icons-static-svg/icons/kiro-color.svg?url";
import opencodeIcon from "@lobehub/icons-static-svg/icons/opencode.svg?url";
import piIcon from "@lobehub/icons-static-svg/icons/pi.svg?url";
import metaIcon from "@lobehub/icons-static-svg/icons/meta-color.svg?url";

const brands: Record<string, { asset: string; color?: boolean }> = {
  codex: { asset: codexIcon },
  antigravity: { asset: antigravityIcon, color: true },
  claude: { asset: claudeIcon, color: true },
  cursor: { asset: cursorIcon },
  grok: { asset: grokIcon },
  kiro: { asset: kiroIcon, color: true },
  opencode: { asset: opencodeIcon },
  pi: { asset: piIcon },
  muse: { asset: metaIcon, color: true },
};

const brandAliases: Record<string, string> = {
  "claude code": "claude",
  "grok build": "grok",
  "muse code": "muse",
  "acp 智能体": "acp",
};

function normalizeBrandKey(provider: string) {
  const key = provider.trim().toLowerCase();
  return brandAliases[key] ?? key;
}

function renderCustomBrandVector(key: string, size: number) {
  if (key === "fx") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 4.5H9.2a2.5 2.5 0 0 0-2.5 2.5v12.5" />
        <path d="M4.5 11.5h5.2" />
        <path d="M13.5 11.5l5.5 6.5" />
        <path d="M19 11.5l-5.5 6.5" />
      </svg>
    );
  }
  if (key === "acp") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx={6} cy={12} r={2.4} />
        <circle cx={18} cy={6.5} r={2.4} />
        <circle cx={18} cy={17.5} r={2.4} />
        <path d="M8.2 11l7.6-3.5M8.2 13l7.6 3.5" />
      </svg>
    );
  }
  return null;
}

/** Use the runtime's brand rather than inferring it from the selected model. */
export function OfficialAccountIcon({ provider, name, size = 16, className }: { provider: string; name?: string; size?: number; className?: string }) {
  const key = normalizeBrandKey(provider);
  const brand = brands[key];
  const vector = brand ? null : renderCustomBrandVector(key, size);
  const style: CSSProperties = { width: size, height: size, flex: "0 0 auto", display: "inline-flex", alignItems: "center", justifyContent: "center" };
  return <span className={className} style={style} aria-hidden="true" data-official-account-brand={key}>
    {brand ? (
      <img
        src={brand.asset}
        alt=""
        width={size}
        height={size}
        className="brand-icon-image"
        data-icon-kind={brand.color ? "color" : "mono"}
        style={{ objectFit: "contain" }}
      />
    ) : vector ?? (
      <span style={{ fontSize: Math.max(10, size * 0.65), fontWeight: 600 }}>{(name || provider).slice(0, 2)}</span>
    )}
  </span>;
}
