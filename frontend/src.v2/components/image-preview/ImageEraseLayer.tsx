import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useImagePreviewI18n } from "./image-preview-i18n";
import { saveBlobFile } from "../../lib/save-blob";
import { pushToast } from "../../overlays/ToastContainer";
import { CloseIcon, DownloadIcon, RedoIcon, UndoIcon } from "./image-preview-icons";
import { dataUrlToBlob, suggestedImageFilename } from "./image-preview-composer-bridge";
import type { ImageEditingCapabilities, ImagePreviewItem } from "./image-preview-state";
import type { ImageDimensions } from "./image-preview-zoom-core";

interface MaskStroke {
  size: number;
  points: Array<{ x: number; y: number }>;
}

export interface ImageEraseLayerProps {
  item: ImagePreviewItem;
  naturalSize: ImageDimensions | null;
  capabilities: ImageEditingCapabilities;
  toolbarPortalTarget: HTMLDivElement | null;
  onCancel: () => void;
  onSubmitServerErase?: (maskDataUrl: string) => void;
}

const DEFAULT_BRUSH_SIZE = 70;
const MIN_BRUSH_SIZE = 5;
const MAX_BRUSH_SIZE = 130;

function drawStrokesOnContext(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes: readonly MaskStroke[],
  mode: "preview" | "mask",
) {
  ctx.clearRect(0, 0, width, height);
  if (mode === "mask") {
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    ctx.beginPath();
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      ctx.arc(p.x, p.y, stroke.size / 2, 0, Math.PI * 2);
      ctx.fillStyle = mode === "mask" ? "#ffffff" : "#ef4444";
      ctx.fill();
      continue;
    }
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let index = 1; index < stroke.points.length; index += 1) {
      ctx.lineTo(stroke.points[index].x, stroke.points[index].y);
    }
    ctx.strokeStyle = mode === "mask" ? "#ffffff" : "#ef4444";
    ctx.lineWidth = stroke.size;
    ctx.stroke();
  }
  ctx.restore();
}

export function buildEraseMaskPngDataUrl(
  naturalSize: ImageDimensions,
  strokes: readonly MaskStroke[],
): string | null {
  if (naturalSize.width <= 0 || naturalSize.height <= 0 || strokes.length === 0) return null;
  const offscreen = document.createElement("canvas");
  offscreen.width = naturalSize.width;
  offscreen.height = naturalSize.height;
  const ctx = offscreen.getContext("2d");
  if (!ctx) return null;
  drawStrokesOnContext(ctx, naturalSize.width, naturalSize.height, strokes, "mask");
  return offscreen.toDataURL("image/png");
}

export async function buildEraseMaskPngBlob(
  naturalSize: ImageDimensions,
  strokes: readonly MaskStroke[],
): Promise<Blob | null> {
  if (naturalSize.width <= 0 || naturalSize.height <= 0 || strokes.length === 0) return null;
  const offscreen = document.createElement("canvas");
  offscreen.width = naturalSize.width;
  offscreen.height = naturalSize.height;
  const ctx = offscreen.getContext("2d");
  if (!ctx) return null;
  drawStrokesOnContext(ctx, naturalSize.width, naturalSize.height, strokes, "mask");
  if (typeof offscreen.toBlob === "function") {
    const nativeBlob = await new Promise<Blob | null>((resolve) => {
      try {
        offscreen.toBlob((blob) => resolve(blob), "image/png");
      } catch {
        resolve(null);
      }
    });
    if (nativeBlob) return nativeBlob;
  }
  const maskUrl = offscreen.toDataURL("image/png");
  return maskUrl ? dataUrlToBlob(maskUrl) : null;
}

