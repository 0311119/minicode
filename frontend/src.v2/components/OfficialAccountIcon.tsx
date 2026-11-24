import type { CSSProperties } from "react";
import codexIcon from "@lobehub/icons-static-svg/icons/codex.svg?url";
import antigravityIcon from "@lobehub/icons-static-svg/icons/antigravity-color.svg?url";
import claudeIcon from "@lobehub/icons-static-svg/icons/claude-color.svg?url";
import cursorIcon from "@lobehub/icons-static-svg/icons/cursor.svg?url";
import grokIcon from "@lobehub/icons-static-svg/icons/grok.svg?url";
import kiroIcon from "@lobehub/icons-static-svg/icons/kiro-color.svg?url";
import opencodeIcon from "@lobehub/icons-static-svg/icons/opencode.svg?url";
import metaIcon from "@lobehub/icons-static-svg/icons/meta-color.svg?url";

const brands: Record<string, { asset: string; color?: boolean }> = {
  codex: { asset: codexIcon }, antigravity: { asset: antigravityIcon, color: true }, claude: { asset: claudeIcon, color: true },
  cursor: { asset: cursorIcon }, grok: { asset: grokIcon }, kiro: { asset: kiroIcon, color: true },
  opencode: { asset: opencodeIcon }, muse: { asset: metaIcon, color: true },
};

/** Use the runtime's brand rather than inferring it from the selected model. */
export function OfficialAccountIcon({ provider, name, size = 16, className }: { provider: string; name?: string; size?: number; className?: string }) {
  const brand = brands[provider];
  const style: CSSProperties = { width: size, height: size, flex: "0 0 auto", display: "inline-flex", alignItems: "center", justifyContent: "center" };
  return <span className={className} style={style} aria-hidden="true" data-official-account-brand={provider}>
    {brand?.color ? <img src={brand.asset} alt="" width={size} height={size} style={{ objectFit: "contain" }} />
      : brand ? <span style={{ width: size, height: size, background: "currentColor", mask: `url(${brand.asset}) center / contain no-repeat`, WebkitMask: `url(${brand.asset}) center / contain no-repeat` }} />
      : <span style={{ fontSize: Math.max(10, size * 0.65), fontWeight: 600 }}>{(name || provider).slice(0, 2)}</span>}
  </span>;
}
