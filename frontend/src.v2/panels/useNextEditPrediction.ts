/**
 * Cross-line Next-Edit prediction state, Monaco decorations, and jump-apply flow.
 *
 * Supports multi-line edits or deletions away from the cursor, Tab acceptance
 * via atomic Monaco executeEdits (undo-safe), and continuous chained predictions.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { pushToast } from "../overlays/ToastContainer";
import { useI18n } from "../i18n";
import { requestNextEditPrediction, type NextEditPrediction } from "./editorInlineCompletion";

interface NextEditEditorLike {
  getModel?: () => {
    getValue?: () => string;
    getLineCount: () => number;
    getLineMaxColumn: (line: number) => number;
    isDisposed?: () => boolean;
  } | null;
  getPosition?: () => { lineNumber: number; column: number } | null;
  revealLineInCenter?: (line: number) => void;
  setPosition?: (pos: { lineNumber: number; column: number }) => void;
  focus?: () => void;
  executeEdits?: (
    source: string,
    edits: Array<{
      range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
      text: string;
      forceMoveMarkers?: boolean;
    }>,
  ) => void;
  createDecorationsCollection?: (decorations: unknown[]) => { set: (d: unknown[]) => void; clear: () => void };
}

export function buildNextEditAtomRange(
  model: NonNullable<ReturnType<NonNullable<NextEditEditorLike["getModel"]>>>,
  prediction: NextEditPrediction,
): {
  range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
  text: string;
} {
  const lineCount = Math.max(1, model.getLineCount());
  const startLine = Math.max(1, Math.min(lineCount, prediction.startLine));
  const endLine = Math.max(startLine, Math.min(lineCount, prediction.endLine));
  if (prediction.replacement === "") {
    if (endLine < lineCount) {
      return {
        range: { startLineNumber: startLine, startColumn: 1, endLineNumber: endLine + 1, endColumn: 1 },
        text: "",
      };
    }
    if (startLine > 1) {
      return {
        range: {
          startLineNumber: startLine - 1,
          startColumn: model.getLineMaxColumn(startLine - 1),
          endLineNumber: endLine,
          endColumn: model.getLineMaxColumn(endLine),
        },
        text: "",
      };
    }
  }
  return {
    range: {
      startLineNumber: startLine,
      startColumn: 1,
      endLineNumber: endLine,
      endColumn: model.getLineMaxColumn(endLine),
    },
    text: prediction.replacement,
  };
}

export function useNextEditPrediction({
  editorRef,
  path,
  content,
  readOnly,
  workingDirectory,
  editorEpoch,
  enabled,
}: {
  editorRef: { current: NextEditEditorLike | null };
  path: string | undefined;
  content: string | undefined;
  readOnly: boolean;
  workingDirectory: string;
  editorEpoch: number;
  enabled: boolean;
}) {
  const { t: tr } = useI18n();
  const [prediction, setPrediction] = useState<(NextEditPrediction & { originalText: string }) | null>(null);
  const [loading, setLoading] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const recentEditsRef = useRef<string[]>([]);
  const suppressClearOnApplyRef = useRef(false);
  const predictionPathRef = useRef<string | undefined>(undefined);

  const dismiss = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setLoading(false);
    setPrediction(null);
  }, []);

  useEffect(() => {
    recentEditsRef.current = [];
    dismiss();
  }, [path, workingDirectory, dismiss]);

  useEffect(() => {
    if (suppressClearOnApplyRef.current) {
      suppressClearOnApplyRef.current = false;
      return;
    }
    if (prediction) {
      setPrediction(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  const trigger = useCallback(async () => {
    if (!enabled || readOnly || !path || !workingDirectory) return;
    const editor = editorRef.current;
    const model = editor?.getModel?.();
    if (!editor || !model || model.isDisposed?.()) return;

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    predictionPathRef.current = path;
    setLoading(true);
    const pos = editor.getPosition?.() ?? { lineNumber: 1, column: 1 };
    try {
      const sourceText = model.getValue?.() ?? content ?? "";
      const res = await requestNextEditPrediction(
        workingDirectory,
        {
          path,
          content: sourceText,
          cursorLine: pos.lineNumber,
          cursorColumn: pos.column,
          recentEdits: recentEditsRef.current,
        },
        controller.signal,
      );
      if (controller.signal.aborted || predictionPathRef.current !== path) return;
      if (res.prediction) {
        const lines = sourceText.split(/\r?\n/);
        const originalText = lines
          .slice(Math.max(0, res.prediction.startLine - 1), res.prediction.endLine)
          .join("\n");
        setPrediction({ ...res.prediction, originalText });
        editor.revealLineInCenter?.(res.prediction.startLine);
      } else {
        setPrediction(null);
        pushToast(tr("暂无下一步编辑预测"), "info");
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        pushToast(error instanceof Error ? error.message : String(error), "error");
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setLoading(false);
      }
    }
  }, [enabled, readOnly, path, content, workingDirectory, editorRef, tr]);

  const accept = useCallback(() => {
    if (!prediction || readOnly) return;
    const editor = editorRef.current;
    const model = editor?.getModel?.();
    if (!editor || !model || model.isDisposed?.() || !editor.executeEdits) return;

    const editSpec = buildNextEditAtomRange(model, prediction);
    suppressClearOnApplyRef.current = true;
    editor.revealLineInCenter?.(editSpec.range.startLineNumber);
    editor.executeEdits("minicode-next-edit", [{ ...editSpec, forceMoveMarkers: true }]);
    editor.setPosition?.({ lineNumber: editSpec.range.startLineNumber, column: 1 });
    editor.focus?.();

    const summary = `L${prediction.startLine}-L${prediction.endLine}: ${prediction.reason || (prediction.replacement === "" ? "delete" : "edit")}`;
    recentEditsRef.current = [...recentEditsRef.current.slice(-2), summary];
    setPrediction(null);

    window.setTimeout(() => {
      if (predictionPathRef.current === path) {
        void trigger();
      }
    }, 350);
  }, [prediction, readOnly, editorRef, path, trigger]);

  useEffect(() => {
    const editor = editorRef.current;
    const create = editor?.createDecorationsCollection?.bind(editor);
    if (!editor || !create || !prediction) return;
    const isDelete = prediction.replacement === "";
    const collection = create([
      {
        range: {
          startLineNumber: prediction.startLine,
          startColumn: 1,
          endLineNumber: prediction.endLine,
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: isDelete ? "mc-next-edit-delete" : "mc-next-edit-replace",
          overviewRuler: {
            color: isDelete ? "var(--diff-del-text)" : "var(--accent-primary)",
            position: 4,
          },
          hoverMessage: {
            value: `${tr("下一步编辑预测")} (Tab): ${prediction.reason || (isDelete ? tr("删除行") : tr("跨行改写"))}`,
          },
        },
      },
    ]);
    return () => {
      collection.clear();
    };
  }, [editorRef, prediction, editorEpoch, tr]);

  return {
    prediction,
    loading,
    trigger,
    accept,
    dismiss,
  };
}
