export type ImagePreviewZoomCommand = { type: "step-zoom"; delta: number } | { type: "reset-zoom" };

// hEYZ owns the preview keyboard context and the current zoom command handler.
let zoomHandler: ((command: ImagePreviewZoomCommand) => void) | null = null;
let previewCount = 0;
const listeners = new Set<() => void>();

export function imagePreviewIsOpen() { return previewCount > 0; }

export function subscribeImagePreviewContext(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function retainImagePreviewContext() {
  let retained = true;
  previewCount += 1;
  for (const listener of listeners) listener();
  return () => {
    if (!retained) return;
    retained = false;
    previewCount = Math.max(0, previewCount - 1);
    for (const listener of listeners) listener();
  };
}

export function registerImagePreviewZoomHandler(handler: (command: ImagePreviewZoomCommand) => void) {
  zoomHandler = handler;
  return () => { if (zoomHandler === handler) zoomHandler = null; };
}

export function dispatchImagePreviewZoomCommand(command: ImagePreviewZoomCommand) {
  zoomHandler?.(command);
}

export function imagePreviewAllowsKeyboardNavigation(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return true;
  const editable = target.closest("[contenteditable]");
  return !target.isContentEditable && (!editable || editable.getAttribute("contenteditable") === "false")
    && !target.closest('input, textarea, select, [role="slider"], [role="spinbutton"], [role="combobox"], [role="listbox"], [role="grid"], [role="tree"], [role="tablist"], [role="menu"]');
}
