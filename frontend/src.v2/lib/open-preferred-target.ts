import { desktop, getDesktopPreferences, isDesktop, openExternal, type DesktopPreferences, type FileOpenTargetId, type OpenPreferredPathOptions } from "../desktop/runtime";
import { openWebInBrowser, type BrowserOpenDisposition } from "../chat/openWebInBrowser";
import { openWebTarget } from "../chat/openWebTarget";
import { browserOwnerId } from "../stores/browser-workbench";
import { openWorkspaceSourceFile } from "../workspace/openWorkspaceFolder";
import { normalizeWorkspacePath, workspaceRootsEqual } from "./workspace-path";
import { pushToast } from "../overlays/ToastContainer";
import { useAppStore } from "../stores";
import nativeFileExtensions from "../../../desktop/native-open-file-extensions.json";
import { matchesExternalBrowserClick, resolveWebLinkClickDisposition, type LinkClickModifiers } from "./shortcut-navigation";

export function isNativeExternalFile(path: string) {
  const name = path.split(/[\\/]/).at(-1)!;
  const separator = name.lastIndexOf(".");
  return separator > 0 && nativeFileExtensions.includes(name.slice(separator + 1).toLowerCase());
}

export function preferredFileTargetForWorkspace(preferences: DesktopPreferences, workspaceRoot: string) {
  return Object.entries(preferences.fileOpenTargetPerPath).find(([path]) => workspaceRootsEqual(path, workspaceRoot))?.[1] ?? preferences.fileOpenTarget;
}

export async function openPreferredFile(path: string, workspaceRoot?: string, line?: number, onOpenInApp?: () => void, options: OpenPreferredPathOptions = {}) {
  if (workspaceRoot === "") return;
  if (!isDesktop()) { openWorkspaceSourceFile(path, workspaceRoot, line); return; }
  const normalized = normalizeWorkspacePath(path);
  const root = workspaceRoot ?? useAppStore.getState().workingDirectory;
  const absolutePath = normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized) ? normalized : `${normalizeWorkspacePath(root)}/${normalized}`;
  try {
    const result = await desktop()!.openPreferredPath(absolutePath, line, { workspaceRoot: root, ...options });
    if (result.openInEditor) {
      if (onOpenInApp) onOpenInApp();
      else openWorkspaceSourceFile(result.path, workspaceRoot, line);
    }
  } catch (error) { pushToast(error instanceof Error ? error.message : String(error), "error"); }
}

export async function openPreferredWorkspace(workspaceRoot: string, targetId: FileOpenTargetId) {
  try {
    await desktop()!.openPreferredPath(workspaceRoot, undefined, {
      targetId, workspaceRoot, persistPreferredTargetPath: workspaceRoot,
    });
  } catch (error) { pushToast(error instanceof Error ? error.message : String(error), "error"); }
}

export interface WebLinkOpenOptions {
  disposition?: BrowserOpenDisposition;
  openTarget?: "in-app-browser" | "external-browser";
}

export type WebLinkClickEvent = LinkClickModifiers & {
  button?: number;
  preventDefault?: () => void;
};

export function openWebLinkFromClick(url: string, event?: WebLinkClickEvent, conversationId?: string): boolean {
  const disposition = event ? resolveWebLinkClickDisposition(event) : undefined;
  if (isDesktop()) {
    event?.preventDefault?.();
    const modifiers = event
      ? { ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey }
      : undefined;
    void openPreferredWebLink(url, conversationId || undefined, modifiers, disposition ? { disposition } : undefined);
    return true;
  }
  const opened = disposition
    ? openWebTarget(url, { conversationId: conversationId || undefined, disposition })
    : openWebTarget(url);
  if (opened) event?.preventDefault?.();
  return opened;
}

export async function openPreferredWebLink(url: string, conversationId?: string, click?: LinkClickModifiers, options?: WebLinkOpenOptions): Promise<boolean> {
  if (!isDesktop()) { window.open(url, "_blank", "noopener,noreferrer"); return true; }
  const owner = conversationId ?? browserOwnerId(useAppStore.getState());
  try {
    const parsed = new URL(url);
    const preferences = await getDesktopPreferences();
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    // er4: explicit targets and the exact external shortcut precede a new
    // tab's native in-app destination; ordinary clicks retain URL preferences.
    const target = options?.openTarget ?? (click && matchesExternalBrowserClick(click, preferences.externalBrowserLinkShortcut)
      ? "external-browser" : options?.disposition ? "in-app-browser" : local ? preferences.localUrlOpenTarget : preferences.urlOpenTarget);
    const state = useAppStore.getState();
    if ((owner && browserOwnerId(state) !== owner) || state.pendingConversationSwitchId) {
      throw new Error("会话已切换，请回到原请求后打开链接。");
    }
    if (target === "external-browser") await openExternal(url);
    else if (!(options?.disposition ? openWebInBrowser(url, { conversationId: owner, disposition: options.disposition }) : openWebInBrowser(url))) {
      throw new Error("请先选择一个对话，再打开内置浏览器页面。");
    }
    return true;
  } catch (error) { pushToast(error instanceof Error ? error.message : String(error), "error"); return false; }
}

/** Open an official OAuth / provider consent page in the system's default browser. */
export async function openAuthWebLink(url: string): Promise<boolean> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("不支持的授权链接协议。");
    }
    if (!isDesktop()) {
      window.open(url, "_blank", "noopener,noreferrer");
      return true;
    }
    await openExternal(url);
    return true;
  } catch (error) {
    pushToast(error instanceof Error ? error.message : String(error), "error");
    return false;
  }
}
