import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useImagePreviewI18n } from "./image-preview-i18n";
import { isImeComposingEvent } from "../../hooks/useFocusTrap";
import { CloseIcon, TrashIcon } from "./image-preview-icons";
import type { ImageCommentEntry } from "./image-preview-composer-bridge";

export interface ImageCommentLayerProps {
  active: boolean;
  comments: ImageCommentEntry[];
  disabled?: boolean;
  onAddComment: (entry: ImageCommentEntry) => void;
  onUpdateComment: (id: string, text: string) => void;
  onDeleteComment: (id: string) => void;
}

interface DraftPin {
  x: number;
  y: number;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

function createCommentId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `img-comment-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ImageCommentLayer({
  active,
  comments,
  disabled = false,
  onAddComment,
  onUpdateComment,
  onDeleteComment,
}: ImageCommentLayerProps) {
  const { t: tr } = useImagePreviewI18n();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);

  const [hoverPin, setHoverPin] = useState<DraftPin | null>(null);
  const [draftPin, setDraftPin] = useState<DraftPin | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [inputValue, setInputValue] = useState("");
  const [surfaceSize, setSurfaceSize] = useState<{ width: number; height: number }>({
    width: 600,
    height: 400,
  });

  useEffect(() => {
    if (!active) {
      isComposingRef.current = false;
      setHoverPin(null);
      setDraftPin(null);
      setEditingId(null);
      setInputValue("");
    }
  }, [active]);

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const updateSize = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSurfaceSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (draftPin || editingId) {
      queueMicrotask(() => {
        inputRef.current?.focus();
      });
    }
  }, [draftPin, editingId]);

  const activePin = useMemo(() => {
    if (draftPin) {
      return { kind: "draft" as const, id: "__draft__", x: draftPin.x, y: draftPin.y };
    }
    if (editingId) {
      const target = comments.find((entry) => entry.id === editingId);
      if (target) {
        return { kind: "edit" as const, id: target.id, x: target.x, y: target.y };
      }
    }
    return null;
  }, [comments, draftPin, editingId]);

  const popoverPlacement = useMemo(() => {
    if (!activePin) return null;
    const pinPxX = activePin.x * surfaceSize.width;
    const pinPxY = activePin.y * surfaceSize.height;
    const openLeft = pinPxX > surfaceSize.width - 260 && pinPxX > 260;
    const openAbove = pinPxY > surfaceSize.height - 110 && pinPxY > 110;
    return {
      horizontalClass: openLeft ? "is-left" : "is-right",
      verticalClass: openAbove ? "is-above" : "is-below",
    };
  }, [activePin, surfaceSize.height, surfaceSize.width]);

  if (!active && comments.length === 0) return null;

  const commitDraftOrEdit = () => {
    isComposingRef.current = false;
    const trimmed = inputValue.trim();
    if (draftPin) {
      if (trimmed) {
        onAddComment({
          id: createCommentId(),
          x: draftPin.x,
          y: draftPin.y,
          text: trimmed,
        });
      }
      setDraftPin(null);
      setInputValue("");
      return;
    }
    if (editingId) {
      if (trimmed) {
        onUpdateComment(editingId, trimmed);
      } else {
        onDeleteComment(editingId);
      }
      setEditingId(null);
      setInputValue("");
    }
  };

  const cancelDraftOrEdit = () => {
    isComposingRef.current = false;
    setDraftPin(null);
    setEditingId(null);
    setInputValue("");
  };

  const handleSurfaceClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!active || disabled) return;
    event.stopPropagation();
    if (draftPin || editingId) {
      cancelDraftOrEdit();
      return;
    }
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const x = clampUnit((event.clientX - rect.left) / rect.width);
    const y = clampUnit((event.clientY - rect.top) / rect.height);
    setEditingId(null);
    setDraftPin({ x, y });
    setInputValue("");
    setHoverPin(null);
  };

  const handleMouseMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!active || disabled || draftPin || editingId) {
      if (hoverPin) setHoverPin(null);
      return;
    }
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    setHoverPin({
      x: clampUnit((event.clientX - rect.left) / rect.width),
      y: clampUnit((event.clientY - rect.top) / rect.height),
    });
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const composing = isComposingRef.current || isImeComposingEvent(event);
    if (event.key === "Enter") {
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      if (composing) {
        return;
      }
      event.preventDefault();
      commitDraftOrEdit();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      if (composing) {
        return;
      }
      event.preventDefault();
      cancelDraftOrEdit();
    }
  };

  return (
    <div
      ref={rootRef}
      className={`mc-image-comment-layer${active ? " is-active" : ""}`}
      data-image-comment-layer=""
      onMouseMove={handleMouseMove}
      onMouseLeave={() => setHoverPin(null)}
      onClick={handleSurfaceClick}
      onPointerDown={(event) => {
        if (active) event.stopPropagation();
      }}
    >
      {hoverPin && active && !draftPin && !editingId && (
        <span
          className="mc-image-comment-pin mc-image-comment-pin-hover"
          aria-hidden="true"
          style={{ left: `${hoverPin.x * 100}%`, top: `${hoverPin.y * 100}%` }}
        >
          +
        </span>
      )}

      {comments.map((entry, index) => {
        const isEditing = editingId === entry.id;
        return (
          <div
            key={entry.id}
            className="mc-image-comment-anchor"
            style={{ left: `${entry.x * 100}%`, top: `${entry.y * 100}%` }}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className={`mc-image-comment-pin${isEditing ? " is-selected" : ""}`}
              aria-label={tr("评论 {v0}: {v1}", { v0: String(index + 1), v1: entry.text })}
              title={entry.text}
              onClick={(event) => {
                event.stopPropagation();
                if (!active || disabled) return;
                setDraftPin(null);
                if (isEditing) {
                  cancelDraftOrEdit();
                } else {
                  setEditingId(entry.id);
                  setInputValue(entry.text);
                }
              }}
            >
              <span>{index + 1}</span>
            </button>

            {isEditing && popoverPlacement && (
              <div
                className={`mc-image-comment-popover ${popoverPlacement.horizontalClass} ${popoverPlacement.verticalClass}`}
                data-theme="dark"
                role="dialog"
                aria-label={tr("编辑评论")}
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <input
                  ref={inputRef}
                  type="text"
                  className="mc-image-comment-input"
                  value={inputValue}
                  placeholder={tr("添加评论…")}
                  onChange={(event) => setInputValue(event.target.value)}
                  onCompositionStart={() => {
                    isComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false;
                  }}
                  onKeyDown={handleInputKeyDown}
                />
                <div className="mc-image-comment-popover-actions">
                  <button
                    type="button"
                    className="mc-image-comment-icon-btn is-danger"
                    aria-label={tr("删除评论")}
                    title={tr("删除评论")}
                    onClick={() => {
                      onDeleteComment(entry.id);
                      cancelDraftOrEdit();
                    }}
                  >
                    <TrashIcon size={14} aria-hidden="true" />
                  </button>
                  <div className="mc-image-comment-popover-spacer" />
                  <button
                    type="button"
                    className="mc-image-comment-action-btn"
                    onClick={cancelDraftOrEdit}
                  >
                    {tr("取消")}
                  </button>
                  <button
                    type="button"
                    className="mc-image-comment-action-btn is-primary"
                    onClick={commitDraftOrEdit}
                  >
                    {tr("保存")}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {draftPin && popoverPlacement && (
        <div
          className="mc-image-comment-anchor"
          style={{ left: `${draftPin.x * 100}%`, top: `${draftPin.y * 100}%` }}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span className="mc-image-comment-pin is-selected" aria-hidden="true">
            {comments.length + 1}
          </span>
          <div
            className={`mc-image-comment-popover ${popoverPlacement.horizontalClass} ${popoverPlacement.verticalClass}`}
            data-theme="dark"
            role="dialog"
            aria-label={tr("添加评论")}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <input
              ref={inputRef}
              type="text"
              className="mc-image-comment-input"
              value={inputValue}
              placeholder={tr("添加评论…")}
              onChange={(event) => setInputValue(event.target.value)}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              onKeyDown={handleInputKeyDown}
            />
            <div className="mc-image-comment-popover-actions">
              <button
                type="button"
                className="mc-image-comment-icon-btn"
                aria-label={tr("取消")}
                onClick={cancelDraftOrEdit}
              >
                <CloseIcon size={14} aria-hidden="true" />
              </button>
              <div className="mc-image-comment-popover-spacer" />
              <button
                type="button"
                className="mc-image-comment-action-btn is-primary"
                disabled={!inputValue.trim()}
                onClick={commitDraftOrEdit}
              >
                {tr("添加")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
