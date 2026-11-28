import { useCallback, useEffect, useRef, useState } from "react";
import type { AsyncUserQuestion, TextContentBlock, UserInputQuestionDraft } from "../../stores/types";
import { useAppStore } from "../../stores";
import { promptDraftKey } from "../../stores/prompt-drafts";
import { isImeComposingEvent } from "../../hooks/useFocusTrap";
import { sendChatMessage } from "../sendChatMessage";
import { useI18n } from "../../i18n";
import "./AsyncUserMessage.css";

const CHOICE_CONFIRM_DELAY_MS = 180;

type QuestionAnswerEntry = UserInputQuestionDraft["answers"][string];

function defaultQuestionDraft(question: AsyncUserQuestion): QuestionAnswerEntry {
  return {
    selectedOptionId: question.options?.length ? "" : null,
    freeformText: "",
  };
}

function questionAnswerValue(draft: QuestionAnswerEntry): string {
  return (draft.selectedOptionId === null ? draft.freeformText : draft.selectedOptionId).trim();
}

function isOwningTurnStillStreaming(
  state: ReturnType<typeof useAppStore.getState>,
  conversationId: string,
  turnId?: string,
): boolean {
  const normalizedTurnId = turnId?.trim() || "";
  if (!normalizedTurnId) return false;
  const assistantMessages = state.getVisibleMessages(conversationId)
    .filter(item => item.role === "assistant" && item.turnId === normalizedTurnId);
  if (assistantMessages.length > 0) {
    return assistantMessages.some(item => Boolean(item.isStreaming));
  }
  return true;
}

