export type LinkClickModifiers = Pick<MouseEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;
export type ExternalBrowserLinkShortcut = "unassigned" | "primary" | "alt" | "primaryShift";
export type PrimaryNumberShortcutTarget = "tabs" | "sidebar";

const APPLE_PLATFORM_RE = /Mac|iPhone|iPad|iPod/i;

export function isPrimaryModifierClick(
  event: Pick<LinkClickModifiers, "ctrlKey" | "metaKey">,
  mac = APPLE_PLATFORM_RE.test(navigator.platform),
): boolean {
  return mac ? event.metaKey : event.ctrlKey;
}

export function resolveWebLinkClickDisposition(
  event: Pick<LinkClickModifiers, "ctrlKey" | "metaKey" | "shiftKey"> & { button?: number },
  mac = APPLE_PLATFORM_RE.test(navigator.platform),
): "new-tab" | "new-background-tab" | undefined {
  if (isPrimaryModifierClick(event, mac) || event.button === 1) {
    return event.shiftKey ? "new-tab" : "new-background-tab";
  }
  return undefined;
}

export function matchesExternalBrowserClick(event: LinkClickModifiers, shortcut: ExternalBrowserLinkShortcut, mac = APPLE_PLATFORM_RE.test(navigator.platform)): boolean {
  const primary = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (shortcut === "alt") return event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  if (shortcut === "primary" || shortcut === "primaryShift") return primary && !event.altKey && event.shiftKey === (shortcut === "primaryShift");
  return false;
}

export function numberedShortcut(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, primaryTarget: PrimaryNumberShortcutTarget, mac = /Mac/i.test(navigator.platform)): { target: PrimaryNumberShortcutTarget; index: number } | null {
  if (!/^[1-9]$/.test(event.key) || event.shiftKey) return null;
  const primary = mac ? event.metaKey && !event.ctrlKey && !event.altKey : event.ctrlKey && !event.metaKey && !event.altKey;
  const secondary = mac ? event.ctrlKey && !event.metaKey && !event.altKey : event.altKey && !event.ctrlKey && !event.metaKey;
  if (!primary && !secondary) return null;
  return { target: primary ? primaryTarget : primaryTarget === "tabs" ? "sidebar" : "tabs", index: Number(event.key) - 1 };
}

export function formatNumberedShortcut(
  target: PrimaryNumberShortcutTarget,
  primaryTarget: PrimaryNumberShortcutTarget,
  digit: number,
  mac = /Mac/i.test(navigator.platform),
): string {
  const usesPrimary = target === primaryTarget;
  if (mac) return `${usesPrimary ? "⌘" : "⌃"}${digit}`;
  return `${usesPrimary ? "Ctrl+" : "Alt+"}${digit}`;
}
