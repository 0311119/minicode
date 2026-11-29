import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useAppStore } from "../../stores";
import { useImagePreviewI18n } from "./image-preview-i18n";
import { isImeComposingEvent, useEscapeKey, useFocusTrap } from "../../hooks/useFocusTrap";
import { pushToast } from "../../overlays/ToastContainer";
import {
  ArrowShapeIcon,
  CheckIcon,
  CircleShapeIcon,
  CloseIcon,
  EraseIcon,
  LineShapeIcon,
  MarkupIcon,
  RectShapeIcon,
  RedoIcon,
  SelectToolIcon,
  ShapesToolIcon,
  TextToolIcon,
  UndoIcon,
} from "./image-preview-icons";
import {
  attachAnnotatedPngToComposer,
  captureImagePreviewOwner,
} from "./image-preview-composer-bridge";
import type { ImagePreviewItem } from "./image-preview-state";
import type { ImageDimensions } from "./image-preview-zoom-core";

export type MarkupToolKind = "select" | "pen" | "text" | "shape" | "eraser";
export type MarkupShapeKind = "rectangle" | "ellipse" | "line" | "arrow";

interface NormPoint {
  x: number;
  y: number;
}

type MarkupElement =
  | {
      id: string;
      type: "pen";
      points: NormPoint[];
      color: string;
      strokeWidth: number;
    }
  | {
      id: string;
      type: MarkupShapeKind;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      strokeWidth: number;
    }
  | {
      id: string;
      type: "text";
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize: number;
    };

export interface ImageMarkupEditorProps {
  item: ImagePreviewItem;
  imageElement: HTMLImageElement | null;
  naturalSize: ImageDimensions | null;
  toolbarPortalTarget: HTMLDivElement | null;
  onCancel: () => void;
  onSaved: () => void;
  registerRequestCancel?: (handler: (() => void) | null) => void;
}

const COLOR_PRESETS = [
  "#ef4444",
  "#f59e0b",
  "#22c55e",
  "#3b82f6",
  "#a855f7",
  "#ffffff",
  "#111827",
] as const;

const STROKE_WIDTHS = [3, 6, 10] as const;
const MAX_COMPOSITE_PIXELS = 2e7;
const MAX_COMPOSITE_BYTES = 20 * 1024 * 1024;