export function AsyncUserMessage({
  message,
  conversationId,
  turnId,
  readOnly,
  turnActive = true,
}: {
  message: TextContentBlock;
  conversationId: string;
  turnId?: string;
  readOnly: boolean;
  turnActive?: boolean;
}) {
  const { t } = useI18n();
  const questions = message.questions ?? [];
  const itemId = message.itemId ?? "";
  const draftRequest = {
    requestId: itemId,
    conversationId,
    inputOwner: { turnId, messageId: itemId },
  };
  const ownerKey = promptDraftKey(draftRequest);
  const savedDraft = useAppStore(state => state.promptDrafts[ownerKey]?.userInputDraft);
  const storeTurnActive = useAppStore(state => isOwningTurnStillStreaming(state, conversationId, turnId));
  const pending = useAppStore(state => state.getVisibleMessages(conversationId).some(item => item.role === "user"
    && item.asyncRequestId === itemId && item.deliveryStatus === "sending"));
  const answered = useAppStore(state => state.getVisibleMessages(conversationId).some(item => item.role === "user"
    && item.asyncRequestId === itemId && (item.deliveryStatus === "sent" || item.deliveryStatus === undefined)));

  const [submittingOwner, setSubmittingOwner] = useState<string | null>(null);
  const [advancingChoice, setAdvancingChoice] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const freeformInputRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);
  const ownerKeyRef = useRef(ownerKey);
  const turnActiveRef = useRef(turnActive);
  const readOnlyRef = useRef(readOnly);
  const submittingOwnerRef = useRef<string | null>(null);

  ownerKeyRef.current = ownerKey;
  turnActiveRef.current = turnActive;
  readOnlyRef.current = readOnly;

  const canAnswer = Boolean(turnId?.trim()) && turnActive && storeTurnActive && !readOnly;
  const sending = submittingOwner === ownerKey || pending;
  const busy = sending || advancingChoice !== null;
  const controlsDisabled = readOnly || answered || busy || !canAnswer;

  const cancelPendingAdvance = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setAdvancingChoice(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelPendingAdvance();
    };
  }, [cancelPendingAdvance]);

  useEffect(() => {
    cancelPendingAdvance();
  }, [ownerKey, cancelPendingAdvance]);

  useEffect(() => {
    if (!canAnswer || answered || readOnly) {
      cancelPendingAdvance();
    }
  }, [canAnswer, answered, readOnly, cancelPendingAdvance]);

  const canContinueSubmission = useCallback((expectedOwnerKey = ownerKeyRef.current) => {
    if (!mountedRef.current || ownerKeyRef.current !== expectedOwnerKey) return false;
    if (!turnActiveRef.current || readOnlyRef.current) return false;
    const state = useAppStore.getState();
    if (!isOwningTurnStillStreaming(state, conversationId, turnId)) return false;
    const related = state.getVisibleMessages(conversationId).filter(
      item => item.role === "user" && item.asyncRequestId === itemId,
    );
    const alreadyAdmitted = related.some(
      item => item.deliveryStatus === "sent" || item.deliveryStatus === undefined,
    );
    return !alreadyAdmitted;
  }, [conversationId, itemId, turnId]);

  if (!questions.length) return <div className="async-user-message">{message.content}</div>;
  if (!answered && !canAnswer) return null;

  const questionIds = questions.map((_, index) => JSON.stringify(["request_user_input_async", itemId, index]));
  const questionDrafts = questions.map((question, index) => savedDraft?.answers[questionIds[index]]
    ?? defaultQuestionDraft(question));
  const activeIndex = Math.max(0, Math.min(questions.length - 1, savedDraft?.questionIndex ?? 0));
  const activeQuestion = questions[activeIndex];
  const activeQuestionId = questionIds[activeIndex];
  const currentDraft = questionDrafts[activeIndex];
  const hasOptions = Boolean(activeQuestion.options && activeQuestion.options.length > 0);
  const isLastQuestion = activeIndex === questions.length - 1;
  const currentAnswer = questionAnswerValue(currentDraft);
  const hasAnyAnswer = questionDrafts.some(draft => questionAnswerValue(draft).length > 0);

  const saveDraft = (nextQuestionIndex: number, nextAnswers: UserInputQuestionDraft["answers"]) => {
    useAppStore.getState().updatePromptDraft(draftRequest, {
      userInputDraft: {
        questionIndex: nextQuestionIndex,
        answers: nextAnswers,
      },
    });
  };

  const updateCurrentQuestion = (patch: Partial<QuestionAnswerEntry>) => {
    const nextAnswers: UserInputQuestionDraft["answers"] = {
      ...savedDraft?.answers,
      [activeQuestionId]: { ...currentDraft, ...patch },
    };
    saveDraft(activeIndex, nextAnswers);
    return nextAnswers;
  };

  const goToQuestion = (nextIndex: number) => {
    cancelPendingAdvance();
    const clampedIndex = Math.max(0, Math.min(questions.length - 1, nextIndex));
    saveDraft(clampedIndex, savedDraft?.answers ?? {});
  };

  const submitAnswers = async (
    answersToSubmit: UserInputQuestionDraft["answers"],
    capturedOwnerKey = ownerKey,
  ) => {
    const alreadySending = useAppStore.getState().getVisibleMessages(conversationId).some(
      item => item.role === "user" && item.asyncRequestId === itemId && item.deliveryStatus === "sending",
    );
    if (!canContinueSubmission(capturedOwnerKey) || submittingOwnerRef.current !== null || alreadySending) return;
    const content = questions
      .map((question, index) => {
        const entry = answersToSubmit[questionIds[index]] ?? defaultQuestionDraft(question);
        const answer = questionAnswerValue(entry);
        return answer ? `${question.title}\n${answer}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
    if (!content) return;

    submittingOwnerRef.current = capturedOwnerKey;
    setSubmittingOwner(capturedOwnerKey);
    try {
      await sendChatMessage({
        conversationId,
        displayContent: content,
        backendContent: content,
        asyncRequestId: itemId,
        allowWhileStreaming: true,
        busyBehavior: "steer",
        expectedTurnId: turnId ?? null,
        awaitAdmission: true,
        active: () => canContinueSubmission(capturedOwnerKey),
      });
    } finally {
      if (submittingOwnerRef.current === capturedOwnerKey) submittingOwnerRef.current = null;
      setSubmittingOwner(current => current === capturedOwnerKey ? null : current);
    }
  };

  const advanceOrSubmit = (
    answersMap: UserInputQuestionDraft["answers"] = savedDraft?.answers ?? {},
    capturedIndex = activeIndex,
    capturedOwnerKey = ownerKey,
  ) => {
    if (!canContinueSubmission(capturedOwnerKey)) return;
    if (capturedIndex < questions.length - 1) {
      saveDraft(capturedIndex + 1, answersMap);
      return;
    }
    void submitAnswers(answersMap, capturedOwnerKey);
  };

  const selectOption = (option: string) => {
    if (timerRef.current !== null || busy || answered || !canAnswer) return;
    const nextAnswers = updateCurrentQuestion({ selectedOptionId: option });
    const capturedOwnerKey = ownerKey;
    const capturedIndex = activeIndex;
    setAdvancingChoice(option);
    // Keep the clicked option highlighted for 180 ms before advancing or sending.
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setAdvancingChoice(null);
      const latestAnswers = useAppStore.getState().promptDrafts[capturedOwnerKey]?.userInputDraft?.answers ?? nextAnswers;
      advanceOrSubmit(latestAnswers, capturedIndex, capturedOwnerKey);
    }, CHOICE_CONFIRM_DELAY_MS);
  };

  const selectOther = () => {
    if (busy || answered || !canAnswer) return;
    cancelPendingAdvance();
    updateCurrentQuestion({ selectedOptionId: null });
    queueMicrotask(() => {
      freeformInputRef.current?.focus({ preventScroll: true });
    });
  };

  const handleConfirmStep = () => {
    if (busy || answered || !canAnswer) return;
    if (isLastQuestion) {
      if (!hasAnyAnswer) return;
      void submitAnswers(savedDraft?.answers ?? {}, ownerKey);
      return;
    }
    if (!currentAnswer) return;
    advanceOrSubmit(savedDraft?.answers ?? {}, activeIndex, ownerKey);
  };

  return (
    <form
      className="async-user-message"
      onSubmit={(event) => {
        event.preventDefault();
        handleConfirmStep();
      }}
    >
      <fieldset disabled={readOnly || answered || sending || !canAnswer}>
        <div className="async-user-header">
          <legend>{activeQuestion.title}</legend>
          {questions.length > 1 && (
            <div className="async-user-navigation">
              <button
                type="button"
                aria-label={t("上一题")}
                title={t("上一题")}
                disabled={controlsDisabled || activeIndex === 0}
                onClick={() => goToQuestion(activeIndex - 1)}
              >
                ‹
              </button>
              <span className="async-user-progress">
                {t("第 {v0} 题，共 {v1} 题", { v0: activeIndex + 1, v1: questions.length })}
              </span>
              <button
                type="button"
                aria-label={t("下一题")}
                title={t("下一题")}
                disabled={controlsDisabled || isLastQuestion}
                onClick={() => goToQuestion(activeIndex + 1)}
              >
                ›
              </button>
            </div>
          )}
        </div>
        {hasOptions && (
          <div className="async-user-options" role="radiogroup" aria-label={activeQuestion.title}>
            {activeQuestion.options?.map((option, optionIndex) => {
              const checked = currentDraft.selectedOptionId === option;
              const advancing = advancingChoice === option;
              return (
                <button
                  key={optionIndex}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-advancing={advancing || undefined}
                  disabled={controlsDisabled}
                  className="async-user-option"
                  onClick={() => selectOption(option)}
                >
                  <span className="async-user-option-indicator" aria-hidden="true" />
                  <span>{option}</span>
                </button>
              );
            })}
            <button
              type="button"
              role="radio"
              aria-checked={currentDraft.selectedOptionId === null}
              disabled={controlsDisabled}
              className="async-user-option"
              onClick={selectOther}
            >
              <span className="async-user-option-indicator" aria-hidden="true" />
              <span>{t("其他")}</span>
            </button>
          </div>
        )}
        {currentDraft.selectedOptionId === null && (
          <textarea
            ref={freeformInputRef}
            aria-label={activeQuestion.title}
            value={currentDraft.freeformText}
            rows={2}
            disabled={readOnly || answered || sending || !canAnswer}
            onChange={(event) => updateCurrentQuestion({ selectedOptionId: null, freeformText: event.target.value })}
            onKeyDown={(event) => {
              if (isImeComposingEvent(event) || event.defaultPrevented) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                handleConfirmStep();
              }
            }}
          />
        )}
      </fieldset>
      {!readOnly && (
        <button
          type="submit"
          className="async-user-submit"
          disabled={answered || busy || (isLastQuestion ? !hasAnyAnswer : !currentAnswer)}
        >
          {answered
            ? t("已回答")
            : sending
              ? t("发送中…")
              : isLastQuestion
                ? t("发送回答")
                : t("下一步")}
        </button>
      )}
    </form>
  );
}
