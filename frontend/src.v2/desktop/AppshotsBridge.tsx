import { useEffect } from "react";
import { flushSync } from "react-dom";
import { useI18n, type Translate } from "../i18n";
import { useAppStore } from "../stores";
import { showConfirm } from "../overlays/DialogService";
import { pushToast } from "../overlays/ToastContainer";
import { readAgentConfigSettings } from "../protocol/agent-config-settings";
import { applyComposerAppshotEvent, captureComposerOwner, completeComposerAppshot, failComposerAppshot,
  reserveComposerAppshot } from "../composer/uploads";
import { appshotComposerAvailable, subscribeAppshotComposer, useAppshotsAvailability } from "./appshots";
import { desktop, type AppshotRoute, type AppshotTarget, type MiniCodeDesktop } from "./runtime";

type AppshotsApi = NonNullable<MiniCodeDesktop["appshots"]>;
const captureError = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

function currentRoute(allowed: boolean): AppshotRoute {
  const state = useAppStore.getState();
  return { allowed, canAccept: appshotComposerAvailable() && !state.settingsOpen && !state.pendingConversationSwitchId && state.composerDraftsReady,
    isNewChatRoute: !state.conversationId && Boolean(state.activeConversationDraftId), conversationId: state.conversationId,
    draftId: state.activeConversationDraftId, workspaceRoot: state.workingDirectory, appMode: state.appMode };
}

export async function attachFrontmostAppshot(api: AppshotsApi, t: Translate, suppliedTarget?: AppshotTarget): Promise<boolean> {
  const owner = captureComposerOwner();
  const config = await readAgentConfigSettings(owner.workspaceRoot);
  if (config.requirements.allow_appshots === false) { console.info("Appshot capture skipped: administrator requirements disallow Appshots."); return false; }
  const target = suppliedTarget ?? await api.frontmostWindow();
  if (!target) { console.info("Appshot capture skipped: no frontmost application window."); return false; }
  const state = await api.get();
  if (!state.hasAcceptedIntro) {
    const enabled = await showConfirm({ title: t("启用应用快照"),
      titleIcon: <img src={`${import.meta.env.BASE_URL}appshots/appshot-logo.png`} width="32" height="32" alt="" />,
      message: t("应用快照让你将当前窗口附加到消息中，其中包含窗口中的所有文本，包括滚动到屏幕外的内容。"),
      confirmLabel: t("启用"), cancelLabel: t("取消") });
    if (!enabled) return false;
    await api.acceptIntro();
  }
  const id = `appshot-${crypto.randomUUID()}`;
  if (!reserveComposerAppshot(id, target, owner, () => { void api.cancelCapture(id).catch(reason => console.error("Appshot cancellation failed", reason)); })) {
    console.info("Appshot capture skipped: its composer owner is no longer available."); return false;
  }
  window.dispatchEvent(new Event("composer:focus"));
  try {
    const context = await api.capture({ id, target, workspaceRoot: owner.workspaceRoot });
    return await completeComposerAppshot(id, context, owner);
  } catch (reason) {
    if (reason instanceof Error && reason.name === "AbortError") { failComposerAppshot(id, t("应用快照已取消。")); return false; }
    const message = captureError(reason);
    failComposerAppshot(id, message);
    console.error("Failed to attach appshot", reason);
    pushToast(message, "error");
    return false;
  }
}

export function AppshotsBridge() {
  const { t } = useI18n();
  const availability = useAppshotsAvailability();
  const api = desktop()?.appshots;
  useEffect(() => {
    if (!api) return;
    let published = "";
    const publish = () => {
      const route = currentRoute(availability.allowed === true);
      const signature = JSON.stringify(route);
      if (published === signature) return;
      published = signature;
      void api.publishRoute(route).catch(reason => console.error("Appshot composer routing could not be published", reason));
    };
    publish();
    const stopState = useAppStore.subscribe(publish);
    const stopComposer = subscribeAppshotComposer(publish);
    return () => { stopState(); stopComposer(); void api.publishRoute({ ...currentRoute(false), canAccept: false }).catch(reason => console.error("Appshot composer routing could not be released", reason)); };
  }, [api, availability.allowed]);
  useEffect(() => {
    if (!api) return;
    const stopEvents = api.onCaptureEvent(applyComposerAppshotEvent);
    const stopShortcut = api.onShortcut(({ destination, target }) => {
      if (destination === "new") {
        const state = useAppStore.getState();
        flushSync(() => { state.startConversationDraft({ forceNew: true, bindWorkspace: Boolean(state.workingDirectory), appMode: "cowork" }); });
      }
      if (!currentRoute(true).canAccept) { console.info("Appshot shortcut skipped: no active composer accepts it."); return; }
      void attachFrontmostAppshot(api, t, target).catch(reason => {
        console.error("Failed to attach appshot", reason); pushToast(captureError(reason), "error");
      });
    });
    return () => { stopEvents(); stopShortcut(); };
  }, [api, t]);
  return null;
}
