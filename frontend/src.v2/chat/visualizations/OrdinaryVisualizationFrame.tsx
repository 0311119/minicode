import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "../../lib/codex-source-icons";
import { VisualizationFrameController, type VisualizationFrameOptions } from "./visualization-controller";
import { VisualizationConfirmationController } from "./visualization-confirmation";
import { placeVisualizationFullscreen } from "./visualization-fullscreen";
import type { OrdinaryVisualizationFrameRecord, OrdinaryVisualizationRegistry } from "./visualization-registry";
import { VisualizationRepairController } from "./visualization-repair";
import { visualizationLoadingHeight, visualizationPaintGutter } from "./visualization-layout";
import { VisualizationConfirmationDialog } from "./VisualizationConfirmationDialog";
import { VisualizationFullscreenPreview } from "./VisualizationFullscreenPreview";
import { VisualizationLoading } from "./VisualizationLoading";
import { VisualizationExpandIcon } from "./VisualizationSourceIcons";

const subscribeWithoutExternalLinkDialog = () => () => {};
const externalLinkDialogAbsent = () => false;

export function canReloadVisualizationFailure(failure: unknown) {
  return failure == null
    || (failure as Error).name === "VisualizationRendererStopped"
    || (failure as Error).name === "TimeoutError";
}

/** EvBl's unavailable/loaded key keeps document replacement separate from anchor moves. */
export function OrdinaryVisualizationFrame({ record, registry, isActive }: {
  record: OrdinaryVisualizationFrameRecord; registry: OrdinaryVisualizationRegistry; isActive: boolean;
}) {
  return record.fragment === null ? <UnavailableVisualizationFrame record={record} isActive={isActive} />
    : <LoadedVisualizationFrame record={record} registry={registry} isActive={isActive} />;
}

