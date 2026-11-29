import { useRef, useState } from "react";
import { RichComposerEditor } from "../../composer/RichComposerEditor";
import type { ComposerSelection } from "../../composer/inputSelection";
import type { RichComposerDocument } from "../../composer/rich-composer-document";
import { useI18n } from "../../i18n";
import { pushToast } from "../../overlays/ToastContainer";
import { useAppStore } from "../../stores";
import { useUserMessageEditPending } from "../editUserMessage";
import type { LocalUserMessageFormat } from "../localUserMessageFormats";
import "./user-message-editor.css";

export type UserMessageEditDraft = {
  message: string;
  format: LocalUserMessageFormat;
  selection?: ComposerSelection;
  document?: RichComposerDocument;
};

export function UserMessageEditor({ draft, conversationId, messageId, workspaceRoot, allowEmptyMessage, onDraftChange, onCancel, onSubmit }: {
  draft: UserMessageEditDraft;
  conversationId: string;
  messageId: string;
  workspaceRoot?: string;
  allowEmptyMessage: boolean;
  onDraftChange(draft: UserMessageEditDraft): void;
  onCancel(): void;
  onSubmit(draft: UserMessageEditDraft): Promise<void>;
}) {
  const { t } = useI18n();
  const draftsReady = useAppStore(state => state.composerDraftsReady);
  const sendShortcut = useAppStore(state => state.sendShortcut);
  const [submitting, setSubmitting] = useState(false);
  const pendingRemounted = useUserMessageEditPending(conversationId, messageId);
  const isSubmitting = submitting || pendingRemounted;
  const composing = useRef(false);
  const submit = async () => {
    if (isSubmitting || !draftsReady || (!draft.message.trim() && !allowEmptyMessage)) return;
    setSubmitting(true);
    try {
      await onSubmit(draft);
    } catch (error) {
      pushToast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setSubmitting(false);
    }
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || composing.current || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (!event.repeat) onCancel();
      return;
    }
    const modifier = event.metaKey || event.ctrlKey;
    if (event.key === "Enter" && !event.shiftKey && !event.altKey
      && (modifier || sendShortcut === "enter" || (sendShortcut === "cmdIfMultiline" && !draft.message.includes("\n")))) {
      event.preventDefault();
      if (!event.repeat) void submit();
    }
  };
  return <div className="user-cell-editor-shell">
    <form className="user-cell-editor" data-user-message-edit onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="user-cell-editor-input" data-codex-escape-boundary>
        <RichComposerEditor value={draft.message} document={draft.document} disabled={!draftsReady}
          conversationId={conversationId} workspaceRoot={workspaceRoot}
          placeholder={t("编辑消息")} ariaLabel={t("编辑消息")}
          enterBehavior={sendShortcut === "mod-enter" ? "cmdAlways" : sendShortcut} plainTextMode={draft.format === "plain"}
          initialSelection={draft.selection ?? { start: draft.message.length, end: draft.message.length }} initialFocus
          onFocusChange={() => {}}
          onChange={(message, selection, document) => onDraftChange({ ...draft, message, selection, document })}
          onSelectionChange={(message, selection) => onDraftChange({ ...draft, message, selection })}
          onKeyDown={keyDown} onPaste={() => {}} onDrop={() => {}}
          onCompositionChange={value => { composing.current = value; }} />
      </div>
      <div className="user-cell-editor-actions">
        <button type="button" className="user-cell-editor-button user-cell-editor-cancel" disabled={isSubmitting}
          onClick={() => { if (!isSubmitting) onCancel(); }}>{t("取消")}</button>
        <button type="submit" className="user-cell-editor-button user-cell-editor-send" aria-busy={isSubmitting || undefined}
          disabled={isSubmitting || !draftsReady || (!draft.message.trim() && !allowEmptyMessage)}>
          {isSubmitting ? <EditorSpinner /> : null}{t("发送")}
        </button>
      </div>
    </form>
  </div>;
}

function EditorSpinner() {
  return <svg className="user-cell-editor-spinner" width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path opacity=".3" d="M18 12C18 8.68629 15.3137 6 12 6C8.68629 6 6 8.68629 6 12C6 15.3137 8.68629 18 12 18C15.3137 18 18 15.3137 18 12ZM20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12C4 7.58172 7.58172 4 12 4C16.4183 4 20 7.58172 20 12Z" fill="currentColor" />
    <path d="M12 4C16.4183 4 20 7.58172 20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12H6C6 15.3137 8.68629 18 12 18C15.3137 18 18 15.3137 18 12C18 8.68629 15.3137 6 12 6V4Z" fill="currentColor" />
  </svg>;
}
