/* @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageViewDialog, type ImageViewDialogProps } from "./ImageViewDialog";
import { downloadImageView } from "./image-view-dialog-download";
import { dispatchImagePreviewZoomCommand, imagePreviewIsOpen } from "../../lib/image-preview-zoom";
import type { DesktopWindowState } from "../../desktop/runtime";
import { useAppStore } from "../../stores";
import { ImagePreviewHeader } from "./ImagePreviewHeader";
import { ImagePreviewToolbar, TOOLBAR_POSITION_STORAGE_KEY } from "./ImagePreviewToolbar";
import { ImageEraseLayer, buildEraseMaskPngBlob } from "./ImageEraseLayer";
import { ImagePreviewWorkspace } from "./ImagePreviewWorkspace";
import { downloadImageItem, submitImageCommentsToConversation } from "./image-preview-composer-bridge";

const {
  saveMock,
  pushToastMock,
  getWebSocketMock,
  fetchAttachmentOriginalMock,
  uploadAttachmentMock,
  sendChatMessageMock,
} = vi.hoisted(() => ({
  saveMock: vi.fn(),
  pushToastMock: vi.fn(),
  getWebSocketMock: vi.fn(),
  fetchAttachmentOriginalMock: vi.fn(),
  uploadAttachmentMock: vi.fn(),
  sendChatMessageMock: vi.fn(),
}));
vi.mock("../../lib/save-blob", () => ({ saveBlobFile: saveMock }));
vi.mock("../../overlays/ToastContainer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../overlays/ToastContainer")>()),
  pushToast: pushToastMock,
}));
vi.mock("../../hooks/useWebSocket", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useWebSocket")>()),
  getWebSocket: getWebSocketMock,
}));
vi.mock("../../protocol/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../protocol/api")>()),
  fetchAttachmentOriginal: fetchAttachmentOriginalMock,
  uploadAttachment: uploadAttachmentMock,
}));
vi.mock("../../chat/sendChatMessage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat/sendChatMessage")>()),
  sendChatMessage: sendChatMessageMock,
}));
vi.mock("../../i18n", () => ({
  useI18n: () => ({ locale: "en-US", t: (key: string) => ({
    "图片预览": "Image preview", "关闭图片预览": "Close image preview", "下载图片": "Download image",
    "上一张图片": "Previous image", "下一张图片": "Next image", "放大图片": "Zoom in image", "缩小图片": "Zoom out image",
  } as Record<string, string>)[key] }),
}));

const src = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'/%3E";
const props = (overrides: Partial<ImageViewDialogProps> = {}): ImageViewDialogProps => ({
  occurrenceKey: "first", src, alt: "original.svg", downloadFileName: "original.svg",
  onClose: vi.fn(), onImageError: vi.fn(), ...overrides,
});
const previewImage = () => screen.getByRole("dialog").querySelector("img") as HTMLImageElement;
const viewport = () => screen.getByTestId("image-preview-dismiss-area");
const loadImage = () => {
  const image = previewImage();
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 4000 },
    naturalHeight: { configurable: true, value: 3000 },
  });
  fireEvent.load(image);
  return image;
};
function pointer(target: Element, type: string, pointerType: string, pointerId: number, clientX: number, clientY: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerType, pointerId, clientX, clientY });
  fireEvent(target, event);
  return event;
}

beforeEach(() => {
  saveMock.mockReset().mockResolvedValue(true);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("mc-image-view-dialog-viewport")) return new DOMRect(0, 0, 800, 600);
    if (this instanceof HTMLImageElement) return new DOMRect(0, 0,
      parseFloat(this.style.width) || 800, parseFloat(this.style.height) || 600);
    return new DOMRect();
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("native classic image-view dialog", () => {
  it("keeps a fit below 25%, uses strict ramp steps, and resets the actual scroll position to fit", () => {
    const view = render(<ImageViewDialog {...props()} />);
    const image = loadImage();
    expect(image.style.width).toBe("800px");
    expect(screen.getByText("20%")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Zoom out image" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.wheel(viewport(), { ctrlKey: true, deltaY: -200 * Math.log(24.8 / 20) });
    expect(parseFloat(image.style.width)).toBeCloseTo(992, 5);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in image" }));
    expect(image.style.width).toBe("1000px");
    expect(screen.getByText("25%")).toBeTruthy();
    viewport().scrollLeft = 180;
    viewport().scrollTop = 240;
    expect(imagePreviewIsOpen()).toBe(true);
    act(() => dispatchImagePreviewZoomCommand({ type: "reset-zoom" }));
    expect(image.style.width).toBe("800px");
    expect(viewport().scrollLeft).toBe(0);
    expect(viewport().scrollTop).toBe(0);
    view.unmount();
    expect(imagePreviewIsOpen()).toBe(false);
  });

  it("uses Ctrl wheel with native line/page delta scaling and clamps to fit and the ramp maximum", () => {
    render(<ImageViewDialog {...props()} />);
    const image = loadImage();
    fireEvent.wheel(viewport(), { metaKey: true, deltaY: -100 });
    expect(image.style.width).toBe("800px");
    fireEvent.wheel(viewport(), { ctrlKey: true, deltaY: -1, deltaMode: 1 });
    expect(parseFloat(image.style.width)).toBeCloseTo(800 * Math.exp(16 / 200), 5);
    fireEvent.wheel(viewport(), { ctrlKey: true, deltaY: -1, deltaMode: 2 });
    expect(image.style.width).toBe("20000px");
    expect((screen.getByRole("button", { name: "Zoom in image" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.wheel(viewport(), { ctrlKey: true, deltaY: 10000 });
    expect(image.style.width).toBe("800px");
  });

  it("honors modified, IME and editable/menu arrow boundaries before calling the occurrence owner", () => {
    const previous = vi.fn(), next = vi.fn(), close = vi.fn();
    render(<ImageViewDialog {...props({ onPreviousImage: previous, onNextImage: next, onClose: close })} />);
    const dialog = screen.getByRole("dialog");
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      fireEvent.keyDown(dialog, { key: "ArrowRight", [modifier]: true });
    }
    fireEvent.keyDown(dialog, { key: "ArrowRight", isComposing: true });
    const input = document.createElement("input");
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    dialog.append(input, menu);
    fireEvent.keyDown(input, { key: "ArrowRight" });
    fireEvent.keyDown(menu, { key: "ArrowLeft" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    expect(previous).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(previous).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("records mouse points without mouse panning and uses touch pan, pinch and cancellation", () => {
    render(<ImageViewDialog {...props()} />);
    const image = loadImage();
    const area = viewport();
    area.scrollLeft = 150;
    area.scrollTop = 100;
    pointer(image, "pointerdown", "mouse", 1, 100, 100);
    pointer(area, "pointermove", "mouse", 1, 120, 80);
    expect(area.scrollLeft).toBe(150);
    expect(area.scrollTop).toBe(100);
    pointer(image, "pointerdown", "touch", 1, 100, 100);
    pointer(area, "pointermove", "touch", 1, 120, 80);
    expect(area.scrollLeft).toBe(130);
    expect(area.scrollTop).toBe(120);
    pointer(area, "pointerup", "touch", 1, 120, 80);
    pointer(image, "pointerdown", "touch", 1, 100, 100);
    pointer(image, "pointerdown", "touch", 2, 200, 100);
    pointer(area, "pointermove", "touch", 2, 300, 100);
    expect(image.style.width).toBe("1600px");
    pointer(area, "pointercancel", "touch", 2, 300, 100);
    pointer(area, "pointerup", "touch", 1, 100, 100);
    act(() => dispatchImagePreviewZoomCommand({ type: "reset-zoom" }));
    expect(image.style.width).toBe("800px");
  });

  it("keeps the classic controls view-only and uses download/close pointer and image dismissal semantics", () => {
    const close = vi.fn();
    render(<ImageViewDialog {...props({ onClose: close })} />);
    const image = loadImage();
    expect(screen.getAllByRole("button").map(button => button.getAttribute("aria-label")))
      .toEqual(["Download image", "Close image preview", "Zoom out image", "Zoom in image"]);
    expect(screen.getByRole("dialog").hasAttribute("data-theme")).toBe(false);
    expect(screen.getByRole("dialog").closest("#root")).toBeNull();
    expect(screen.getByRole("button", { name: "Download image" }).hasAttribute("title")).toBe(false);
    expect(pointer(screen.getByRole("button", { name: "Close image preview" }), "pointerdown", "mouse", 1, 5, 5).defaultPrevented).toBe(true);
    pointer(image, "pointerdown", "mouse", 1, 100, 100);
    expect(close).not.toHaveBeenCalled();
    pointer(viewport(), "pointerdown", "mouse", 1, 0, 0);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("reads real Windows host zoom and overlay geometry, follows fullscreen state, and releases the window subscription", async () => {
    let right = 0;
    const overlay = Object.assign(new EventTarget(), {
      visible: true,
      getTitlebarAreaRect: () => new DOMRect(0, 0, window.innerWidth - right, 32),
    });
    const originalOverlay = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
    Object.defineProperty(navigator, "windowControlsOverlay", { configurable: true, value: overlay });
    const listeners = new Set<(state: DesktopWindowState) => void>();
    const unsubscribe = vi.fn();
    vi.stubGlobal("__MINICODE_RUNTIME__", { desktop: {
      platformInfo: { isDesktop: true, platform: "win32", arch: "x64" },
      windowControls: {
        getState: async () => ({ isMaximized: false, isFocused: true, isFullScreen: false, zoomFactor: .8 }),
        onStateChanged: (listener: (state: DesktopWindowState) => void) => {
          listeners.add(listener);
          return () => { listeners.delete(listener); unsubscribe(); };
        },
      },
    } });
    try {
      const view = render(<ImageViewDialog {...props()} />);
      const dialog = screen.getByRole("dialog");
      const frame = dialog.querySelector(".mc-image-view-dialog-frame")!;
      expect(dialog.getAttribute("data-windows-electron")).toBe("true");
      await waitFor(() => expect(dialog.style.getPropertyValue("--codex-window-zoom")).toBe("0.8"));
      expect(frame.hasAttribute("data-right-window-controls")).toBe(false);
      act(() => { right = 110; overlay.dispatchEvent(new Event("geometrychange")); });
      expect(frame.getAttribute("data-right-window-controls")).toBe("true");
      act(() => { overlay.visible = false; window.dispatchEvent(new Event("resize")); });
      expect(frame.hasAttribute("data-right-window-controls")).toBe(false);
      act(() => { overlay.visible = true; overlay.dispatchEvent(new Event("geometrychange")); });
      expect(frame.getAttribute("data-right-window-controls")).toBe("true");
      act(() => { for (const listener of listeners) listener({ isMaximized: false, isFocused: true, isFullScreen: true, zoomFactor: 1.1 }); });
      expect(frame.hasAttribute("data-right-window-controls")).toBe(false);
      expect(dialog.style.getPropertyValue("--codex-window-zoom")).toBe("1.1");
      view.unmount();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(listeners.size).toBe(0);
    } finally {
      if (originalOverlay) Object.defineProperty(navigator, "windowControlsOverlay", originalOverlay);
      else delete (navigator as Navigator & { windowControlsOverlay?: unknown }).windowControlsOverlay;
    }
  });
});

describe("image-view download result", () => {
  it.each([true, false])("returns the real Save as result %s and preserves the original Blob", async saved => {
    const blob = new Blob(["original image bytes"], { type: "image/png" });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => blob })));
    saveMock.mockResolvedValue(saved);
    expect(await downloadImageView("https://local.test/image", "original.svg")).toBe(saved);
    expect(saveMock).toHaveBeenCalledWith(blob, "original.png");
  });

  it("keeps an unavailable response unsuccessful without starting a Save as operation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
    expect(await downloadImageView("https://local.test/image", "original.png")).toBe(false);
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("retains a download exception in the actual warning and returns failure", async () => {
    const error = new Error("download transport failed");
    vi.stubGlobal("fetch", vi.fn(async () => { throw error; }));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await downloadImageView("https://local.test/image", "original.png")).toBe(false);
    expect(warning).toHaveBeenCalledWith("Failed to download image", error);
    expect(saveMock).not.toHaveBeenCalled();
  });
});

describe("image preview batch 55 reliability fixes", () => {
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    pushToastMock.mockReset();
    getWebSocketMock.mockReset().mockReturnValue({ sessionId: "sess-1" });
    fetchAttachmentOriginalMock.mockReset();
    uploadAttachmentMock.mockReset();
    sendChatMessageMock.mockReset();
    window.localStorage.removeItem(TOOLBAR_POSITION_STORAGE_KEY);
    useAppStore.setState({
      isConnected: true,
      conversationId: "conv-img",
      workingDirectory: "/repo/img",
      conversations: [{ id: "conv-img", title: "Image owner", updatedAt: "", workspaceRoot: "/repo/img" }],
      draft: "",
    });
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it("refreshes expired comment source images and prevents empty-attachment send + preserves comments on failure", async () => {
    const expiredItem = {
      id: "att-1",
      attachmentId: "att-1",
      artifactId: "art-1",
      source: "attachment" as const,
      conversationId: "conv-img",
      alt: "shot.png",
      downloadFilename: "shot.png",
      mediaType: "image/png",
      src: "http://api.test/api/attachments/raw?artifact_id=art-1&session_id=sess-1&conversation_id=conv-img&sig=expired",
    };
    const comments = [{ id: "c1", x: 0.25, y: 0.5, text: "Check alignment" }];
    const refreshedBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });

    // 1. Expired signed src returns 401 -> refreshes via fetchAttachmentOriginal and sends with image attachment.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("expired", { status: 401 })));
    fetchAttachmentOriginalMock.mockResolvedValueOnce(refreshedBlob);
    uploadAttachmentMock.mockResolvedValueOnce({ attachment: { artifact_id: "art-refreshed", mime_type: "image/png" } });
    sendChatMessageMock.mockResolvedValueOnce(true);

    const refreshedResult = await submitImageCommentsToConversation(expiredItem, comments);
    expect(refreshedResult).toEqual({ ok: true, sentImmediately: true });
    expect(fetchAttachmentOriginalMock).toHaveBeenCalledWith("sess-1", "conv-img", "art-1");
    expect(uploadAttachmentMock).toHaveBeenCalledTimes(1);
    expect(sendChatMessageMock).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: "conv-img",
      attachments: [{ artifact_id: "art-refreshed", mime_type: "image/png" }],
      attachmentRefs: [expect.objectContaining({ artifactId: "art-refreshed", kind: "image" })],
    }));

    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("mc-image-comment-layer")) return new DOMRect(0, 0, 1000, 600);
      if (this instanceof HTMLImageElement) return new DOMRect(0, 0, 1000, 600);
      return new DOMRect(0, 0, 1000, 600);
    });

    // 2. When refresh also fails, must NOT send text-only message and workspace must retain comment state.
    sendChatMessageMock.mockClear();
    uploadAttachmentMock.mockClear();
    fetchAttachmentOriginalMock.mockRejectedValueOnce(new Error("401 expired"));
    const onClose = vi.fn();

    render(<ImagePreviewWorkspace item={expiredItem} presentation="overlay" onClose={onClose} />);
    const img = screen.getByAltText("shot.png") as HTMLImageElement;
    Object.defineProperties(img, { naturalWidth: { configurable: true, value: 1000 }, naturalHeight: { configurable: true, value: 600 } });
    fireEvent.load(img);
    fireEvent.click(await screen.findByRole("button", { name: /Add comment|添加评论/ }));
    const overlaySurface = await waitFor(() => {
      const node = document.querySelector(".mc-image-comment-layer");
      expect(node).toBeTruthy();
      return node as HTMLDivElement;
    });
    fireEvent.click(overlaySurface, { clientX: 200, clientY: 120 });
    const textarea = await screen.findByPlaceholderText(/Add a comment|添加评论/);
    fireEvent.change(textarea, { target: { value: "AUDIT_COMMENT_EXPIRED" } });
    fireEvent.click(screen.getByRole("button", { name: /^Add$|^添加$/ }));
    const sendBtn = await screen.findByRole("button", { name: /^Send$|^发送$/ });
    await act(async () => {
      fireEvent.click(sendBtn);
    });

    expect(sendChatMessageMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Comment 1: AUDIT_COMMENT_EXPIRED|评论 1: AUDIT_COMMENT_EXPIRED/ })).toBeTruthy();
    expect(pushToastMock).toHaveBeenCalledWith("无法获取原图，评论未发送，请重试。", "error", 3600);

    // 3. Retry in the same open workspace once the original image refresh succeeds.
    fetchAttachmentOriginalMock.mockResolvedValueOnce(refreshedBlob);
    uploadAttachmentMock.mockResolvedValueOnce({ attachment: { artifact_id: "art-retry", mime_type: "image/png" } });
    sendChatMessageMock.mockResolvedValueOnce(true);
    await act(async () => {
      fireEvent.click(sendBtn);
    });
    expect(sendChatMessageMock).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: "conv-img",
      displayContent: expect.stringContaining("AUDIT_COMMENT_EXPIRED"),
      attachments: [{ artifact_id: "art-retry", mime_type: "image/png" }],
    }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports 2D vertical and horizontal drag/keyboard movement, clamps on resize, and persists position", () => {
    const primaryPointer = (target: Element, type: string, pointerId: number, clientX: number, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { isPrimary: true, button: 0, pointerType: "mouse", pointerId, clientX, clientY });
      fireEvent(target, event);
    };
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    let boundaryRect = new DOMRect(0, 0, 1000, 700);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.boundary === "1") return boundaryRect;
      if (this.classList.contains("mc-image-preview-toolbar-stage")) return new DOMRect(12, 14, 976, 672);
      if (this.classList.contains("mc-image-preview-toolbar-pill")) return new DOMRect(300, 644, 400, 42);
      return new DOMRect(0, 0, 100, 40);
    });

    function ToolbarHarness() {
      const boundaryRef = React.useRef<HTMLDivElement | null>(null);
      return (
        <div ref={boundaryRef} data-boundary="1">
          <ImagePreviewToolbar
            mode="view"
            capabilities={{
              localMarkup: true,
              localComment: true,
              localEraseMask: true,
              serverRemoveBackground: false,
              serverResize: false,
              serverEraseInpaint: false,
            }}
            dragBoundaryRef={boundaryRef}
            onStartMarkup={() => {}}
            onStartComment={() => {}}
            onSubmitComments={() => {}}
            onCancelComment={() => {}}
            onStartErase={() => {}}
            onSelectRemoveBackground={() => {}}
            onSelectResizeRatio={() => {}}
          />
        </div>
      );
    }

    const firstMount = render(<ToolbarHarness />);
    const grip = screen.getByRole("button", { name: "Move toolbar" });
    const pill = screen.getByRole("toolbar") as HTMLDivElement;

    primaryPointer(grip, "pointerdown", 1, 500, 660);
    primaryPointer(grip, "pointermove", 1, 440, 540);
    primaryPointer(grip, "pointerup", 1, 440, 540);

    expect(pill.style.transform).toBe("translate(-60px, -120px)");
    const saved = JSON.parse(window.localStorage.getItem(TOOLBAR_POSITION_STORAGE_KEY)!);
    expect(saved.y).toBeLessThan(1);

    fireEvent.keyDown(grip, { key: "ArrowUp", shiftKey: true });
    expect(pill.style.transform).toBe("translate(-60px, -152px)");
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(pill.style.transform).toBe("translate(-60px, -144px)");

    firstMount.unmount();

    // Cold restore picks up saved vertical offset and clamps when boundary shrinks.
    boundaryRect = new DOMRect(0, 0, 1000, 200);
    render(<ToolbarHarness />);
    const restoredPill = screen.getByRole("toolbar") as HTMLDivElement;
    expect(restoredPill.style.transform).not.toBe("translate(0px, 0px)");

    fireEvent.keyDown(screen.getByRole("button", { name: "Move toolbar" }), { key: "Home" });
    expect(restoredPill.style.transform).toBe("translate(0px, 0px)");
    expect(window.localStorage.getItem(TOOLBAR_POSITION_STORAGE_KEY)).toBeNull();
  });

  it("distinguishes saved, cancelled, and failed downloads across header anchor and actions", async () => {
    const item = {
      id: "dl-1",
      artifactId: "art-dl",
      conversationId: "conv-img",
      alt: "photo.png",
      title: "photo.png",
      src: "http://api.test/api/attachments/raw?artifact_id=art-dl",
      mediaType: "image/png",
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const blob = new Blob(["bytes"], { type: "image/png" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(blob, { status: 200, headers: { "content-type": "image/png" } })));

    // 1. User cancellation returns cancelled without error toast.
    saveMock.mockResolvedValueOnce(false);
    expect(await downloadImageItem(item)).toBe("cancelled");
    expect(pushToastMock).not.toHaveBeenCalled();

    // 2. Write failure via header anchor prevents default navigation, surfaces error toast, and retains retry ability.
    saveMock.mockRejectedValueOnce(new Error("EISDIR: illegal operation on a directory"));
    render(
      <ImagePreviewHeader
        item={item}
        presentation="overlay"
        zoomPercent={100}
        isFitZoom
        naturalSize={{ width: 100, height: 100 }}
        onSelectZoomPercent={() => {}}
        onSelectZoomToFit={() => {}}
      />,
    );
    const link = screen.getByRole("link", { name: "Download image" });
    fireEvent.click(link);
    await waitFor(() => expect(pushToastMock).toHaveBeenCalledWith("无法下载图片", "error", 3200));
    expect(warnSpy).toHaveBeenCalled();

    // 3. Subsequent valid save target succeeds without new error toasts.
    pushToastMock.mockClear();
    saveMock.mockResolvedValueOnce(true);
    expect(await downloadImageItem(item)).toBe("saved");
    expect(pushToastMock).not.toHaveBeenCalled();
  });

  it("exports B&W erase masks directly to Blob without fetch(data:) CSP violations and handles cancel vs error", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("CSP connect-src blocks fetch(data:)");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineCap: "round",
      lineJoin: "round",
      lineWidth: 1,
    }) as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 1000, 600));
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
      callback(new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }));
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,iVBORw0KGgo=");

    const helperBlob = await buildEraseMaskPngBlob(
      { width: 1000, height: 600 },
      [{ size: 95, points: [{ x: 10, y: 10 }, { x: 40, y: 40 }] }],
    );
    expect(helperBlob).toBeInstanceOf(Blob);
    expect(helperBlob?.type).toBe("image/png");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Verify pure-memory dataURL fallback when toBlob yields null.
    toBlobSpy.mockImplementationOnce((callback) => callback(null));
    const fallbackBlob = await buildEraseMaskPngBlob(
      { width: 1000, height: 600 },
      [{ size: 95, points: [{ x: 10, y: 10 }] }],
    );
    expect(fallbackBlob).toBeInstanceOf(Blob);
    expect(fallbackBlob?.type).toBe("image/png");
    expect(fetchSpy).not.toHaveBeenCalled();

    const portalHost = document.createElement("div");
    document.body.appendChild(portalHost);
    try {
      render(
        <ImageEraseLayer
          item={{ id: "erase-1", alt: "erase.png", src: "https://example.test/erase.png", downloadFilename: "erase.png" }}
          naturalSize={{ width: 1000, height: 600 }}
          capabilities={{
            localMarkup: true,
            localComment: true,
            localEraseMask: true,
            serverRemoveBackground: false,
            serverResize: false,
            serverEraseInpaint: false,
          }}
          toolbarPortalTarget={portalHost}
          onCancel={() => {}}
        />,
      );
      const canvas = screen.getByLabelText("Erase mask canvas");
      const canvasPointer = (type: string, clientX: number, clientY: number) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { isPrimary: true, button: 0, pointerType: "mouse", pointerId: 1, clientX, clientY });
        fireEvent(canvas, event);
      };
      canvasPointer("pointerdown", 20, 20);
      canvasPointer("pointermove", 50, 50);
      canvasPointer("pointerup", 50, 50);

      const exportBtn = screen.getByRole("button", { name: "Export mask" });
      saveMock.mockResolvedValueOnce(false);
      fireEvent.click(exportBtn);
      await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(pushToastMock).not.toHaveBeenCalled();

      saveMock.mockRejectedValueOnce(new Error("EACCES"));
      fireEvent.click(exportBtn);
      await waitFor(() => expect(pushToastMock).toHaveBeenCalledWith("Failed to export erase mask. Please try again.", "error", 3200));
      expect(warnSpy).toHaveBeenCalled();

      saveMock.mockResolvedValueOnce(true);
      fireEvent.click(exportBtn);
      await waitFor(() => expect(pushToastMock).toHaveBeenCalledWith("Exported black-and-white erase mask PNG.", "success", 2400));
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      portalHost.remove();
    }
  });
});
