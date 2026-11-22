/* @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageViewDialog, type ImageViewDialogProps } from "./ImageViewDialog";
import { downloadImageView } from "./image-view-dialog-download";
import { dispatchImagePreviewZoomCommand, imagePreviewIsOpen } from "../../lib/image-preview-zoom";
import type { DesktopWindowState } from "../../desktop/runtime";

const { saveMock } = vi.hoisted(() => ({ saveMock: vi.fn() }));
vi.mock("../../lib/save-blob", () => ({ saveBlobFile: saveMock }));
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
