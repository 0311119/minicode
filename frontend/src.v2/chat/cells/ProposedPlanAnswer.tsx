import { type ComponentProps, useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { Check, Copy, Download, PanelRightClose, PanelRightOpen } from "../../lib/icons";
import { copyText } from "../../lib/clipboard";
import { proposedPlanParts } from "../../lib/proposed-plan";
import {
  closePlanSidePanel,
  downloadPlanMarkdown,
  openPlanSidePanel,
  planSidePanelTabId,
  resolvePlanSidePanelKey,
  usePlanSidePanels,
} from "../../lib/plan-side-panel";
import { useAppStore } from "../../stores";
import { MarkdownRenderer } from "../messages/MarkdownRenderer";

export function ProposedPlanAnswer({ failed = false, ...markdown }: ComponentProps<typeof MarkdownRenderer> & { failed?: boolean }) {
  const { t: tr } = useI18n();
  const parts = proposedPlanParts(markdown.content);
  const planEntries = usePlanSidePanels();
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const rightStackTab = useAppStore((s) => s.rightStackTab);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const planText = parts?.plan ?? "";
  const complete = Boolean(parts && parts.complete && !markdown.isStreaming && !failed);
  const hasActions = complete && planText.trim().length > 0;
  const planKey = hasActions
    ? resolvePlanSidePanelKey({
        conversationId: markdown.conversationId,
        turnId: markdown.turnId,
        content: planText,
      })
    : "";
  const tabId = planKey ? planSidePanelTabId(planKey) : null;
  const activeEntry = planKey ? planEntries.find((entry) => entry.key === planKey && entry.open) : undefined;
  const isOpenedInSidePanel = Boolean(hasActions && tabId && activeEntry && rightPanelOpen && rightStackTab === tabId);

  const handleDownload = useCallback(() => {
    if (!hasActions) return;
    downloadPlanMarkdown(planText, "PLAN.md");
  }, [hasActions, planText]);

  const handleCopy = useCallback(() => {
    if (!hasActions) return;
    void copyText(planText, tr("方案")).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    });
  }, [hasActions, planText, tr]);

  const handleOpenSidePanel = useCallback(() => {
    if (!hasActions || !planKey) return;
    openPlanSidePanel({
      key: planKey,
      conversationId: markdown.conversationId,
      planKey: markdown.turnId || planKey,
      title: tr("方案"),
      content: planText,
      cwd: markdown.workspaceRoot,
    });
  }, [hasActions, markdown.conversationId, markdown.turnId, markdown.workspaceRoot, planKey, planText, tr]);

  const handleCloseSidePanel = useCallback(() => {
    if (!planKey) return;
    closePlanSidePanel(planKey);
  }, [planKey]);

  if (!parts) return <MarkdownRenderer {...markdown} />;

  return <>
    {parts.before.trim() && <MarkdownRenderer {...markdown} content={parts.before} isStreaming={false} />}
    <section
      className={`assistant-proposed-plan${isOpenedInSidePanel ? " is-opened-in-side-panel" : ""}`}
      aria-label={tr("方案")}
      data-side-panel-open={isOpenedInSidePanel ? "true" : "false"}
    >
      <div className="assistant-proposed-plan-heading" data-markdown-copy="exclude">
        <span
          className={`assistant-proposed-plan-title${hasActions && !isOpenedInSidePanel ? " is-clickable" : ""}`}
          onClick={hasActions && !isOpenedInSidePanel ? handleOpenSidePanel : undefined}
        >
          {complete ? tr("方案") : markdown.isStreaming ? tr("正在制定方案") : tr("方案未完整生成")}
        </span>
        {hasActions && !isOpenedInSidePanel && (
          <div className="assistant-proposed-plan-actions" data-markdown-copy="exclude">
            <button
              type="button"
              className="proposed-plan-action-btn"
              aria-label={tr("下载方案")}
              title={tr("下载方案")}
              onClick={handleDownload}
            >
              <Download size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="proposed-plan-action-btn"
              aria-label={copied ? tr("已复制") : tr("复制方案")}
              title={copied ? tr("已复制") : tr("复制方案")}
              onClick={handleCopy}
            >
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="proposed-plan-action-btn"
              aria-label={tr("在侧栏中打开方案")}
              title={tr("在侧栏中打开方案")}
              onClick={handleOpenSidePanel}
            >
              <PanelRightOpen size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      {isOpenedInSidePanel && (
        <button
          type="button"
          className="assistant-proposed-plan-close-overlay"
          aria-label={tr("关闭方案侧栏")}
          title={tr("关闭方案侧栏")}
          onClick={handleCloseSidePanel}
          data-markdown-copy="exclude"
        >
          <span className="assistant-proposed-plan-close-badge">
            <PanelRightClose size={14} aria-hidden="true" />
          </span>
        </button>
      )}
      {parts.plan && <MarkdownRenderer {...markdown} content={parts.plan} isStreaming={markdown.isStreaming && !parts.complete} />}
      {!complete && !markdown.isStreaming && <details className="assistant-proposed-plan-original" data-markdown-copy="exclude"><summary>{tr("原始输出")}</summary><pre>{markdown.content}</pre></details>}
    </section>
    {parts.after.trim() && <MarkdownRenderer {...markdown} content={parts.after} />}
  </>;
}
