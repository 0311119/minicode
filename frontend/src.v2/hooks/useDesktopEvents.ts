import { useEffect, useRef } from "react";
import { useAppStore } from "../stores";
import { desktopNotificationConversationVisible, isDesktop, onEmbeddedBrowserEvent, openManagedSettingsTarget, runtime } from "../desktop/runtime";
import { discardClosedBrowserPresentation, discardInactiveBrowserPresentation, focusBrowserAddressBar, openNewBrowserTab, openWebInBrowser, presentExistingBrowserPage, projectBrowserRequestEvent } from "../chat/openWebInBrowser";
import { openWorkspaceFolder } from "../workspace/openWorkspaceFolder";
import { openSettings } from "../lib/settings-navigation";
import { useDesktopTerminalMirror } from "./useDesktopTerminalMirror";
import { sendClientCommand, sendClientCommandAwaitResult } from "../protocol/ws-outbox";
import { nativeMenuAccelerators, nativeMenuBindings } from "../lib/keyboard-shortcuts";
import { shortcutKeymapActions } from "../lib/shortcut-keymap";
import { toggleChangesPanel } from "../lib/changes-panel";
import { consumeDictationProviderSettings } from "../lib/dictation-preferences";
import { pushToast } from "../overlays/ToastContainer";
import { routeQueuedMessageHistory } from "../composer/queued-message-undo";
import { installDesktopVoiceControl } from "../desktop/voice-control";
import { captureThreadActionOwner, executeThreadAction, THREAD_ACTION_EVENTS, THREAD_ACTION_IDS } from "../lib/thread-actions";
import { bindingMatchesTerminalClear, isEditorTextFocused, isModalTarget, isTopLevelModalOpen, isVisibleTerminalFocused } from "../lib/shortcut-context";
import { browserOwnerId, readBrowserWorkbench, saveBrowserWorkbenchLayout } from "../stores/browser-workbench";
import { automaticReadHolds, setThreadReadState } from "../chat/threadReadState";
import { commandResultSucceeded } from "../protocol/ws-outbox";
import { dispatchImagePreviewZoomCommand, imagePreviewIsOpen, subscribeImagePreviewContext, type ImagePreviewZoomCommand } from "../lib/image-preview-zoom";
import { currentNewConversationOptions } from "../lib/new-conversation";

const markViewedConversationRead = (isWindowFocused: () => boolean, pendingReads: Set<string>) => {
  const state = useAppStore.getState();
  const conversationId = state.conversationId;
  const conversation = state.conversations.find(item => item.id === conversationId);
  if (isWindowFocused() && state.isConnected && conversationId
    && conversation?.hasUnreadTurn && conversation.readState
    && !state.conversationHydration[conversationId]?.isHydrating
    && !automaticReadHolds.has(conversationId)
    && desktopNotificationConversationVisible(conversationId, conversationId, state.settingsOpen || state.modelsOpen, state.pendingConversationSwitchId)) {
    if (pendingReads.has(conversationId)) return;
    pendingReads.add(conversationId);
    const revision = conversation.readState.revision;
    let reschedule = false;
    // Store subscribers run before React paints. A receipt acknowledges the
    // version rendered in this window, after the next paint boundary.
    void new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      .then(async () => {
        const current = useAppStore.getState();
        if (!isWindowFocused() || !current.isConnected || current.conversationId !== conversationId
          || automaticReadHolds.has(conversationId)
          || !desktopNotificationConversationVisible(conversationId, current.conversationId, current.settingsOpen || current.modelsOpen, current.pendingConversationSwitchId)) return;
        const viewed = current.conversations.find(item => item.id === conversationId);
        if (!viewed?.hasUnreadTurn || !viewed.readState) return;
        if (current.conversationHydration[conversationId]?.isHydrating) return;
        const reader = document.querySelector<HTMLElement>('.chat-pane [data-testid="message-list-scroll"]');
        if (reader && reader.scrollHeight - reader.scrollTop - reader.clientHeight > 80) return;
        if (viewed.readState.revision !== revision) { reschedule = true; return; }
        const result = await setThreadReadState(conversationId, false, revision);
        if (!commandResultSucceeded(result)) {
          if ((result.data as { reason?: string } | undefined)?.reason !== "readStateConflict") pushToast(result.message, "error");
          return;
        }
        reschedule = useAppStore.getState().conversations.find(item => item.id === conversationId)?.readState?.revision !== revision;
      })
      .catch(error => pushToast(error instanceof Error ? error.message : String(error), "error"))
      .finally(() => {
        pendingReads.delete(conversationId);
        if (reschedule) markViewedConversationRead(isWindowFocused, pendingReads);
      });
  }
};

