import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import * as desktopRuntime from "../../desktop/runtime";
import type { FileOpenTargetId } from "../../desktop/runtime";
import { getWebSocket } from "../../hooks/useWebSocket";
import { useDesktopPreferences } from "../../hooks/useDesktopPreferences";
import { useDesktopPreferenceTargets } from "../../hooks/useDesktopPreferenceTargets";
import { useImagePreviewI18n } from "./image-preview-i18n";
import { copyText } from "../../lib/clipboard";
import { AppWindow, Copy, ExternalLink, Maximize2 } from "../../lib/icons";
import { preferredFileTargetForWorkspace } from "../../lib/open-preferred-target";
import { pushToast } from "../../overlays/ToastContainer";
import { useAppStore } from "../../stores";
import { FileOpenTargetIcon } from "../FileOpenTargetIcon";
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  DocumentIcon,
  DownloadIcon,
  ImageBadgeIcon,
  OpenInSidePanelIcon,
} from "./image-preview-icons";
import {
  convertImageBlobToPng,
  downloadImageItem,
  fetchPreviewImageBlobForItem,
  suggestedImageFilename,
} from "./image-preview-composer-bridge";
import { IMAGE_PREVIEW_MENU_PRESETS, type ImageDimensions } from "./image-preview-zoom-core";
import type { ImagePreviewItem } from "./image-preview-state";

export interface ImagePreviewHeaderProps {
  item: ImagePreviewItem;
  presentation: "overlay" | "panel";
  zoomPercent: number | null;
  isFitZoom: boolean;
  naturalSize: ImageDimensions | null;
  navigationDisabled?: boolean;
  hideHostOpenActions?: boolean;
  onSelectZoomPercent: (percent: number) => void;
  onSelectZoomToFit: () => void;
  onOpenInSidePanel?: () => void;
  onOpenOverlay?: () => void;
  onClose?: () => void;
  extraTrailing?: ReactNode;
}

type OpenMenuKind = "badge" | "zoom" | "open" | null;

