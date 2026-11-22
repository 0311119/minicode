import { useI18n } from "../i18n";
import { Tip } from "../components/Tooltip";
import { useAppStore } from "../stores";
import type { ContextUsage } from "../stores/types";
import "./UsageRing.css";

export interface ContextUsageProjection {
  percent: number;
  usedTokens: number;
  contextWindow: number;
  remainingTokens: number;
}

export function projectContextUsage(contextUsage: ContextUsage | null): ContextUsageProjection | null {
  if (!contextUsage || contextUsage.limit <= 0 || contextUsage.used < 0) return null;
  const usedTokens = Math.min(contextUsage.used, contextUsage.limit);
  const percent = usedTokens / contextUsage.limit * 100;
  if (!Number.isFinite(percent)) return null;
  return {
    percent,
    usedTokens,
    contextWindow: contextUsage.limit,
    remainingTokens: Math.max(contextUsage.limit - usedTokens, 0),
  };
}

export function ContextUsageGlyph({ percent, size = 12, strokeWidth = 2 }: {
  percent: number | null;
  size?: number;
  strokeWidth?: number;
}) {
  const reducedMotion = useAppStore(state => state.reducedMotion);
  const value = percent === null || !Number.isFinite(percent) ? 0 : Math.max(0, Math.min(percent, 100));
  const center = size / 2;
  const radius = (size - strokeWidth) / 2;
  return <svg className="mc-context-usage-glyph" aria-hidden="true" width={size} height={size} viewBox={"0 0 " + size + " " + size}>
    <circle cx={center} cy={center} r={radius} stroke="currentColor" strokeWidth={strokeWidth} fill="none" opacity={0.16} />
    <circle className="mc-context-usage-progress" cx={center} cy={center} r={radius} stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" fill="none" pathLength={100} strokeDasharray={100} strokeDashoffset={100 - value} opacity={Number(value !== 0)}
      transform={"rotate(-90 " + center + " " + center + ")"}
      style={{ transition: reducedMotion ? "none" : "stroke-dashoffset 120ms ease-out, opacity 120ms ease-out" }} />
  </svg>;
}

export function UsageRing({ contextUsage }: { contextUsage: ContextUsage | null }) {
  const { t: tr, locale } = useI18n();
  const usage = projectContextUsage(contextUsage);
  if (!usage) return null;
  const percent = Math.round(usage.percent);
  const full = percent >= 50;
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const content = <span className="mc-context-usage-details">
    <span className="mc-context-usage-muted">{tr("背景信息窗口：")}</span>
    <span className={full ? "mc-context-usage-muted" : undefined}>
      {full ? tr("{usage}% 已用", { usage: format.format(percent) })
        : tr("{usage}% 已用（剩余 {remaining}%）", { usage: format.format(percent), remaining: format.format(100 - percent) })}
    </span>
    <span>{tr("已用 {usedTokens}k 标记，共 {contextWindow}k", {
      usedTokens: format.format(Math.round(usage.usedTokens / 1000)),
      contextWindow: format.format(Math.round(usage.contextWindow / 1000)),
    })}</span>
  </span>;
  return <Tip content={content} sideOffset={4} contentClassName="mc-context-usage-tooltip">
    <span role="img" className="mc-usage-ring-indicator"
      aria-label={tr("上下文占用：{v0}%", { v0: format.format(percent) })}>
      <ContextUsageGlyph percent={usage.percent} />
    </span>
  </Tip>;
}
