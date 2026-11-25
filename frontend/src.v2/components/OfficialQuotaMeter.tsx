import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import type { OfficialAgentQuota } from "../protocol/official-agents";
import {
  formatQuotaCountdown,
  formatQuotaResetTime,
  formatQuotaResetTooltip,
  maskEmailForPrivacy,
  quotaDisplayPercent,
  quotaRiskTone,
  quotaWindowLabel,
  useQuotaDisplayMode,
} from "../lib/official-quota";
import "./OfficialQuotaMeter.css";

export interface MaskedEmailProps {
  value: string;
  className?: string;
}

/** Masks email identities with `**` by default and reveals the full address on hover or focus. */
export function MaskedEmail({ value, className }: MaskedEmailProps) {
  const [revealed, setRevealed] = useState(false);
  const masked = maskEmailForPrivacy(value);
  if (masked === value) {
    return <span className={className} title={value}>{value}</span>;
  }
  return (
    <span
      className={className ? `mc-masked-email ${className}` : "mc-masked-email"}
      title={value}
      tabIndex={0}
      onMouseEnter={() => setRevealed(true)}
      onMouseLeave={() => setRevealed(false)}
      onFocus={() => setRevealed(true)}
      onBlur={() => setRevealed(false)}
    >
      {revealed ? value : masked}
    </span>
  );
}

export interface OfficialQuotaMeterProps {
  quota?: OfficialAgentQuota | null;
  variant?: "menu" | "settings";
}

/** Minimalist Codex-style rate-limit summary without heavy progress tracks or borders. */
export function OfficialQuotaMeter({ quota, variant = "menu" }: OfficialQuotaMeterProps) {
  const { t, locale } = useI18n();
  const [mode] = useQuotaDisplayMode();
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasTimedReset = Boolean(
    quota?.windows.some(win => Boolean(win.resets_at)) || quota?.reset_credits?.next_expires_at,
  );

  useEffect(() => {
    if (!hasTimedReset) return;
    const tick = () => setNowMs(Date.now());
    const interval = window.setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", tick);
    };
  }, [hasTimedReset]);

  if (!quota || quota.windows.length === 0) return null;

  const credits = quota.reset_credits;
  const creditNode = credits && credits.available_count > 0 ? (() => {
    const expTime = formatQuotaResetTime(credits.next_expires_at, nowMs, locale);
    const expTooltip = credits.expires_at?.map(ts => formatQuotaResetTooltip(ts, locale)).filter(Boolean).join(" / ")
      || formatQuotaResetTooltip(credits.next_expires_at, locale);
    return (
      <span className="mc-quota-credits-line" title={expTooltip}>
        {expTime
          ? t("重置卡 {count} 张 · 最早 {time} 过期", { count: credits.available_count, time: expTime })
          : t("重置卡 {count} 张", { count: credits.available_count })}
      </span>
    );
  })() : null;

  if (variant === "settings") {
    return (
      <div className="mc-quota-meter is-settings">
        {quota.windows.map(win => {
          const pct = quotaDisplayPercent(win.used_percent, mode);
          const tone = quotaRiskTone(win.used_percent);
          const countdown = formatQuotaCountdown(win.resets_at, nowMs, t);
          const exactReset = formatQuotaResetTime(win.resets_at, nowMs, locale);
          const fullResetTooltip = formatQuotaResetTooltip(win.resets_at, locale);
          const resetSummary = countdown || (exactReset ? t("{time} 重置", { time: exactReset }) : "");
          return (
            <span key={win.id} className="mc-quota-inline-item" title={fullResetTooltip}>
              <span className="mc-quota-label">{quotaWindowLabel(win, t)}</span>
              <span className="mc-quota-percent" data-tone={tone}>
                {mode === "remaining" ? t("剩 {pct}%", { pct }) : t("{pct}%", { pct })}
              </span>
              {resetSummary && <span className="mc-quota-reset-inline">· {resetSummary}</span>}
            </span>
          );
        })}
        {creditNode}
      </div>
    );
  }

  return (
    <div className="mc-quota-meter is-menu">
      <div className="mc-quota-grid">
        {quota.windows.map(win => {
          const pct = quotaDisplayPercent(win.used_percent, mode);
          const tone = quotaRiskTone(win.used_percent);
          const countdown = formatQuotaCountdown(win.resets_at, nowMs, t);
          const exactReset = formatQuotaResetTime(win.resets_at, nowMs, locale);
          const fullResetTooltip = formatQuotaResetTooltip(win.resets_at, locale);
          const resetLabel = countdown || (exactReset ? t("{time} 重置", { time: exactReset }) : "");
          return (
            <div key={win.id} className="mc-quota-row" title={fullResetTooltip}>
              <div className="mc-quota-row-head">
                <span className="mc-quota-label">{quotaWindowLabel(win, t)}</span>
                <span className="mc-quota-metrics">
                  {resetLabel && <span className="mc-quota-countdown">{resetLabel}</span>}
                  <span className="mc-quota-percent" data-tone={tone}>
                    {mode === "remaining" ? t("剩 {pct}%", { pct }) : t("{pct}%", { pct })}
                  </span>
                </span>
              </div>
            </div>
          );
        })}
      </div>
      {creditNode}
    </div>
  );
}