export function ImagePreviewHeader({
  item,
  presentation,
  zoomPercent,
  isFitZoom,
  naturalSize,
  navigationDisabled = false,
  hideHostOpenActions = false,
  onSelectZoomPercent,
  onSelectZoomToFit,
  onOpenInSidePanel,
  onOpenOverlay,
  onClose,
  extraTrailing,
}: ImagePreviewHeaderProps) {
  const { t: tr } = useImagePreviewI18n();
  const isOverlay = presentation === "overlay";
  const headerRef = useRef<HTMLDivElement | null>(null);
  const badgeBtnRef = useRef<HTMLButtonElement | null>(null);
  const zoomBtnRef = useRef<HTMLButtonElement | null>(null);
  const openBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const copyAbortRef = useRef<AbortController | null>(null);

  const [openMenu, setOpenMenu] = useState<OpenMenuKind>(null);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number; alignEnd?: boolean }>({
    left: 0,
    top: 0,
  });

  const { preferences } = useDesktopPreferences();
  const { targets: openTargets } = useDesktopPreferenceTargets();
  const nativeDesktop = (() => {
    try {
      return Object.keys(desktopRuntime).includes("desktop") && typeof desktopRuntime.desktop === "function"
        ? desktopRuntime.desktop()
        : null;
    } catch {
      return null;
    }
  })();
  const workspaceRoot = item.workspaceRoot || "";
  const isRemoteHost = (() => {
    try {
      return Boolean(
        Object.keys(desktopRuntime).includes("runtime") && typeof desktopRuntime.runtime === "function"
          ? desktopRuntime.runtime()?.remoteHost
          : false,
      );
    } catch {
      return false;
    }
  })();
  const visibleTargets = useMemo(() => {
    if (!nativeDesktop || isRemoteHost || !item.filePath) return [];
    return (openTargets?.fileOpenTargets ?? []).filter(
      (target) => !target.hidden && target.id !== "minicode",
    );
  }, [isRemoteHost, item.filePath, nativeDesktop, openTargets]);

  const preferredId = preferences
    ? preferredFileTargetForWorkspace(preferences, workspaceRoot)
    : undefined;
  const primaryTarget = visibleTargets.find(
    (target) => target.id === preferredId && target.kind !== "fileManager",
  ) ?? visibleTargets.find((target) => target.kind !== "fileManager");

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (badgeBtnRef.current?.contains(target)) return;
      if (zoomBtnRef.current?.contains(target)) return;
      if (openBtnRef.current?.contains(target)) return;
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const prev = openMenu;
        setOpenMenu(null);
        if (prev === "badge") badgeBtnRef.current?.focus();
        else if (prev === "zoom") zoomBtnRef.current?.focus();
        else if (prev === "open") openBtnRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [openMenu]);

  useEffect(() => () => {
    copyAbortRef.current?.abort();
    copyAbortRef.current = null;
  }, [item.id, item.src]);

  const toggleMenu = (kind: Exclude<OpenMenuKind, null>, anchor: HTMLElement | null, alignEnd = false) => {
    if (openMenu === kind) {
      setOpenMenu(null);
      return;
    }
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      setMenuPosition({
        left: alignEnd ? rect.right : rect.left,
        top: rect.bottom + 6,
        alignEnd,
      });
    }
    setOpenMenu(kind);
  };

  const openInExternalTarget = async (targetId: FileOpenTargetId) => {
    if (!nativeDesktop || !item.filePath) return;
    setOpenMenu(null);
    try {
      await nativeDesktop.openPreferredPath(item.filePath, undefined, {
        targetId,
        workspaceRoot: workspaceRoot || undefined,
        persistPreferredTargetPath: workspaceRoot || undefined,
      });
    } catch (reason) {
      pushToast(reason instanceof Error ? reason.message : String(reason), "error");
    }
  };

  const copyImageToClipboard = async () => {
    setOpenMenu(null);
    if (!item.src && !item.artifactId && !item.attachmentId) return;
    const ClipboardItemCtor = globalThis.ClipboardItem;
    if (!ClipboardItemCtor || typeof navigator.clipboard?.write !== "function") {
      pushToast(tr("当前系统无法直接复制图片，请使用保存图片。"), "warning", 3200);
      return;
    }
    copyAbortRef.current?.abort();
    const controller = new AbortController();
    copyAbortRef.current = controller;
    const capturedItem = item;
    const capturedSessionId = getWebSocket()?.sessionId?.trim() || "";
    const capturedConversationId = (item.conversationId ?? useAppStore.getState().conversationId ?? "").trim();
    try {
      const blob = await fetchPreviewImageBlobForItem(capturedItem, {
        sessionId: capturedSessionId,
        conversationId: capturedConversationId,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!blob) {
        pushToast(tr("无法读取图片内容"), "error", 3200);
        return;
      }
      const pngBlob = await convertImageBlobToPng(blob);
      if (controller.signal.aborted) return;
      await navigator.clipboard.write([
        new ClipboardItemCtor({ "image/png": pngBlob }),
      ]);
      if (controller.signal.aborted) return;
      pushToast(tr("图片已复制"), "success", 1800);
    } catch {
      if (!controller.signal.aborted) {
        pushToast(tr("无法复制图片"), "error", 3200);
      }
    } finally {
      if (copyAbortRef.current === controller) {
        copyAbortRef.current = null;
      }
    }
  };

  const filename = suggestedImageFilename(item);
  const displayTitle = (item.title || item.alt || filename).trim();
  const isHttpSource = /^https?:/i.test(item.src);
  const zoomText = zoomPercent !== null && Number.isFinite(zoomPercent)
    ? `${Math.round(zoomPercent)}%`
    : "—";

  const handlePrimaryOpen = () => {
    if (primaryTarget && item.filePath) {
      void openInExternalTarget(primaryTarget.id);
      return;
    }
    if (isHttpSource) {
      window.open(item.src, "_blank", "noopener,noreferrer");
      return;
    }
    toggleMenu("open", openBtnRef.current, true);
  };

  const renderMenu = () => {
    if (!openMenu) return null;
    const style = menuPosition.alignEnd
      ? { top: menuPosition.top, right: Math.max(8, window.innerWidth - menuPosition.left) }
      : { top: menuPosition.top, left: Math.max(8, menuPosition.left) };

    const menuElement = (
      <div
        ref={menuRef}
        className="mc-image-preview-menu"
        data-theme={isOverlay ? "dark" : undefined}
        role="menu"
        style={style}
        aria-label={
          openMenu === "zoom"
            ? tr("缩放选项")
            : openMenu === "open"
              ? tr("打开选项菜单")
              : tr("文件信息")
        }
      >
        {openMenu === "badge" && (
          <>
            <div className="mc-image-preview-menu-header">
              <ImageBadgeIcon size={16} aria-hidden="true" />
              <div className="mc-image-preview-menu-meta">
                <div className="mc-image-preview-menu-title">{displayTitle}</div>
                <div className="mc-image-preview-menu-sub">
                  {naturalSize ? `${naturalSize.width} × ${naturalSize.height}` : item.mediaType || "image"}
                </div>
              </div>
            </div>
            <div className="mc-image-preview-menu-sep" role="separator" />
            {item.filePath && (
              <button
                type="button"
                role="menuitem"
                className="mc-image-preview-menu-item"
                onClick={() => {
                  setOpenMenu(null);
                  void copyText(item.filePath!, tr("文件路径"), tr("文件路径已复制。"));
                }}
              >
                <Copy size={14} aria-hidden="true" />
                <span>{tr("复制路径")}</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="mc-image-preview-menu-item"
              onClick={() => {
                setOpenMenu(null);
                void downloadImageItem(item);
              }}
            >
              <DownloadIcon size={14} aria-hidden="true" />
              <span>{tr("下载原文件")}</span>
            </button>
          </>
        )}

        {openMenu === "zoom" && (
          <>
            {IMAGE_PREVIEW_MENU_PRESETS.map((preset) => {
              const selected = !isFitZoom && zoomPercent !== null && Math.round(zoomPercent) === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  role="menuitem"
                  aria-current={selected ? "true" : undefined}
                  className="mc-image-preview-menu-item mc-image-preview-menu-item-check"
                  onClick={() => {
                    setOpenMenu(null);
                    onSelectZoomPercent(preset);
                  }}
                >
                  <span className="tabular-nums">{preset}%</span>
                  <span className="mc-image-preview-menu-check" aria-hidden="true">
                    {selected && <CheckIcon size={14} />}
                  </span>
                </button>
              );
            })}
            <div className="mc-image-preview-menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              aria-current={isFitZoom ? "true" : undefined}
              className="mc-image-preview-menu-item mc-image-preview-menu-item-check"
              onClick={() => {
                setOpenMenu(null);
                onSelectZoomToFit();
              }}
            >
              <span>{tr("适合窗口")}</span>
              <span className="mc-image-preview-menu-check" aria-hidden="true">
                {isFitZoom && <CheckIcon size={14} />}
              </span>
            </button>
          </>
        )}

        {openMenu === "open" && (
          <>
            {visibleTargets
              .filter((target) => target.kind !== "fileManager")
              .map((target) => (
                <button
                  key={target.id}
                  type="button"
                  role="menuitem"
                  className="mc-image-preview-menu-item"
                  onClick={() => void openInExternalTarget(target.id)}
                >
                  <FileOpenTargetIcon target={target} />
                  <span>{target.label}</span>
                </button>
              ))}
            {visibleTargets
              .filter((target) => target.kind === "fileManager")
              .map((target) => (
                <button
                  key={target.id}
                  type="button"
                  role="menuitem"
                  className="mc-image-preview-menu-item"
                  onClick={() => void openInExternalTarget(target.id)}
                >
                  <FileOpenTargetIcon target={target} />
                  <span>{tr("打开所在文件夹")}</span>
                </button>
              ))}
            {visibleTargets.length > 0 && <div className="mc-image-preview-menu-sep" role="separator" />}
            {isHttpSource && (
              <button
                type="button"
                role="menuitem"
                className="mc-image-preview-menu-item"
                onClick={() => {
                  setOpenMenu(null);
                  window.open(item.src, "_blank", "noopener,noreferrer");
                }}
              >
                <ExternalLink size={14} aria-hidden="true" />
                <span>{tr("在浏览器中打开")}</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="mc-image-preview-menu-item"
              onClick={() => void copyImageToClipboard()}
            >
              <Copy size={14} aria-hidden="true" />
              <span>{tr("复制图片")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="mc-image-preview-menu-item"
              onClick={() => {
                setOpenMenu(null);
                void downloadImageItem(item);
              }}
            >
              <DownloadIcon size={14} aria-hidden="true" />
              <span>{tr("另存为…")}</span>
            </button>
          </>
        )}
      </div>
    );

    return createPortal(menuElement, document.body);
  };

  return (
    <div
      ref={headerRef}
      className={`mc-image-preview-header mc-image-preview-header-${presentation}`}
    >
      <div className="mc-image-preview-header-leading">
        {isOverlay ? (
          <>
            <button
              ref={badgeBtnRef}
              type="button"
              className="mc-image-preview-pill mc-image-preview-pill-badge"
              aria-label={tr("{v0} 文件操作", { v0: displayTitle })}
              aria-haspopup="menu"
              aria-expanded={openMenu === "badge"}
              onClick={() => toggleMenu("badge", badgeBtnRef.current, false)}
            >
              <ImageBadgeIcon size={16} aria-hidden="true" />
              <span>{tr("图像")}</span>
              <ChevronDownIcon size={14} aria-hidden="true" />
            </button>
            <div className="mc-image-preview-title-pill" title={displayTitle}>
              <DocumentIcon size={14} aria-hidden="true" />
              <span className="mc-image-preview-title-text">{displayTitle}</span>
            </div>
          </>
        ) : (
          <div className="mc-image-preview-panel-title" title={displayTitle}>
            <ImageBadgeIcon size={15} aria-hidden="true" />
            <span className="mc-image-preview-title-text">{displayTitle}</span>
            {naturalSize && (
              <span className="mc-image-preview-panel-dims tabular-nums">
                {naturalSize.width}×{naturalSize.height}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="mc-image-preview-header-trailing" role="group" aria-label={tr("图片操作")}>
        <button
          ref={zoomBtnRef}
          type="button"
          className="mc-image-preview-pill mc-image-preview-pill-zoom"
          disabled={zoomPercent === null}
          aria-label={tr("缩放")}
          aria-haspopup="menu"
          aria-expanded={openMenu === "zoom"}
          onClick={() => toggleMenu("zoom", zoomBtnRef.current, true)}
        >
          <span className="tabular-nums">{zoomText}</span>
          <ChevronDownIcon size={14} aria-hidden="true" />
        </button>

        {!hideHostOpenActions && (
          <div className="mc-image-preview-split-open">
            <button
              type="button"
              className="mc-image-preview-split-primary"
              aria-label={primaryTarget ? tr("在 {v0} 中打开", { v0: primaryTarget.label }) : tr("打开")}
              onClick={handlePrimaryOpen}
            >
              {primaryTarget ? <FileOpenTargetIcon target={primaryTarget} /> : <AppWindow size={15} aria-hidden="true" />}
              <span>{tr("打开")}</span>
            </button>
            <span className="mc-image-preview-split-divider" aria-hidden="true" />
            <button
              ref={openBtnRef}
              type="button"
              className="mc-image-preview-split-chevron"
              aria-label={tr("打开选项菜单")}
              aria-haspopup="menu"
              aria-expanded={openMenu === "open"}
              onClick={() => toggleMenu("open", openBtnRef.current, true)}
            >
              <ChevronDownIcon size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {isHttpSource ? (
          <a
            className="mc-image-preview-pill mc-image-preview-pill-icon"
            href={item.src}
            download={filename}
            aria-label={tr("下载图片")}
            title={tr("下载图片")}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              void downloadImageItem(item);
            }}
          >
            <DownloadIcon size={16} aria-hidden="true" />
          </a>
        ) : (
          <button
            type="button"
            className="mc-image-preview-pill mc-image-preview-pill-icon"
            aria-label={tr("下载图片")}
            title={tr("下载图片")}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={() => void downloadImageItem(item)}
          >
            <DownloadIcon size={16} aria-hidden="true" />
          </button>
        )}

        {isOverlay && onOpenInSidePanel && (
          <button
            type="button"
            className="mc-image-preview-pill mc-image-preview-pill-side"
            disabled={navigationDisabled}
            aria-label={tr("在侧面板中打开")}
            onClick={onOpenInSidePanel}
          >
            <OpenInSidePanelIcon size={16} aria-hidden="true" />
            <span>{tr("在侧面板中打开")}</span>
          </button>
        )}

        {!isOverlay && onOpenOverlay && (
          <button
            type="button"
            className="mc-image-preview-pill mc-image-preview-pill-icon"
            aria-label={tr("查看大图")}
            title={tr("查看大图")}
            onClick={onOpenOverlay}
          >
            <Maximize2 size={14} aria-hidden="true" />
          </button>
        )}

        {extraTrailing}

        {isOverlay && onClose && (
          <button
            type="button"
            className="mc-image-preview-pill mc-image-preview-pill-icon"
            aria-label={tr("关闭图片预览")}
            title={tr("关闭")}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={onClose}
          >
            <CloseIcon size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      {renderMenu()}
    </div>
  );
}