export function ImageEraseLayer({
  item,
  naturalSize,
  capabilities,
  toolbarPortalTarget,
  onCancel,
  onSubmitServerErase,
}: ImageEraseLayerProps) {
  const { t: tr } = useImagePreviewI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeStrokeRef = useRef<MaskStroke | null>(null);
  const pointerIdRef = useRef<number | null>(null);

  const [brushSize, setBrushSize] = useState(DEFAULT_BRUSH_SIZE);
  const [strokes, setStrokes] = useState<MaskStroke[]>([]);
  const [redoStack, setRedoStack] = useState<MaskStroke[]>([]);
  const [cursorCss, setCursorCss] = useState<{ x: number; y: number; diameter: number } | null>(null);

  const canvasWidth = naturalSize?.width ?? 1024;
  const canvasHeight = naturalSize?.height ?? 1024;

  const redrawPreview = useCallback(
    (strokeList: readonly MaskStroke[]) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      drawStrokesOnContext(ctx, canvasWidth, canvasHeight, strokeList, "preview");
    },
    [canvasHeight, canvasWidth],
  );

  useLayoutEffect(() => {
    const all = activeStrokeRef.current ? [...strokes, activeStrokeRef.current] : strokes;
    redrawPreview(all);
  }, [redrawPreview, strokes]);

  const handleUndo = useCallback(() => {
    setStrokes((prev) => {
      if (prev.length === 0) return prev;
      const removed = prev[prev.length - 1];
      setRedoStack((redoPrev) => [...redoPrev, removed]);
      return prev.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const restored = prev[prev.length - 1];
      setStrokes((strokePrev) => [...strokePrev, restored]);
      return prev.slice(0, -1);
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const lower = event.key.toLowerCase();
      if (lower === "z" && !event.shiftKey) {
        event.preventDefault();
        handleUndo();
      } else if ((lower === "z" && event.shiftKey) || lower === "y") {
        event.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleRedo, handleUndo]);

  const toCanvasPoint = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const scaleX = canvasWidth / rect.width;
    const scaleY = canvasHeight / rect.height;
    return {
      canvasPoint: {
        x: Math.max(0, Math.min(canvasWidth, (event.clientX - rect.left) * scaleX)),
        y: Math.max(0, Math.min(canvasHeight, (event.clientY - rect.top) * scaleY)),
      },
      cssX: event.clientX - rect.left,
      cssY: event.clientY - rect.top,
      cssDiameter: Math.max(4, brushSize / Math.max(scaleX, 0.01)),
      scaledBrushSize: Math.max(MIN_BRUSH_SIZE, brushSize * ((scaleX + scaleY) / 2)),
    };
  };

  const updateHoverCursor = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const mapped = toCanvasPoint(event);
    if (!mapped) {
      setCursorCss(null);
      return;
    }
    setCursorCss({
      x: mapped.cssX,
      y: mapped.cssY,
      diameter: Math.max(4, brushSize),
    });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const mapped = toCanvasPoint(event);
    if (!mapped) return;
    pointerIdRef.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const stroke: MaskStroke = {
      size: mapped.scaledBrushSize,
      points: [mapped.canvasPoint],
    };
    activeStrokeRef.current = stroke;
    redrawPreview([...strokes, stroke]);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    updateHoverCursor(event);
    const active = activeStrokeRef.current;
    if (!active || pointerIdRef.current !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const mapped = toCanvasPoint(event);
    if (!mapped) return;
    active.points.push(mapped.canvasPoint);
    redrawPreview([...strokes, active]);
  };

  const finishStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = activeStrokeRef.current;
    if (!active || pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    activeStrokeRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setRedoStack([]);
    setStrokes((prev) => [...prev, active]);
  };

  const cancelStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = activeStrokeRef.current;
    if (!active || pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    activeStrokeRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    redrawPreview(strokes);
  };

  const handleExportMask = async () => {
    if (!naturalSize || strokes.length === 0) return;
    try {
      const blob = await buildEraseMaskPngBlob(naturalSize, strokes);
      if (!blob) {
        pushToast(tr("导出擦除遮罩失败，请重试。"), "error", 3200);
        return;
      }
      const base = suggestedImageFilename(item).replace(/\.[^.]+$/, "") || "image";
      const saved = await saveBlobFile(blob, `${base}-mask.png`);
      if (saved) {
        pushToast(tr("已导出黑白擦除遮罩 PNG。"), "success", 2400);
      }
    } catch (error) {
      console.warn("Failed to export erase mask", error);
      pushToast(tr("导出擦除遮罩失败，请重试。"), "error", 3200);
    }
  };

  const handleServerSubmit = () => {
    if (!capabilities.serverEraseInpaint || !naturalSize || strokes.length === 0) return;
    const maskUrl = buildEraseMaskPngDataUrl(naturalSize, strokes);
    if (maskUrl) onSubmitServerErase?.(maskUrl);
  };

  const serverGateReason = tr("当前后端暂未提供服务端图片编辑端点");

  const updateBrushSize = useCallback((next: number) => {
    const clamped = Math.max(MIN_BRUSH_SIZE, Math.min(MAX_BRUSH_SIZE, Math.round(next)));
    if (clamped === brushSize) return;
    setCursorCss(null);
    setBrushSize(clamped);
  }, [brushSize]);

  const handleBrushKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    let delta: number | null = null;
    let absolute: number | null = null;
    if (event.key === "PageUp") {
      delta = 10;
    } else if (event.key === "PageDown") {
      delta = -10;
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      delta = event.shiftKey ? 10 : 1;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      delta = event.shiftKey ? -10 : -1;
    } else if (event.key === "Home") {
      absolute = MIN_BRUSH_SIZE;
    } else if (event.key === "End") {
      absolute = MAX_BRUSH_SIZE;
    }
    if (delta === null && absolute === null) return;
    event.preventDefault();
    event.stopPropagation();
    updateBrushSize(absolute !== null ? absolute : brushSize + delta!);
  };

  const controls = (
    <div className="mc-image-preview-subbar" data-image-erase-subbar="">
      <label className="mc-image-erase-slider-label">
        <span>{tr("画笔")}</span>
        <input
          type="range"
          min={MIN_BRUSH_SIZE}
          max={MAX_BRUSH_SIZE}
          step={1}
          value={brushSize}
          aria-label={tr("画笔大小")}
          onChange={(event) => updateBrushSize(Number(event.target.value))}
          onKeyDown={handleBrushKeyDown}
        />
        <span className="mc-image-erase-slider-val tabular-nums">{brushSize}</span>
      </label>

      <button
        type="button"
        className="mc-image-preview-tool-btn mc-image-preview-tool-btn-icon"
        disabled={strokes.length === 0}
        aria-label={tr("撤销")}
        title={tr("撤销")}
        onClick={handleUndo}
      >
        <UndoIcon size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="mc-image-preview-tool-btn mc-image-preview-tool-btn-icon"
        disabled={redoStack.length === 0}
        aria-label={tr("重做")}
        title={tr("重做")}
        onClick={handleRedo}
      >
        <RedoIcon size={16} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="mc-image-preview-tool-btn"
        disabled={strokes.length === 0 || !naturalSize}
        title={tr("导出黑白遮罩 PNG")}
        onClick={() => void handleExportMask()}
      >
        <DownloadIcon size={15} aria-hidden="true" />
        <span>{tr("导出遮罩")}</span>
      </button>

      <button
        type="button"
        className="mc-image-preview-accent-btn"
        disabled={!capabilities.serverEraseInpaint || strokes.length === 0}
        title={capabilities.serverEraseInpaint ? tr("应用擦除") : serverGateReason}
        onClick={handleServerSubmit}
      >
        <span>{tr("发送")}</span>
      </button>

      <button
        type="button"
        className="mc-image-preview-tool-btn mc-image-preview-tool-btn-icon"
        aria-label={tr("取消")}
        onClick={onCancel}
      >
        <CloseIcon size={16} aria-hidden="true" />
      </button>
    </div>
  );

  return (
    <div
      className="mc-image-erase-layer"
      data-image-erase-layer=""
      onClick={(event) => event.stopPropagation()}
    >
      <canvas
        ref={canvasRef}
        width={canvasWidth}
        height={canvasHeight}
        className="mc-image-erase-canvas"
        aria-label={tr("擦除遮罩画布")}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={cancelStroke}
        onLostPointerCapture={cancelStroke}
        onPointerLeave={() => setCursorCss(null)}
      />
      {cursorCss && (
        <span
          className="mc-image-erase-cursor"
          aria-hidden="true"
          style={{
            left: cursorCss.x,
            top: cursorCss.y,
            width: cursorCss.diameter,
            height: cursorCss.diameter,
          }}
        />
      )}
      {toolbarPortalTarget && createPortal(controls, toolbarPortalTarget)}
    </div>
  );
}
