import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import type { OfficialAgentQuota } from "../protocol/official-agents";
import {
  formatQuotaCountdown,
  formatQuotaResetTime,
  formatQuotaResetTooltip,
  quotaDisplayPercent,
  quotaRiskTone,
  quotaWindowLabel,
  useQuotaDisplayMode,
} from "../lib/official-quota";
import "./OfficialQuotaMeter.css";

export interface OfficialQuotaMeterProps {
  quota?: OfficialAgentQuota | null;
  variant?: "menu" | "settings";
}

/** Codex-native monochrome rate-limit progress windows with live local countdowns. */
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

  const isSingle = quota.windows.length === 1;
  const credits = quota.reset_credits;

  return (
    <div className={`mc-quota-meter is-${variant}`} data-single={isSingle ? "true" : undefined}>
      <div className="mc-quota-grid">
        {quota.windows.map(win => {
          const pct = quotaDisplayPercent(win.used_percent, mode);
          const tone = quotaRiskTone(win.used_percent);
          const countdown = formatQuotaCountdown(win.resets_at, nowMs, t);
          const exactReset = formatQuotaResetTime(win.resets_at, nowMs, locale);
          const fullResetTooltip = formatQuotaResetTooltip(win.resets_at, locale);
          return (
            <div key={win.id} className="mc-quota-row">
              <div className="mc-quota-row-head">
                <span className="mc-quota-label">{quotaWindowLabel(win, t)}</span>
                <span className="mc-quota-metrics">
                  {countdown && (
                    <span className="mc-quota-countdown" title={fullResetTooltip}>{countdown}</span>
                  )}
                  <span className="mc-quota-percent" data-tone={tone}>
                    {mode === "remaining" ? t("剩 {pct}%", { pct }) : t("{pct}%", { pct })}
                  </span>
                </span>
              </div>
              <div className="mc-quota-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
                aria-label={quotaWindowLabel(win, t)}>
                <div className="mc-quota-fill" data-tone={tone} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
              </div>
              {exactReset && (
                <div className="mc-quota-reset-at" title={fullResetTooltip}>
                  {t("{time} 重置", { time: exactReset })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {credits && credits.available_count > 0 && (() => {
        const expTime = formatQuotaResetTime(credits.next_expires_at, nowMs, locale);
        const expTooltip = credits.expires_at?.map(ts => formatQuotaResetTooltip(ts, locale)).filter(Boolean).join(" / ")
          || formatQuotaResetTooltip(credits.next_expires_at, locale);
        return (
          <p className="mc-quota-credits-line" title={expTooltip}>
            {expTime
              ? t("重置卡 {count} 张 · 最早 {time} 过期", { count: credits.available_count, time: expTime })
              : t("重置卡 {count} 张", { count: credits.available_count })}
          </p>
        );
      })()}
    </div>
  );
}
