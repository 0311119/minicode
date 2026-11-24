import { useState } from "react";
import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import { readLS, writeLS } from "../stores/shared-helpers";
import "./NewTabPage.css";

/** A right panel destination offered by the Codex "新标签页" page. */
export interface NewTabAction { id: string; title: string; icon: ReactNode; isDefaultShortcut?: boolean }

const CLICKS_KEY = "minicode.newTab.clicks";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// Codex default shortcut order (chat, review, terminal, then files); unknown actions follow.
const DEFAULT_ORDER = ["sidechat", "diff", "terminal", "files"];
const SHORTCUT_COUNT = 4;

function recentClicks(now: number): { id: string; at: number }[] {
  try {
    return (JSON.parse(readLS(CLICKS_KEY) ?? "[]") as { id: string; at: number }[]).filter(click => click.at > now - WEEK_MS);
  } catch {
    return [];
  }
}

/** Codex orders shortcuts by clicks in the last week, then by the default order. */
export function newTabShortcuts(actions: NewTabAction[], now: number): NewTabAction[] {
  const counts = new Map<string, number>();
  for (const click of recentClicks(now)) counts.set(click.id, (counts.get(click.id) ?? 0) + 1);
  const rank = (action: NewTabAction) => action.isDefaultShortcut === false ? DEFAULT_ORDER.length + 1
    : DEFAULT_ORDER.includes(action.id) ? DEFAULT_ORDER.indexOf(action.id) : DEFAULT_ORDER.length;
  return [...actions].sort((left, right) => (counts.get(right.id) ?? 0) - (counts.get(left.id) ?? 0) || rank(left) - rank(right))
    .slice(0, SHORTCUT_COUNT);
}

export function NewTabPage({ actions, onSelect }: { actions: NewTabAction[]; onSelect: (id: string) => void }) {
  const { t } = useI18n();
  const [now] = useState(Date.now);
  const select = (action: NewTabAction) => {
    const at = Date.now();
    writeLS(CLICKS_KEY, JSON.stringify([...recentClicks(at), { id: action.id, at }]));
    onSelect(action.id);
  };
  return <div className="mc-new-tab-page" data-new-tab-scroll-root>
    <div className="mc-new-tab-content">
      <section className="mc-new-tab-section" aria-labelledby="mc-new-tab-open">
        <h3 id="mc-new-tab-open" className="mc-new-tab-heading">{t("打开")}</h3>
        <div className="mc-new-tab-grid">
          {newTabShortcuts(actions, now).map(action => <button key={action.id} type="button" className="mc-new-tab-shortcut"
            title={action.title} onClick={() => select(action)}>
            <span className="mc-new-tab-card">
              <span className="mc-new-tab-card-icon" aria-hidden="true">{action.icon}</span>
              <span className="mc-new-tab-card-title">{action.title}</span>
            </span>
          </button>)}
        </div>
      </section>
    </div>
  </div>;
}
