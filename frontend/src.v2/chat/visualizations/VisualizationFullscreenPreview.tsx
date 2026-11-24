import { useLayoutEffect, useRef, type CSSProperties } from "react";
import type { VisualizationLabels } from "./visualization-labels";
import type { VisualizationWindowChrome } from "./visualization-presentation";
import { VisualizationPortal } from "./VisualizationPortal";
import { VisualizationPreviewCloseIcon } from "./VisualizationSourceIcons";
import { retainImagePreviewContext } from "../../lib/image-preview-zoom";

/** qZc9 → JwGC classic/nonmodal preview: no animation, download or zoom branch. */
export function VisualizationFullscreenPreview({ height, windowZoom, windowChrome, labels, style, suspended,
  onPlaceholder, onOpenFocus, onCloseFocus, onClose }: {
  height: number;
  windowZoom: number;
  windowChrome: VisualizationWindowChrome;
  labels: VisualizationLabels;
  style: CSSProperties;
  suspended: boolean;
  onPlaceholder: (node: HTMLDivElement | null) => void;
  onOpenFocus: () => void;
  onCloseFocus: () => void;
  onClose: () => void;
}) {
  const latest = useRef({ suspended, onOpenFocus, onCloseFocus, onClose });
  latest.current = { suspended, onOpenFocus, onCloseFocus, onClose };
  useLayoutEffect(() => {
    const releasePreviewContext = retainImagePreviewContext();
    latest.current.onOpenFocus();
    const escape = (event: KeyboardEvent) => {
      if (latest.current.suspended || event.key !== "Escape" || event.defaultPrevented) return;
      if (event.composedPath()[0] instanceof HTMLInputElement) { event.preventDefault(); return; }
      event.stopPropagation();
      latest.current.onClose();
    };
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("keydown", escape); releasePreviewContext(); latest.current.onCloseFocus(); };
  }, []);
  return <VisualizationPortal windowZoom={windowZoom} style={style}>
    <div role="dialog" aria-modal="false" aria-label={labels.preview} className="mc-visualization-preview"
      onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}
      onAuxClick={event => event.stopPropagation()}>
      <div className="mc-visualization-preview-window" data-platform={windowChrome.platform}
        data-right-window-controls={windowChrome.rightWindowControls ? "true" : undefined}
        data-compact-window={windowChrome.compactWindow ? "true" : undefined} onPointerDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}>
        <div className="mc-visualization-preview-actions"><button type="button" aria-label={labels.closePreview}
          className="mc-visualization-preview-close" onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }}
          onClick={event => { event.stopPropagation(); onClose(); }}>
          <VisualizationPreviewCloseIcon className="mc-visualization-preview-close-icon" />
        </button></div>
        <div className="mc-visualization-preview-scroll" onPointerDown={event => {
          if (event.target === event.currentTarget) onClose();
        }}>
          <div className="mc-visualization-preview-card"><div ref={onPlaceholder}
            className="mc-visualization-preview-placeholder" style={{ height }}>
            <div className="mc-visualization-preview-content-bounds" data-visualization-content-bounds="true" />
          </div></div>
        </div>
        <div className="mc-visualization-preview-footer" />
      </div>
    </div>
  </VisualizationPortal>;
}