function LoadedVisualizationFrame({ record, registry, isActive }: {
  record: OrdinaryVisualizationFrameRecord; registry: OrdinaryVisualizationRegistry; isActive: boolean;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<VisualizationFrameController | null>(null);
  const latest = useRef(record);
  const active = useRef(isActive);
  useLayoutEffect(() => { latest.current = record; }, [record]);
  useLayoutEffect(() => { active.current = isActive; return () => { active.current = false; }; }, [isActive]);
  useLayoutEffect(() => {
    const current = latest.current;
    const cached = registry.getHeight(current.heightCacheKey);
    const same = cached?.fragmentData.deref()?.contents === current.fragment;
    const instance = new VisualizationFrameController({ ...current, fragment: current.fragment!,
      stateIdentity: current.stateIdentity!, isActive: active.current,
      onInlineHeightCached: (height, width) => registry.setHeight(current.sandboxId, current.fragmentData!, height, width) },
    current.sandboxId, same && cached !== null ? { fragment: current.fragment!, height: cached.height, width: cached.width } : undefined);
    outer.current!.appendChild(instance.container);
    setController(instance);
    void instance.start();
    return () => instance.dispose();
  }, [registry, record.sandboxId]);
  return <div ref={outer} className="mc-visualization-frame" style={{ ...record.presentation.chromeVariables,
    height: (record.loadingHeight ?? visualizationLoadingHeight) + visualizationPaintGutter } as CSSProperties}>
    {controller !== null ? <MountedVisualizationFrame record={record} registry={registry} isActive={isActive}
      controller={controller} outer={outer} /> : null}
  </div>;
}

function MountedVisualizationFrame({ record, registry, isActive, controller, outer }: {
  record: OrdinaryVisualizationFrameRecord; registry: OrdinaryVisualizationRegistry; isActive: boolean;
  controller: VisualizationFrameController; outer: RefObject<HTMLDivElement>;
}) {
  const latest = useRef(record);
  useLayoutEffect(() => { latest.current = record; }, [record]);
  const options = useMemo<VisualizationFrameOptions>(() => ({ ...record, fragment: record.fragment!,
    stateIdentity: record.stateIdentity!, isActive, onInlineHeightCached: (height, width) => {
      registry.setHeight(record.sandboxId, record.fragmentData!, height, width);
    } }), [record, registry, isActive]);
  const frame = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const confirmation = useSyncExternalStore(controller.confirmation.subscribe, controller.confirmation.getSnapshot,
    controller.confirmation.getSnapshot);
  const externalLinkDialog = record.presentation.externalLinkDialog;
  const externalLinkOpen = useSyncExternalStore(externalLinkDialog?.subscribe ?? subscribeWithoutExternalLinkDialog,
    externalLinkDialog?.getSnapshot ?? externalLinkDialogAbsent, externalLinkDialog?.getSnapshot ?? externalLinkDialogAbsent);
  const actions = useRef<HTMLDivElement>(null);
  const [placeholder, setPlaceholder] = useState<HTMLDivElement | null>(null);
  const [actionHover, setActionHover] = useState(false);
  const [actionFocus, setActionFocus] = useState(false);
  const fullscreen = frame.displayMode === "fullscreen";
  const repair = useMemo(() => new VisualizationRepairController({ confirmation: controller.confirmation,
    signal: () => controller.lifetime.signal, prompt: (file, error) => latest.current.presentation.labels.fixPrompt(file, error),
    sender: () => latest.current.presentation.sendRepair, sent: controller.dismissErrorIf,
    diagnostic: (operation, error) => latest.current.diagnostic(operation, error) }), [controller]);
  useLayoutEffect(() => controller.update(options), [controller, options]);
  useLayoutEffect(() => {
    outer.current!.style.height = `${frame.height + visualizationPaintGutter}px`;
  }, [outer, record, frame.height]);
  useLayoutEffect(() => {
    if (!fullscreen || confirmation !== null || externalLinkOpen || placeholder === null || !placeholder.isConnected) return;
    return placeVisualizationFullscreen(controller.container, placeholder);
  }, [controller, fullscreen, confirmation, externalLinkOpen, placeholder]);
  useLayoutEffect(() => {
    controller.container.dataset.fullscreen = String(fullscreen);
  }, [controller, fullscreen]);
  const canRepair = record.allowInteractions && !record.isStreaming && isActive && record.presentation.sendRepair !== null;
  const visible = frame.hovering || frame.touch || actionHover || actionFocus;
  const style = record.presentation.chromeVariables as CSSProperties;
  return <>
      {frame.ready && record.variant === "inline" ? <div ref={actions} hidden={!isActive || fullscreen}
        className="mc-visualization-content-bounds" data-visualization-content-bounds="true">
        {controller.canExpand ? <div className="mc-visualization-inline-actions" data-visible={visible} data-block-actions="true"
          onPointerEnter={() => setActionHover(true)} onPointerLeave={() => setActionHover(false)}
          onFocusCapture={() => setActionFocus(true)} onBlurCapture={event => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setActionFocus(false);
          }}>
          <button type="button" className="mc-visualization-expand" aria-label={record.presentation.labels.expand}
            title={record.presentation.labels.expand} aria-haspopup="dialog" aria-expanded={fullscreen}
            onPointerDown={event => event.stopPropagation()}
            onClick={() => controller.setDisplayMode("fullscreen")}><VisualizationExpandIcon /></button>
        </div> : null}
      </div> : null}
    {createPortal(<>
      {frame.status === "pending" ? <VisualizationLoading variant={record.variant} theme={record.theme}
        labels={record.presentation.labels} overlay /> : null}
      {frame.error != null ? <VisualizationError record={record} failure={frame.error}
        onDismiss={() => controller.dismissErrorIf(frame.error)}
        onReload={canReloadVisualizationFailure(frame.error) ? controller.reload : undefined}
        onFix={canRepair ? () => { void repair.request(frame.error as Error, record.file); } : undefined} /> : null}
    </>, controller.container)}
    {fullscreen ? <VisualizationFullscreenPreview height={(frame.fullscreenHeight ?? frame.height) + visualizationPaintGutter}
      windowZoom={record.windowZoom} labels={record.presentation.labels} style={style}
      windowChrome={record.presentation.windowChrome}
      suspended={confirmation !== null || externalLinkOpen} onPlaceholder={setPlaceholder}
      onOpenFocus={controller.focus} onCloseFocus={() => {
        actions.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.focus();
      }} onClose={() => controller.setDisplayMode("inline")} /> : null}
    <VisualizationConfirmationDialog controller={controller.confirmation} windowZoom={record.windowZoom}
      labels={record.presentation.labels} style={style} promptCodec={record.presentation.promptCodec} />
  </>;
}