export const useDesktopEvents = () => {
  const pendingReads = useRef(new Set<string>());
  const nativeFocused = useRef(false);
  const initialSettingsTargetOpened = useRef(false);
  useDesktopTerminalMirror();
  useEffect(() => {
    const resumeReading = (event: Event) => {
      const id = useAppStore.getState().conversationId;
      if (!id || !(event.target instanceof Element)
          || !event.target.closest(".chat-pane, .composer-container")) return;
      if (event.type === "scroll" && automaticReadHolds.has(id)) return;
      automaticReadHolds.delete(id);
      markViewedConversationRead(() => isDesktop() ? nativeFocused.current : document.hasFocus(), pendingReads.current);
    };
    for (const type of ["pointerdown", "keydown", "wheel", "scroll"]) document.addEventListener(type, resumeReading, { capture: true, passive: true });
    return () => { for (const type of ["pointerdown", "keydown", "wheel", "scroll"]) document.removeEventListener(type, resumeReading, true); };
  }, []);
  useEffect(() => {
    const restore = (state: ReturnType<typeof useAppStore.getState>) => {
      const owner = browserOwnerId(state);
      if (!owner) return;
      const layout = readBrowserWorkbench(owner)?.layout;
      if (layout) useAppStore.setState(layout);
    };
    const isInitialWorkbenchInit = (
      state: ReturnType<typeof useAppStore.getState>,
      previous: ReturnType<typeof useAppStore.getState>,
    ) => Boolean(
      state.conversationId
      && state.conversationId === previous.conversationId
      && !previous.conversationWorkbenchStates[state.conversationId]
      && state.conversationWorkbenchStates[state.conversationId],
    );
    const initialState = useAppStore.getState();
    if (!initialState.conversationId || !initialState.conversationWorkbenchStates[initialState.conversationId]) {
      restore(initialState);
    }
    return useAppStore.subscribe((state, previous) => {
      if (browserOwnerId(state) !== browserOwnerId(previous)) {
        saveBrowserWorkbenchLayout(previous);
        if (!state.conversationId || !state.conversationWorkbenchStates[state.conversationId]) restore(state);
      } else if (isInitialWorkbenchInit(state, previous)) {
        restore(state);
      } else if (state.rightPanelOpen !== previous.rightPanelOpen || state.rightPanelExpanded !== previous.rightPanelExpanded
        || state.rightStackTab !== previous.rightStackTab || state.rightStackTabLocked !== previous.rightStackTabLocked) {
        saveBrowserWorkbenchLayout(state);
      }
    });
  }, []);
  useEffect(() => {
    const navigation = window.__MINICODE_RUNTIME__?.initialNavigation;
    if (!navigation?.popout || !navigation.workspaceRoot) return;
    const current = useAppStore.getState();
    if (current.isConnected && !current.conversationId) current.setWorkingDirectory(navigation.workspaceRoot);
    return useAppStore.subscribe((state, previous) => {
      if (state.isConnected && !previous.isConnected && !state.conversationId) state.setWorkingDirectory(navigation.workspaceRoot!);
    });
  }, []);
  useEffect(() => {
    const target = window.__MINICODE_RUNTIME__?.initialNavigation?.settingsTarget;
    if (!target) return;
    const openTarget = () => {
      const state = useAppStore.getState();
      if (!state.isConnected || !state.workingDirectory || initialSettingsTargetOpened.current) return;
      initialSettingsTargetOpened.current = true;
      void openManagedSettingsTarget({ kind: "config", hostId: runtime()?.remoteHost?.id ?? "local", workspaceRoot: null,
        scopeId: target.scopeId })?.catch(error => pushToast(error instanceof Error ? error.message : String(error), "error"));
    };
    openTarget();
    return useAppStore.subscribe(openTarget);
  }, []);
  useEffect(() => installDesktopVoiceControl(), []);
  useEffect(() => {
    if (isDesktop()) return;
    const readViewedConversation = () => markViewedConversationRead(() => document.hasFocus(), pendingReads.current);
    const focusReader = () => {
      const id = useAppStore.getState().conversationId;
      if (id) automaticReadHolds.delete(id);
      readViewedConversation();
    };
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.conversationId !== previous.conversationId && state.conversationId) automaticReadHolds.delete(state.conversationId);
      if (state.conversations !== previous.conversations || state.conversationId !== previous.conversationId
        || state.settingsOpen !== previous.settingsOpen || state.modelsOpen !== previous.modelsOpen || state.pendingConversationSwitchId !== previous.pendingConversationSwitchId
        || state.conversationHydration !== previous.conversationHydration
        || state.isConnected !== previous.isConnected) readViewedConversation();
      if (state.appMode !== previous.appMode || state.workbenchLayout !== previous.workbenchLayout || state.panelSlots !== previous.panelSlots) requestAnimationFrame(readViewedConversation);
    });
    window.addEventListener("focus", focusReader);
    document.addEventListener("visibilitychange", readViewedConversation);
    readViewedConversation();
    return () => {
      unsubscribe(); window.removeEventListener("focus", focusReader);
      document.removeEventListener("visibilitychange", readViewedConversation);
    };
  }, []);
  useEffect(() => {
    const consumeProviderSettings = () => { void consumeDictationProviderSettings().catch(error => pushToast(error instanceof Error ? error.message : String(error), "error")); };
    const toggleSummary = () => {
      const store = useAppStore.getState();
      store.setContextCardPinned(store.contextCardCollapsed || !store.contextCardPinned);
    };
    const navigateThread = (direction: -1 | 1) => {
      const store = useAppStore.getState();
      const chats = store.conversations.filter(chat => !chat.archived);
      const current = chats.findIndex(chat => chat.id === store.conversationId);
      const target = chats[current + direction];
      if (target) void store.requestConversationSwitch(target.id);
    };
    const openCommandMenu = () => {
      const store = useAppStore.getState();
      if (
        !isTopLevelModalOpen(store)
        && !isModalTarget(document.activeElement)
        && isVisibleTerminalFocused()
        && store.shortcutBindings.commandPalette.some(binding => bindingMatchesTerminalClear(binding))
      ) {
        window.dispatchEvent(new Event("clear-active-terminal"));
        return;
      }
      if (!store.commandPaletteOpen) store.toggleCommandPalette();
    };
    const findInActivePane = (action: "find" | "find-next" | "find-previous") => {
      const store = useAppStore.getState();
      if (store.settingsOpen) {
        if (action === "find") window.dispatchEvent(new Event("settings:request-search"));
        return;
      }
      if (store.modelsOpen) return;
      const editor = store.appMode === "code" && store.panelSlots.find(slot => slot.focused)?.kind === "editor"
        && !document.activeElement?.closest(".mc-sidebar-right");
      window.dispatchEvent(new Event(editor ? `editor:${action}` : action === "find" ? "chat:request-search" : `chat:${action}`));
    };
    const handlers: Record<string, (event: Event) => void> = {
      ...Object.fromEntries(THREAD_ACTION_IDS.map(action => [THREAD_ACTION_EVENTS[action], () => {
        if (isTopLevelModalOpen(useAppStore.getState()) || isModalTarget(document.activeElement)) return;
        const owner = captureThreadActionOwner();
        if (owner) void executeThreadAction(action, owner);
      }])),
      "undo-app-action": () => {
        if (routeQueuedMessageHistory("undo") === "native") void window.__MINICODE_RUNTIME__!.desktop!.menu.execute("nativeTextUndo");
      },
      "redo-app-action": () => {
        if (routeQueuedMessageHistory("redo") === "native") void window.__MINICODE_RUNTIME__!.desktop!.menu.execute("nativeTextRedo");
      },
      "new-conversation": () => {
        const store = useAppStore.getState();
        store.startConversationDraft(currentNewConversationOptions(store));
      },
      "quick-chat": () => {
        useAppStore.getState().startConversationDraft({ appMode: "cowork", bindWorkspace: false });
      },
      "open-settings": (event: Event) => {
        if ((event as CustomEvent<{ tab?: "provider" }>).detail?.tab === "provider") consumeProviderSettings();
        else openSettings();
      },
      "open-pets-settings": () => openSettings("pets"),
      "new-project": () => {
        const store = useAppStore.getState();
        if (store.settingsOpen) store.toggleSettings();
        useAppStore.setState({ modelsOpen: false, skillsMarketplaceOpen: false, projectEditTarget: "create" });
      },
      "open-browser-tab": openNewBrowserTab,
      "focus-browser-address-bar": focusBrowserAddressBar,
      "toggle-terminal": () => {
        useAppStore.getState().toggleTerminal();
      },
      "toggle-bottom-panel": () => {
        const store = useAppStore.getState();
        if (!store.dockCollapsed) store.closeBottomDock();
        else store.openBottomTab(store.appMode === "code" ? store.activeBottomTab : "terminal");
      },
      "toggle-file-tree": () => {
        const store = useAppStore.getState();
        if (store.appMode === "code") store.setEditorExplorerOpen(!store.editorExplorerOpen);
        else if (store.rightPanelOpen && store.rightStackTab === "files") store.toggleRightPanel();
        else store.setRightStackTab("files");
      },
      "toggle-pinned-summary": toggleSummary,
      "toggle-side-panel": toggleChangesPanel,
      "toggle-sidebar": () => {
        const store = useAppStore.getState();
        store.toggleLeftSidebar();
      },
      "toggle-context": () => {
        const store = useAppStore.getState();
        if (store.rightPanelOpen && store.rightStackTab === "tasks") store.toggleRightPanel();
        else store.setRightStackTab("tasks");
      },
      "open-import-modal": () => {
        void openWorkspaceFolder();
      },
      "open-command-menu": openCommandMenu,
      "search-chats": openCommandMenu,
      "search-files": () => {
        const store = useAppStore.getState();
        if (!store.quickOpenVisible) store.toggleQuickOpen();
      },
      "open-shortcuts": () => {
        const store = useAppStore.getState();
        if (!store.shortcutsHelpOpen) store.toggleShortcutsHelp();
      },
      "find-in-thread": () => findInActivePane("find"),
      "find-next-in-thread": () => findInActivePane("find-next"),
      "find-previous-in-thread": () => findInActivePane("find-previous"),
      "previous-thread": () => navigateThread(-1),
      "next-thread": () => navigateThread(1),
      "image-preview-zoom": event => dispatchImagePreviewZoomCommand((event as CustomEvent<ImagePreviewZoomCommand>).detail),
      "open-extensions-marketplace": () => {
        const store = useAppStore.getState();
        if (!store.skillsMarketplaceOpen) store.toggleSkillsMarketplace();
        useAppStore.setState({ skillsMarketplaceTab: "plugins" });
      },
    };

    const listener = (e: Event) => {
      const handler = handlers[e.type];
      if (handler) handler(e);
    };

    for (const event of Object.keys(handlers)) {
      window.addEventListener(event, listener);
    }
    consumeProviderSettings();
    const desktopRuntime = window.__MINICODE_RUNTIME__?.desktop;
    let lastMenuState = "";
    const updateMenuState = () => {
      if (!desktopRuntime) return;
      const state = useAppStore.getState();
      const workspaceVisible = !state.settingsOpen && !state.modelsOpen && !state.skillsMarketplaceOpen && !state.projectsOpen;
      const menuState = {
        terminalEnabled: workspaceVisible && state.isConnected && Boolean(state.conversationId) && !state.pendingConversationSwitchId,
        bottomPanelToggleEnabled: workspaceVisible,
        newProjectEnabled: !state.pendingConversationSwitchId,
        editorFocused: isEditorTextFocused(),
        imagePreviewOpen: imagePreviewIsOpen(),
        accelerators: nativeMenuAccelerators(state.shortcutBindings),
        acceleratorBindings: nativeMenuBindings(state.shortcutBindings),
        shortcutOverrides: shortcutKeymapActions(state.shortcutKeymap),
        shortcutRecording: Boolean(document.querySelector('[data-shortcut-recording="true"]')),
        workspaceRoot: state.workingDirectory,
      };
      const serialized = JSON.stringify(menuState);
      if (serialized === lastMenuState) return;
      lastMenuState = serialized;
      void desktopRuntime.menu.setState(menuState);
    };
    updateMenuState();
    const removeImagePreviewContext = subscribeImagePreviewContext(updateMenuState);
    const updateMenuAfterBlur = () => queueMicrotask(updateMenuState);
    document.addEventListener("focusin", updateMenuState);
    document.addEventListener("focusout", updateMenuAfterBlur);
    const removeMenuState = useAppStore.subscribe((state, previous) => {
      if (state.appMode !== previous.appMode || state.isConnected !== previous.isConnected
        || state.conversationId !== previous.conversationId || state.pendingConversationSwitchId !== previous.pendingConversationSwitchId
        || state.workingDirectory !== previous.workingDirectory
        || state.settingsOpen !== previous.settingsOpen || state.modelsOpen !== previous.modelsOpen || state.skillsMarketplaceOpen !== previous.skillsMarketplaceOpen
        || state.projectsOpen !== previous.projectsOpen || state.shortcutBindings !== previous.shortcutBindings
        || state.shortcutKeymap !== previous.shortcutKeymap) updateMenuState();
    });
    const observeShortcutRecording = new MutationObserver(updateMenuState);
    observeShortcutRecording.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-shortcut-recording"], childList: true });
    let isNativeWindowFocused = false;
    const hideViewedNotifications = () => {
      const state = useAppStore.getState();
      const conversationId = state.conversationId;
      if (conversationId && desktopNotificationConversationVisible(conversationId, conversationId, state.settingsOpen || state.modelsOpen, state.pendingConversationSwitchId)) {
        void desktopRuntime?.hideNotifications({ conversationId, onlyIfFocused: true });
        markViewedConversationRead(() => isNativeWindowFocused, pendingReads.current);
      }
    };
    const removeNotificationOwner = useAppStore.subscribe((state, previous) => {
      if (state.conversationId !== previous.conversationId && state.conversationId) automaticReadHolds.delete(state.conversationId);
      if (state.conversationId !== previous.conversationId || state.settingsOpen !== previous.settingsOpen || state.modelsOpen !== previous.modelsOpen || state.pendingConversationSwitchId !== previous.pendingConversationSwitchId
        || state.conversations !== previous.conversations || state.isConnected !== previous.isConnected
        || state.conversationHydration !== previous.conversationHydration) hideViewedNotifications();
      if (state.appMode !== previous.appMode || state.workbenchLayout !== previous.workbenchLayout || state.panelSlots !== previous.panelSlots || state.skillsMarketplaceOpen !== previous.skillsMarketplaceOpen) requestAnimationFrame(hideViewedNotifications);
    });
    const updateNativeFocus = (state: { isFocused: boolean }) => {
      if (state.isFocused && !isNativeWindowFocused) {
        const id = useAppStore.getState().conversationId;
        if (id) automaticReadHolds.delete(id);
      }
      isNativeWindowFocused = state.isFocused;
      nativeFocused.current = state.isFocused;
      if (state.isFocused) hideViewedNotifications();
    };
    const removeWindowFocus = desktopRuntime?.windowControls.onStateChanged(updateNativeFocus);
    void desktopRuntime?.windowControls.getState().then(updateNativeFocus);
    document.addEventListener("visibilitychange", hideViewedNotifications);
    const removeBrowserListener = onEmbeddedBrowserEvent((event) => {
      projectBrowserRequestEvent(event);
      if (event.type === "presentation-requested") presentExistingBrowserPage(event);
      if (event.type === "closed") discardClosedBrowserPresentation(event);
    });
    const removeBrowserPresentationState = useAppStore.subscribe(discardInactiveBrowserPresentation);
    const removeDeepLinkListener = desktopRuntime?.onDeepLink(async (payload) => {
      if (!payload?.id || !payload.target) return;
      if (payload.target.kind === "conversation" && payload.target.conversationId) {
        await useAppStore.getState().requestConversationSwitch(payload.target.conversationId);
      } else if (payload.target.kind === "file" && payload.target.path) {
        await useAppStore.getState().openEditorFile(payload.target.path, undefined, { exact: true, preview: false });
      } else if (payload.target.kind === "browser" && /^https?:\/\//i.test(payload.target.url)) {
        openWebInBrowser(payload.target.url);
      } else if (payload.target.kind === "url" && /^https?:\/\//i.test(payload.target.url)) {
        await desktopRuntime.openExternal(payload.target.url);
      }
      await desktopRuntime.ackDeepLink(payload.id);
    });

    return () => {
      for (const event of Object.keys(handlers)) {
        window.removeEventListener(event, listener);
      }
      removeDeepLinkListener?.();
      removeMenuState();
      removeImagePreviewContext();
      observeShortcutRecording.disconnect();
      if (desktopRuntime) {
        const state = useAppStore.getState();
        void desktopRuntime.menu.setState({ terminalEnabled: false, bottomPanelToggleEnabled: false, newProjectEnabled: false, editorFocused: false, imagePreviewOpen: false,
          accelerators: nativeMenuAccelerators(state.shortcutBindings), acceleratorBindings: nativeMenuBindings(state.shortcutBindings), shortcutOverrides: shortcutKeymapActions(state.shortcutKeymap), shortcutRecording: false, workspaceRoot: state.workingDirectory });
      }
      document.removeEventListener("focusin", updateMenuState);
      document.removeEventListener("focusout", updateMenuAfterBlur);
      removeWindowFocus?.();
      removeNotificationOwner();
      document.removeEventListener("visibilitychange", hideViewedNotifications);
      removeBrowserListener?.();
      removeBrowserPresentationState();
    };
  }, []);
};
