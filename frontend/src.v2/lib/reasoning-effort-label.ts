import type { Translate, TranslationKey } from "../i18n";

const labels: Record<string, TranslationKey> = {
  off: "无", minimal: "最低", low: "轻度", medium: "中", high: "高", xhigh: "极高", persistent: "持久",
};

export const reasoningEffortLabel = (level: string, tr: Translate): string =>
  level === "max" ? "Max" : level === "ultra" ? "Ultra" : labels[level] ? tr(labels[level]) : level;