function UnavailableVisualizationFrame({ record, isActive }: { record: OrdinaryVisualizationFrameRecord; isActive: boolean }) {
  const latest = useRef(record);
  const reported = useRef(false);
  useLayoutEffect(() => { latest.current = record; }, [record]);
  const readFailure = useMemo(
    () => record.readError ?? Error("Inline visualization file exceeds the 5 MB limit"),
    [record.readError],
  );
  const [failure, setFailure] = useState<unknown>(readFailure);
  useLayoutEffect(() => {
    setFailure(readFailure);
    reported.current = false;
  }, [readFailure]);
  const [confirmation] = useState(() => new VisualizationConfirmationController());
  const lifetime = useRef<AbortController | null>(null);
  const [repair] = useState(() => new VisualizationRepairController({ confirmation, signal: () => lifetime.current!.signal,
    prompt: (file, error) => latest.current.presentation.labels.fixPrompt(file, error),
    sender: () => latest.current.presentation.sendRepair,
    sent: error => setFailure((current: unknown) => current === error ? null : current),
    diagnostic: (operation, error) => latest.current.diagnostic(operation, error) }));
  useEffect(() => {
    if (isActive && failure !== null && !reported.current) {
      reported.current = true; record.diagnostic("visualization_source.failed", failure);
    }
  }, [record, failure, isActive]);
  useLayoutEffect(() => {
    const scope = new AbortController();
    lifetime.current = scope;
    return () => { scope.abort(); confirmation.cancel(); };
  }, [confirmation]);
  useLayoutEffect(() => { if (!isActive) confirmation.cancel(); }, [confirmation, isActive]);
  const canRepair = record.allowInteractions && !record.isStreaming && isActive && record.presentation.sendRepair !== null;
  const onReload = record.readError != null ? record.onRetryRead : undefined;
  const style = record.presentation.chromeVariables as CSSProperties;
  return <>
    <div className="mc-visualization-frame" style={{ ...style, height: (record.loadingHeight ?? visualizationLoadingHeight) + visualizationPaintGutter }}>
      <div className="mc-visualization-document" role="group">
        {failure !== null ? <VisualizationError record={record} failure={failure} onDismiss={() => setFailure(null)}
          onReload={onReload}
          onFix={canRepair ? () => { void repair.request(failure as Error, record.file); } : undefined} /> : null}
      </div>
    </div>
    <VisualizationConfirmationDialog controller={confirmation} windowZoom={record.windowZoom}
      labels={record.presentation.labels} style={style} promptCodec={record.presentation.promptCodec} />
  </>;
}

function VisualizationError({ record, failure: _failure, onDismiss, onReload, onFix }: {
  record: OrdinaryVisualizationFrameRecord; failure: unknown; onDismiss: () => void;
  onReload?: () => void; onFix?: () => void;
}) {
  return <div className="mc-visualization-error-bounds"><div className="mc-visualization-error-alert" role="alert">
    <div className="mc-visualization-error-row"><div className="mc-visualization-error-content">
      <div className="mc-visualization-error-text">{record.presentation.labels.error}</div>
    </div><button type="button" className="mc-visualization-error-close" aria-label={record.presentation.labels.close}
      onClick={onDismiss}><X size={16} /></button></div>
    {onReload !== undefined || onFix !== undefined ? <div className="mc-visualization-error-actions"><button type="button"
      className="mc-visualization-error-action" onClick={onReload ?? onFix}>
      {onReload !== undefined ? record.presentation.labels.reload : record.presentation.labels.fix}
    </button></div> : null}
  </div></div>;
}