function normalizeMarkupText(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function nextId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `mk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function distancePointToSegment(p: NormPoint, a: NormPoint, b: NormPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function hitTestElement(el: MarkupElement, point: NormPoint): boolean {
  const threshold = 0.03;
  if (el.type === "pen") {
    if (el.points.length === 1) {
      return Math.hypot(point.x - el.points[0].x, point.y - el.points[0].y) <= threshold;
    }
    for (let i = 1; i < el.points.length; i += 1) {
      if (distancePointToSegment(point, el.points[i - 1], el.points[i]) <= threshold) return true;
    }
    return false;
  }
  if (el.type === "text") {
    const lines = normalizeMarkupText(el.text).split("\n");
    const maxLineLength = Math.max(1, ...lines.map((line) => line.length));
    const approxWidth = Math.max(0.08, Math.min(0.6, maxLineLength * 0.018));
    const lineSpan = 0.045;
    const topY = Math.max(0, el.y - lineSpan);
    const bottomY = Math.min(1, topY + Math.max(1, lines.length) * lineSpan + 0.025);
    return (
      point.x >= el.x - 0.015
      && point.x <= el.x + approxWidth
      && point.y >= topY
      && point.y <= bottomY
    );
  }
  if (el.type === "line" || el.type === "arrow") {
    return distancePointToSegment(point, { x: el.x1, y: el.y1 }, { x: el.x2, y: el.y2 }) <= threshold;
  }
  const minX = Math.min(el.x1, el.x2) - threshold;
  const maxX = Math.max(el.x1, el.x2) + threshold;
  const minY = Math.min(el.y1, el.y2) - threshold;
  const maxY = Math.max(el.y1, el.y2) + threshold;
  return point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY;
}

function translateElement(el: MarkupElement, dx: number, dy: number): MarkupElement {
  if (el.type === "pen") {
    return {
      ...el,
      points: el.points.map((pt) => ({ x: clampUnit(pt.x + dx), y: clampUnit(pt.y + dy) })),
    };
  }
  if (el.type === "text") {
    return {
      ...el,
      x: clampUnit(el.x + dx),
      y: clampUnit(el.y + dy),
    };
  }
  return {
    ...el,
    x1: clampUnit(el.x1 + dx),
    y1: clampUnit(el.y1 + dy),
    x2: clampUnit(el.x2 + dx),
    y2: clampUnit(el.y2 + dy),
  };
}

function drawElementOnCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  el: MarkupElement,
) {
  const scaleFactor = Math.max(width, height) / 900;
  ctx.save();
  ctx.strokeStyle = el.color;
  ctx.fillStyle = el.color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (el.type === "pen") {
    if (el.points.length === 0) {
      ctx.restore();
      return;
    }
    const lineWidth = Math.max(2, el.strokeWidth * scaleFactor);
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    if (el.points.length === 1) {
      ctx.arc(el.points[0].x * width, el.points[0].y * height, lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(el.points[0].x * width, el.points[0].y * height);
      for (let i = 1; i < el.points.length; i += 1) {
        ctx.lineTo(el.points[i].x * width, el.points[i].y * height);
      }
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (el.type === "text") {
    const lines = normalizeMarkupText(el.text).split("\n");
    const pxFontSize = Math.max(16, Math.round(el.fontSize * scaleFactor));
    const lineHeight = Math.round(pxFontSize * 1.25);
    ctx.font = `600 ${pxFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = "top";
    ctx.lineWidth = Math.max(2, pxFontSize * 0.14);
    ctx.strokeStyle = el.color.toLowerCase() === "#111827" ? "rgba(255,255,255,0.8)" : "rgba(0,0,0,0.6)";
    const startX = el.x * width;
    const startY = Math.max(
      0,
      Math.min(Math.max(0, height - lines.length * lineHeight), el.y * height - pxFontSize),
    );
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line) continue;
      const lineY = startY + index * lineHeight;
      ctx.strokeText(line, startX, lineY);
      ctx.fillStyle = el.color;
      ctx.fillText(line, startX, lineY);
    }
    ctx.restore();
    return;
  }

  const x1 = el.x1 * width;
  const y1 = el.y1 * height;
  const x2 = el.x2 * width;
  const y2 = el.y2 * height;
  const lineWidth = Math.max(2, el.strokeWidth * scaleFactor);
  ctx.lineWidth = lineWidth;

  if (el.type === "rectangle") {
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (el.type === "ellipse") {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(1, Math.abs(x2 - x1) / 2);
    const ry = Math.max(1, Math.abs(y2 - y1) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (el.type === "line") {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  } else if (el.type === "arrow") {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(12, lineWidth * 3.2);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
  }

  ctx.restore();
}

async function loadDrawableSourceImage(
  src: string,
  existingElement: HTMLImageElement | null,
): Promise<HTMLImageElement | null> {
  if (!src) return existingElement;
  if (src.startsWith("data:") || src.startsWith("blob:") || src.startsWith("/")) {
    if (existingElement && existingElement.complete && existingElement.naturalWidth > 0) {
      return existingElement;
    }
  }
  return await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(existingElement);
    img.src = src;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export function ImageMarkupEditor({
  item,
  imageElement,
  naturalSize,
  toolbarPortalTarget,
  onCancel,
  onSaved,
  registerRequestCancel,
}: ImageMarkupEditorProps) {
  const { t: tr } = useImagePreviewI18n();
  const reducedMotion = useAppStore((state) => state.reducedMotion);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const shapesBtnRef = useRef<HTMLButtonElement | null>(null);
  const shapesMenuRef = useRef<HTMLDivElement | null>(null);
  const saveAbortRef = useRef<AbortController | null>(null);
  const isTextComposingRef = useRef(false);
  const committedTextDraftIdRef = useRef<string | null>(null);
  const confirmingDiscardRef = useRef(false);

  const [tool, setTool] = useState<MarkupToolKind>("pen");
  const [shapeKind, setShapeKind] = useState<MarkupShapeKind>("rectangle");
  const [shapesOpen, setShapesOpen] = useState(false);
  const [shapesMenuPos, setShapesMenuPos] = useState<{ left: number; bottom: number }>({
    left: 0,
    bottom: 0,
  });
  const [color, setColor] = useState<string>(COLOR_PRESETS[0]);
  const [strokeWidth, setStrokeWidth] = useState<number>(STROKE_WIDTHS[1]);

  const [elements, setElements] = useState<MarkupElement[]>([]);
  const elementsRef = useRef<MarkupElement[]>(elements);
  elementsRef.current = elements;
  const [redoStack, setRedoStack] = useState<MarkupElement[][]>([]);
  const [undoHistory, setUndoHistory] = useState<MarkupElement[][]>([]);
  const [draftElement, setDraftElement] = useState<MarkupElement | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<{ id: string; x: number; y: number; value: string } | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  confirmingDiscardRef.current = confirmingDiscard;
  const [saving, setSaving] = useState(false);

  const dragSessionRef = useRef<
    | { kind: "pen"; pointerId: number; element: Extract<MarkupElement, { type: "pen" }> }
    | { kind: "shape"; pointerId: number; element: Extract<MarkupElement, { type: MarkupShapeKind }> }
    | {
        kind: "move";
        pointerId: number;
        targetId: string;
        lastPoint: NormPoint;
        moved: boolean;
        initialElements: MarkupElement[];
        initialSelectedId: string | null;
      }
    | {
        kind: "erase";
        pointerId: number;
        changed: boolean;
        initialElements: MarkupElement[];
        initialSelectedId: string | null;
      }
    | null
  >(null);

  useEffect(() => {
    return () => {
      saveAbortRef.current?.abort();
      saveAbortRef.current = null;
    };
  }, [item.id, item.src]);

  const commitElements = useCallback((nextElements: MarkupElement[]) => {
    elementsRef.current = nextElements;
    setElements(nextElements);
  }, []);

  const pushCommit = useCallback(
    (nextElements: MarkupElement[], prevSnapshot?: MarkupElement[]) => {
      setUndoHistory((hist) => [...hist, prevSnapshot ?? elementsRef.current]);
      setRedoStack([]);
      commitElements(nextElements);
    },
    [commitElements],
  );

  const handleUndo = useCallback(() => {
    setUndoHistory((hist) => {
      if (hist.length === 0) return hist;
      const previous = hist[hist.length - 1];
      setRedoStack((redoPrev) => [...redoPrev, elementsRef.current]);
      commitElements(previous);
      setSelectedId(null);
      return hist.slice(0, -1);
    });
  }, [commitElements]);

  const handleRedo = useCallback(() => {
    setRedoStack((redoPrev) => {
      if (redoPrev.length === 0) return redoPrev;
      const restored = redoPrev[redoPrev.length - 1];
      setUndoHistory((hist) => [...hist, elementsRef.current]);
      commitElements(restored);
      setSelectedId(null);
      return redoPrev.slice(0, -1);
    });
  }, [commitElements]);

  useEffect(() => {
    if (textDraft?.id) {
      queueMicrotask(() => textInputRef.current?.focus());
    }
  }, [textDraft?.id]);

  useEffect(() => {
    if (!shapesOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (shapesMenuRef.current?.contains(target) || shapesBtnRef.current?.contains(target)) return;
      setShapesOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [shapesOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (textDraft || confirmingDiscard || saving) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        handleRedo();
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        event.preventDefault();
        pushCommit(elementsRef.current.filter((itemEl) => itemEl.id !== selectedId));
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmingDiscard, handleRedo, handleUndo, pushCommit, saving, selectedId, textDraft]);

  const toNormPoint = (event: ReactPointerEvent<SVGSVGElement>): NormPoint | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clampUnit((event.clientX - rect.left) / rect.width),
      y: clampUnit((event.clientY - rect.top) / rect.height),
    };
  };

  const commitTextDraft = useCallback(
    (options?: { focusCanvas?: boolean }): MarkupElement | null => {
      if (!textDraft || committedTextDraftIdRef.current === textDraft.id) {
        return null;
      }
      committedTextDraftIdRef.current = textDraft.id;
      isTextComposingRef.current = false;
      const normalized = normalizeMarkupText(textDraft.value);
      let created: MarkupElement | null = null;
      if (normalized.trim().length > 0) {
        created = {
          id: nextId(),
          type: "text",
          x: textDraft.x,
          y: textDraft.y,
          text: normalized.trim(),
          color,
          fontSize: 22 + strokeWidth * 2,
        };
        pushCommit([...elementsRef.current, created]);
        setSelectedId(created.id);
      }
      setTextDraft(null);
      if (options?.focusCanvas) {
        svgRef.current?.focus({ preventScroll: true });
      }
      return created;
    },
    [color, pushCommit, strokeWidth, textDraft],
  );

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!event.isPrimary || event.button !== 0 || saving || confirmingDiscard) return;
    event.preventDefault();
    event.stopPropagation();

    if (textDraft) {
      commitTextDraft();
      return;
    }

    const pt = toNormPoint(event);
    if (!pt) return;

    if (tool === "text") {
      const draftId = nextId();
      committedTextDraftIdRef.current = null;
      isTextComposingRef.current = false;
      setTextDraft({ id: draftId, x: pt.x, y: pt.y, value: "" });
      return;
    }

    if (tool === "select") {
      const hit = [...elementsRef.current].reverse().find((el) => hitTestElement(el, pt));
      if (!hit) {
        setSelectedId(null);
        return;
      }
      const prevSelectedId = selectedId;
      setSelectedId(hit.id);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      dragSessionRef.current = {
        kind: "move",
        pointerId: event.pointerId,
        targetId: hit.id,
        lastPoint: pt,
        moved: false,
        initialElements: elementsRef.current,
        initialSelectedId: prevSelectedId,
      };
      return;
    }

    if (tool === "eraser") {
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const snapshot = elementsRef.current;
      const filtered = snapshot.filter((el) => !hitTestElement(el, pt));
      const changed = filtered.length !== snapshot.length;
      dragSessionRef.current = {
        kind: "erase",
        pointerId: event.pointerId,
        changed,
        initialElements: snapshot,
        initialSelectedId: selectedId,
      };
      if (changed) commitElements(filtered);
      return;
    }

    if (tool === "pen") {
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const draft: Extract<MarkupElement, { type: "pen" }> = {
        id: nextId(),
        type: "pen",
        points: [pt],
        color,
        strokeWidth,
      };
      dragSessionRef.current = { kind: "pen", pointerId: event.pointerId, element: draft };
      setDraftElement(draft);
      return;
    }

    if (tool === "shape") {
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const draft: Extract<MarkupElement, { type: MarkupShapeKind }> = {
        id: nextId(),
        type: shapeKind,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        color,
        strokeWidth,
      };
      dragSessionRef.current = { kind: "shape", pointerId: event.pointerId, element: draft };
      setDraftElement(draft);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const pt = toNormPoint(event);
    if (!pt) return;

    if (active.kind === "pen") {
      const updated = { ...active.element, points: [...active.element.points, pt] };
      active.element = updated;
      setDraftElement(updated);
    } else if (active.kind === "shape") {
      const updated = { ...active.element, x2: pt.x, y2: pt.y };
      active.element = updated;
      setDraftElement(updated);
    } else if (active.kind === "move") {
      const dx = pt.x - active.lastPoint.x;
      const dy = pt.y - active.lastPoint.y;
      active.lastPoint = pt;
      if (dx !== 0 || dy !== 0) {
        active.moved = true;
      }
      setElements((prev) => {
        const next = prev.map((el) => (el.id === active.targetId ? translateElement(el, dx, dy) : el));
        elementsRef.current = next;
        return next;
      });
    } else if (active.kind === "erase") {
      setElements((prev) => {
        const next = prev.filter((el) => !hitTestElement(el, pt));
        if (next.length !== prev.length) active.changed = true;
        elementsRef.current = next;
        return next;
      });
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    dragSessionRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (active.kind === "pen") {
      setDraftElement(null);
      pushCommit([...elementsRef.current, active.element]);
      setSelectedId(null);
    } else if (active.kind === "shape") {
      setDraftElement(null);
      const moved = Math.hypot(active.element.x2 - active.element.x1, active.element.y2 - active.element.y1);
      if (moved > 0.004) {
        pushCommit([...elementsRef.current, active.element]);
        setSelectedId(active.element.id);
      }
    } else if (active.kind === "move") {
      if (active.moved) {
        setUndoHistory((hist) => [...hist, active.initialElements]);
        setRedoStack([]);
      }
    } else if (active.kind === "erase" && active.changed) {
      setUndoHistory((hist) => [...hist, active.initialElements]);
      setRedoStack([]);
    }
  };

  const handlePointerCancel = (event: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    dragSessionRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (active.kind === "pen" || active.kind === "shape") {
      setDraftElement(null);
    } else if (active.kind === "move" || active.kind === "erase") {
      commitElements(active.initialElements);
      setSelectedId(active.initialSelectedId);
    }
  };

  const handleTextKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const composing = isTextComposingRef.current || isImeComposingEvent(event);
    if (event.key === "Enter") {
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      if (composing) {
        return;
      }
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        commitTextDraft({ focusCanvas: true });
      }
      return;
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      if (composing) {
        return;
      }
      event.preventDefault();
      commitTextDraft({ focusCanvas: true });
    }
  };

  const isDirty = (
    elements.length > 0
    || Boolean(textDraft?.value.trim())
    || Boolean(draftElement)
    || Boolean(dragSessionRef.current)
  );

  const requestCancel = useCallback(() => {
    if (saving || saveAbortRef.current) return;
    if (shapesOpen) setShapesOpen(false);
    if (!isDirty) {
      onCancel();
      return;
    }
    confirmingDiscardRef.current = true;
    setConfirmingDiscard(true);
  }, [isDirty, onCancel, saving, shapesOpen]);

  useEffect(() => {
    if (!registerRequestCancel) return;
    registerRequestCancel(requestCancel);
    return () => registerRequestCancel(null);
  }, [registerRequestCancel, requestCancel]);

  const handleKeepEditing = useCallback(() => {
    confirmingDiscardRef.current = false;
    setConfirmingDiscard(false);
    if (textDraft) {
      queueMicrotask(() => {
        textInputRef.current?.focus({ preventScroll: true });
      });
    }
  }, [textDraft]);

  const handleConfirmDiscard = useCallback(() => {
    confirmingDiscardRef.current = false;
    setConfirmingDiscard(false);
    onCancel();
  }, [onCancel]);

  const discardDialogRef = useFocusTrap(confirmingDiscard);
  useEscapeKey(handleKeepEditing, confirmingDiscard, discardDialogRef);

  const handleSave = async () => {
    if (saving || saveAbortRef.current) return;
    const committedPending = textDraft ? commitTextDraft() : null;
    const baseElements = elementsRef.current;
    const exportElements = committedPending && !baseElements.some((el) => el.id === committedPending.id)
      ? [...baseElements, committedPending]
      : baseElements;
    const capturedOwner = captureImagePreviewOwner(item);
    const controller = new AbortController();
    saveAbortRef.current = controller;
    setSaving(true);
    try {
      const drawable = await loadDrawableSourceImage(item.src, imageElement);
      if (controller.signal.aborted) return;
      const rawWidth = drawable?.naturalWidth || naturalSize?.width || 1024;
      const rawHeight = drawable?.naturalHeight || naturalSize?.height || 1024;
      const totalPixels = rawWidth * rawHeight;
      const scale = totalPixels > MAX_COMPOSITE_PIXELS ? Math.sqrt(MAX_COMPOSITE_PIXELS / totalPixels) : 1;
      const width = Math.max(1, Math.round(rawWidth * scale));
      const height = Math.max(1, Math.round(rawHeight * scale));

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable");

      if (drawable) {
        ctx.drawImage(drawable, 0, 0, width, height);
      }
      for (const el of exportElements) {
        drawElementOnCanvas(ctx, width, height, el);
      }

      let blob = await canvasToBlob(canvas, "image/png");
      if (blob && blob.size > MAX_COMPOSITE_BYTES) {
        blob = await canvasToBlob(canvas, "image/jpeg", 0.92);
      }
      if (controller.signal.aborted) return;
      if (!blob) throw new Error("Unable to export annotated image");

      const attached = attachAnnotatedPngToComposer(blob, item, "", {
        owner: capturedOwner,
        signal: controller.signal,
      });
      if (controller.signal.aborted || !attached) return;
      onSaved();
    } catch (error) {
      if (!controller.signal.aborted) {
        pushToast(
          error instanceof Error ? error.message : tr("导出标注图片失败。"),
          "error",
          3000,
        );
      }
    } finally {
      if (saveAbortRef.current === controller) {
        saveAbortRef.current = null;
      }
      if (!controller.signal.aborted) {
        setSaving(false);
      }
    }
  };

  const renderedElements = useMemo(
    () => (draftElement ? [...elements, draftElement] : elements),
    [draftElement, elements],
  );

  const ShapeActiveIcon = shapeKind === "ellipse"
    ? CircleShapeIcon
    : shapeKind === "line"
      ? LineShapeIcon
      : shapeKind === "arrow"
        ? ArrowShapeIcon
        : ShapesToolIcon;

  const controls = (
    <div className="mc-image-preview-subbar mc-image-markup-subbar" data-image-markup-subbar="">
      <button
        type="button"
        className={`mc-image-preview-tool-btn mc-image-preview-tool-btn-icon${tool === "select" ? " is-active" : ""}`}
        aria-label={tr("选择")}
        title={tr("选择")}
        onClick={() => setTool("select")}
      >
        <SelectToolIcon size={16} aria-hidden="true" />
      </button>

      <button
        type="button"
        className={`mc-image-preview-tool-btn mc-image-preview-tool-btn-icon${tool === "pen" ? " is-active" : ""}`}
        aria-label={tr("画笔")}
        title={tr("画笔")}
        onClick={() => setTool("pen")}
      >
        <MarkupIcon size={17} aria-hidden="true" />
      </button>

      <button
        type="button"
        className={`mc-image-preview-tool-btn mc-image-preview-tool-btn-icon${tool === "text" ? " is-active" : ""}`}
        aria-label={tr("文字")}
        title={tr("文字")}
        onClick={() => setTool("text")}
      >
        <TextToolIcon size={16} aria-hidden="true" />
      </button>

      <button
        ref={shapesBtnRef}
        type="button"
        className={`mc-image-preview-tool-btn mc-image-preview-tool-btn-icon${tool === "shape" ? " is-active" : ""}`}
        aria-label={tr("形状")}
        title={tr("形状")}
        aria-haspopup="menu"
        aria-expanded={shapesOpen}
        onClick={() => {
          setTool("shape");
          if (!shapesOpen && shapesBtnRef.current) {
            const rect = shapesBtnRef.current.getBoundingClientRect();
            setShapesMenuPos({
              left: rect.left + rect.width / 2,
              bottom: window.innerHeight - rect.top + 8,
            });
          }
          setShapesOpen((prev) => !prev);
        }}
      >
        <ShapeActiveIcon size={17} aria-hidden="true" />
      </button>

      <button
        type="button"
        className={`mc-image-preview-tool-btn mc-image-preview-tool-btn-icon${tool === "eraser" ? " is-active" : ""}`}
        aria-label={tr("橡皮擦")}
        title={tr("橡皮擦")}
        onClick={() => setTool("eraser")}
      >
        <EraseIcon size={17} aria-hidden="true" />
      </button>

      <span className="mc-image-preview-subbar-divider" aria-hidden="true" />

      <div className="mc-image-markup-colors" role="group" aria-label={tr("颜色")}>
        {COLOR_PRESETS.map((swatch) => (
          <button
            key={swatch}
            type="button"
            data-markup-preserve-text-focus=""
            className={`mc-image-markup-swatch${color === swatch ? " is-selected" : ""}`}
            style={{ backgroundColor: swatch }}
            aria-label={swatch}
            aria-pressed={color === swatch}
            onClick={() => setColor(swatch)}
          />
        ))}
      </div>

      <span className="mc-image-preview-subbar-divider" aria-hidden="true" />

      <div className="mc-image-markup-strokes" role="group" aria-label={tr("线宽")}>
        {STROKE_WIDTHS.map((w) => (
          <button
            key={w}
            type="button"
            data-markup-preserve-text-focus=""
            className={`mc-image-markup-width-btn${strokeWidth === w ? " is-selected" : ""}`}
            aria-label={tr("线宽 {v0}", { v0: String(w) })}
            aria-pressed={strokeWidth === w}
            onClick={() => setStrokeWidth(w)}
          >
            <span
              className="mc-image-markup-width-dot"
              style={{ width: w + 2, height: w + 2 }}
            />
          </button>
        ))}
      </div>

      <span className="mc-image-preview-subbar-divider" aria-hidden="true" />

      <button
        type="button"
        className="mc-image-preview-tool-btn mc-image-preview-tool-btn-icon"
        disabled={undoHistory.length === 0}
        aria-label={tr("撤销")}
        onClick={handleUndo}
      >
        <UndoIcon size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="mc-image-preview-tool-btn mc-image-preview-tool-btn-icon"
        disabled={redoStack.length === 0}
        aria-label={tr("重做")}
        onClick={handleRedo}
      >
        <RedoIcon size={16} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="mc-image-preview-accent-btn"
        disabled={saving || (elements.length === 0 && !textDraft?.value.trim())}
        onClick={() => void handleSave()}
      >
        <CheckIcon size={15} aria-hidden="true" />
        <span>{saving ? tr("保存中…") : tr("完成")}</span>
      </button>

      <button
        type="button"
        data-markup-preserve-text-focus=""
        className="mc-image-preview-tool-btn mc-image-preview-tool-btn-icon"
        disabled={saving}
        aria-label={tr("取消")}
        onClick={requestCancel}
      >
        <CloseIcon size={16} aria-hidden="true" />
      </button>

      {shapesOpen && createPortal(
        <div
          ref={shapesMenuRef}
          className="mc-image-preview-menu mc-image-markup-shapes-menu"
          data-theme="dark"
          role="menu"
          aria-label={tr("选择形状")}
          style={{
            left: shapesMenuPos.left,
            bottom: shapesMenuPos.bottom,
            transform: "translateX(-50%)",
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {(
            [
              { kind: "rectangle", label: tr("矩形"), Icon: RectShapeIcon },
              { kind: "ellipse", label: tr("圆形"), Icon: CircleShapeIcon },
              { kind: "line", label: tr("直线"), Icon: LineShapeIcon },
              { kind: "arrow", label: tr("箭头"), Icon: ArrowShapeIcon },
            ] as const
          ).map(({ kind, label, Icon }) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              className={`mc-image-preview-menu-item${shapeKind === kind ? " is-selected" : ""}`}
              onClick={() => {
                setShapeKind(kind);
                setTool("shape");
                setShapesOpen(false);
              }}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );

  return (
    <div
      className="mc-image-markup-layer"
      data-image-markup-layer=""
      data-tool={tool}
      onClick={(event) => event.stopPropagation()}
    >
      <svg
        ref={svgRef}
        tabIndex={-1}
        role="application"
        aria-label={tr("标注画布")}
        className="mc-image-markup-svg"
        viewBox="0 0 1000 1000"
        preserveAspectRatio="none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
      >
        <defs>
          {COLOR_PRESETS.map((c) => (
            <marker
              key={c}
              id={`mc-mk-arrow-${c.replace("#", "")}`}
              markerWidth="6"
              markerHeight="6"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L6,3 L0,6 Z" fill={c} />
            </marker>
          ))}
        </defs>
        {renderedElements.map((el) => {
          const isSelected = selectedId === el.id;
          if (el.type === "pen") {
            const d = el.points
              .map((pt, idx) => `${idx === 0 ? "M" : "L"}${(pt.x * 1000).toFixed(2)},${(pt.y * 1000).toFixed(2)}`)
              .join(" ");
            return (
              <path
                key={el.id}
                d={d}
                fill="none"
                stroke={el.color}
                strokeWidth={el.strokeWidth * 1.4}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={isSelected ? 0.85 : 1}
              />
            );
          }
          if (el.type === "rectangle") {
            return (
              <rect
                key={el.id}
                x={Math.min(el.x1, el.x2) * 1000}
                y={Math.min(el.y1, el.y2) * 1000}
                width={Math.abs(el.x2 - el.x1) * 1000}
                height={Math.abs(el.y2 - el.y1) * 1000}
                fill="none"
                stroke={el.color}
                strokeWidth={el.strokeWidth * 1.4}
                strokeDasharray={isSelected ? "8 6" : undefined}
              />
            );
          }
          if (el.type === "ellipse") {
            return (
              <ellipse
                key={el.id}
                cx={((el.x1 + el.x2) / 2) * 1000}
                cy={((el.y1 + el.y2) / 2) * 1000}
                rx={(Math.abs(el.x2 - el.x1) / 2) * 1000}
                ry={(Math.abs(el.y2 - el.y1) / 2) * 1000}
                fill="none"
                stroke={el.color}
                strokeWidth={el.strokeWidth * 1.4}
                strokeDasharray={isSelected ? "8 6" : undefined}
              />
            );
          }
          if (el.type === "line" || el.type === "arrow") {
            return (
              <line
                key={el.id}
                x1={el.x1 * 1000}
                y1={el.y1 * 1000}
                x2={el.x2 * 1000}
                y2={el.y2 * 1000}
                stroke={el.color}
                strokeWidth={el.strokeWidth * 1.4}
                strokeLinecap="round"
                markerEnd={el.type === "arrow" ? `url(#mc-mk-arrow-${el.color.replace("#", "")})` : undefined}
              />
            );
          }
          return null;
        })}
      </svg>

      {renderedElements.map((el) => {
        if (el.type !== "text") return null;
        return (
          <div
            key={el.id}
            className={`mc-image-markup-text-node${selectedId === el.id ? " is-selected" : ""}`}
            style={{
              left: `${el.x * 100}%`,
              top: `${el.y * 100}%`,
              color: el.color,
              fontSize: Math.max(14, el.fontSize * 0.7),
            }}
          >
            {el.text}
          </div>
        );
      })}

      {textDraft && (
        <textarea
          ref={textInputRef}
          aria-multiline="true"
          wrap="soft"
          rows={Math.max(1, textDraft.value.split("\n").length)}
          className="mc-image-markup-text-input"
          style={{
            left: `${textDraft.x * 100}%`,
            top: `${textDraft.y * 100}%`,
            color,
          }}
          placeholder={tr("输入文字…")}
          value={textDraft.value}
          onChange={(event) => {
            const nextValue = normalizeMarkupText(event.target.value);
            setTextDraft((prev) => (prev ? { ...prev, value: nextValue } : prev));
          }}
          onCompositionStart={() => {
            isTextComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            isTextComposingRef.current = false;
          }}
          onKeyDown={handleTextKeyDown}
          onBlur={(event) => {
            if (confirmingDiscardRef.current) return;
            const nextFocus = event.relatedTarget as HTMLElement | null;
            if (nextFocus?.closest?.("[data-markup-preserve-text-focus]")) return;
            commitTextDraft();
          }}
          onPointerDown={(event) => event.stopPropagation()}
        />
      )}

      {toolbarPortalTarget && createPortal(controls, toolbarPortalTarget)}

      {confirmingDiscard && createPortal(
        <div
          className="mc-image-discard-backdrop"
          data-reduced-motion={reducedMotion ? "true" : "false"}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              event.stopPropagation();
              handleKeepEditing();
            }
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div
            ref={discardDialogRef}
            className="mc-image-discard-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mc-image-discard-title"
            aria-describedby="mc-image-discard-desc"
            tabIndex={-1}
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                handleKeepEditing();
              }}
            >
              <header className="mc-image-discard-header">
                <h2 id="mc-image-discard-title" className="mc-image-discard-title">
                  {tr("丢弃更改？")}
                </h2>
              </header>
              <div className="mc-image-discard-body">
                <p id="mc-image-discard-desc" className="mc-image-discard-desc">
                  {tr("你的更改将不会被保存")}
                </p>
                <div className="mc-image-discard-actions">
                  <button
                    type="submit"
                    autoFocus
                    className="mc-image-discard-btn is-primary"
                  >
                    {tr("继续编辑")}
                  </button>
                  <button
                    type="button"
                    className="mc-image-discard-btn is-danger"
                    onClick={handleConfirmDiscard}
                  >
                    {tr("丢弃更改")}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
