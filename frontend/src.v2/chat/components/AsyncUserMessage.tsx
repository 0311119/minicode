import { useState } from "react";
import type { TextContentBlock, UserInputQuestionDraft } from "../../stores/types";
import { useAppStore } from "../../stores";
import { promptDraftKey } from "../../stores/prompt-drafts";
import { sendChatMessage } from "../sendChatMessage";
import { useI18n } from "../../i18n";
import "./AsyncUserMessage.css";

export function AsyncUserMessage({ message, conversationId, turnId, readOnly }: { message: TextContentBlock; conversationId: string; turnId?: string; readOnly: boolean }) {
  const { t } = useI18n();
  const questions = message.questions ?? [];
  const draftRequest = { requestId: message.itemId!, conversationId, inputOwner: { turnId, messageId: message.itemId } };
  const savedDraft = useAppStore(state => state.promptDrafts[promptDraftKey(draftRequest)]?.userInputDraft);
  const questionIds = questions.map((_, index) => JSON.stringify(["request_user_input_async", message.itemId, index]));
  const questionDrafts = questions.map((question, index) => savedDraft?.answers[questionIds[index]]
    ?? { selectedOptionId: question.options?.[0] ?? null, freeformText: "" });
  const values = questionDrafts.map(draft => draft.selectedOptionId ?? draft.freeformText);
  const updateQuestion = (index: number, patch: Partial<UserInputQuestionDraft["answers"][string]>) => {
    useAppStore.getState().updatePromptDraft(draftRequest, { userInputDraft: {
      questionIndex: index,
      answers: { ...savedDraft?.answers, [questionIds[index]]: { ...questionDrafts[index], ...patch } },
    } });
  };
  const ownerKey = promptDraftKey(draftRequest);
  const [submittingOwner, setSubmittingOwner] = useState<string | null>(null);
  const pending = useAppStore(state => state.getVisibleMessages(conversationId).some(item => item.role === "user"
    && item.asyncRequestId === message.itemId && item.deliveryStatus === "sending"));
  const sending = submittingOwner === ownerKey || pending;
  const answered = useAppStore(state => state.getVisibleMessages(conversationId).some(item => item.role === "user"
    && item.asyncRequestId === message.itemId && (item.deliveryStatus === "sent" || item.deliveryStatus === undefined)));
  const submit = async () => {
    setSubmittingOwner(ownerKey);
    try {
      const content = questions.map((question, index) => `${question.title}\n${values[index]}`).join("\n\n");
      await sendChatMessage({ conversationId, displayContent: content, backendContent: content,
        asyncRequestId: message.itemId, allowWhileStreaming: true, busyBehavior: "steer", expectedTurnId: turnId ?? null, awaitAdmission: true });
    } finally { setSubmittingOwner(current => current === ownerKey ? null : current); }
  };
  if (!questions.length) return <div className="async-user-message">{message.content}</div>;
  return <form className="async-user-message" onSubmit={event => { event.preventDefault(); void submit(); }}>
    {questions.map((question, index) => <fieldset key={questionIds[index]} disabled={readOnly || answered || sending}>
      <legend>{question.title}</legend>
      {question.options?.map((option, optionIndex) => <label key={optionIndex} className="async-user-option">
        <input type="radio" name={questionIds[index]} checked={questionDrafts[index].selectedOptionId === option}
          onChange={() => updateQuestion(index, { selectedOptionId: option })} />
        {option}
      </label>)}
      {question.options && <label className="async-user-option"><input type="radio" name={questionIds[index]} checked={questionDrafts[index].selectedOptionId === null}
        onChange={() => updateQuestion(index, { selectedOptionId: null })} />{t("其他")}</label>}
      {questionDrafts[index].selectedOptionId === null && <textarea aria-label={question.title} value={questionDrafts[index].freeformText} rows={2}
        onChange={event => updateQuestion(index, { freeformText: event.target.value })} />}
    </fieldset>)}
    {!readOnly && <button type="submit" disabled={answered || sending || values.some(value => !value.trim())}>{answered ? t("已回答") : sending ? t("发送中…") : t("发送回答")}</button>}
  </form>;
}
