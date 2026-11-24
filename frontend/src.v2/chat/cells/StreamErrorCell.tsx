import { useContext } from "react";
import { streamErrorIcon } from "../../lib/stream-error-icon";
import { ProcessDisclosureChevron } from "../../components/ProcessDisclosureChevron";
import { RollingNumber } from "../../components/RollingNumber";
import { useI18n } from "../../i18n";
import { useTranscriptSearch } from "../TranscriptSearchContext";
import { ProcessDetailReadingContext, useTranscriptReadingPreference } from "../transcriptReadingState";
import { useProcessDisclosure } from "../../agent-loop/components/useProcessDisclosure";
import type { ActivityCellState } from "./cellTypes";
import "./StreamErrorCell.css";

/** Muted Wi-Fi row; the original failure stays on disclosure. */
export function StreamErrorCell({ cell }: { cell: ActivityCellState }) {
  const { t } = useI18n();
  const progress = cell.progress!;
  const [preference, setExpanded, userToggled] = useTranscriptReadingPreference(`stream-error:${cell.id}`, !cell.collapsed);
  const expanded = useTranscriptSearch() || preference;
  const protectDetailReading = useContext(ProcessDetailReadingContext);
  const disclosure = useProcessDisclosure(expanded);
  const numbered = (progress.retryAttempt ?? 0) > 0 && progress.maxRetries !== undefined;
  const busy = progress.statusCode === 429 || progress.providerErrorCode === "server_is_overloaded";
  const summary = busy ? t("服务器繁忙，正在重新连接") : numbered ? t("正在重新连接") : progress.text;
  const detail = progress.errorMessage;
  // Opening shows the latest reason; reasons that arrive while reading stay beside it.
  const previous = progress.previousErrorMessages ?? [];
  // The anchor lives with the transcript reading state so it survives owner remounts.
  const [readingFrom, setReadingFrom, anchorKept] = useTranscriptReadingPreference(`stream-error-reading:${cell.id}`, previous.length);
  return <div className="stream-error-cell" data-retry-attempt={progress.retryAttempt}>
    <button type="button" className="stream-error-summary" aria-expanded={expanded}
      onClick={() => {
        userToggled.current = true;
        if (!expanded) { anchorKept.current = true; setReadingFrom(previous.length); protectDetailReading?.(); }
        setExpanded(value => !value);
      }}>
      <span className="stream-error-summary-content">
        <svg width={16} height={16} viewBox={streamErrorIcon.viewBox} fill="currentColor" aria-hidden="true" data-source-icon="wifi-light-16">
          {streamErrorIcon.paths.map((d, index) => <path key={index} d={d} />)}
        </svg>
        <span className="stream-error-label">{summary}{numbered && <> <span className="stream-error-counter"><RollingNumber value={progress.retryAttempt!} variant="inline" />/{progress.maxRetries}</span></>}</span>
      </span>
      <ProcessDisclosureChevron expanded={expanded} className="stream-error-chevron" />
    </button>
    {disclosure.mounted && <div ref={disclosure.element} aria-hidden={!expanded} style={{ pointerEvents: expanded ? "auto" : "none" }}>
      {previous.slice(readingFrom).map((originalError, index) => <div key={index} className="stream-error-details">{originalError}</div>)}
      <div className="stream-error-details">{detail}</div>
    </div>}
  </div>;
}
