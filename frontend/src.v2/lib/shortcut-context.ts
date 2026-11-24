import type { AppStore } from "../stores/types";
import { capabilityFeatureEnabled } from "../protocol/capabilities";
import { shortcutChords } from "./keyboard-shortcuts";

const EDITABLE_SHORTCUT_TARGET = "input,textarea,select,[contenteditable='true'],[data-composer-input],.composer-container,[data-codex-composer],.xterm,[data-codex-terminal]";
const TERMINAL_SHORTCUT_TARGET = ".xterm,[data-codex-terminal]";

export const shortcutEventWithin = (event: Event, selector: string): boolean =>
  event.target instanceof Element && event.target.closest(selector) !== null
  || event.composedPath().some(target => target instanceof Element && target.closest(selector) !== null);

/** Native webview sequences and typing keys yield to editors, composers and terminals. */
export const shortcutBindingAllowedInContext = (event: KeyboardEvent, binding: string): boolean => {
  if (!shortcutEventWithin(event, EDITABLE_SHORTCUT_TARGET)) return true;
  const chords = shortcutChords(binding);
  if (chords.length !== 1) return false;
  const tokens = chords[0].split("+");
  if (tokens.some(token => ["Mod", "Ctrl", "Control", "Command", "Cmd", "Super", "Alt", "Option"].includes(token))) return true;
  return tokens.some(token => /^F(?:[1-9]|1\d|2[0-4])$/i.test(token)) && !shortcutEventWithin(event, TERMINAL_SHORTCUT_TARGET);
};

export const isModalTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement
  && Boolean(target.closest("[role='dialog'], .modal-content, .overlay-backdrop, .settings-workspace"));

export const isTopLevelModalOpen = (state: AppStore): boolean =>
  state.commandPaletteOpen || state.quickOpenVisible || state.settingsOpen || state.modelsOpen
  || state.shortcutsHelpOpen || state.liveArtifactsOpen
  || (state.agentEditorOpen && capabilityFeatureEnabled(state.runtimeCapabilities, "agent_editor", true));
