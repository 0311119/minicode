import { useI18n } from "../i18n";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { SettingsSourceIcon } from "./SettingsSourceIcon";
import { SettingsHotkeySourceIcon } from "./SettingsHotkeySourceIcon";
import "./ShortcutsTab.css";
import { findShortcutConflict, formatShortcutForDisplay, hasNumberShortcutConflicts, isCodeShortcut, nativeShortcutOverrides, shortcutFromEvent, shortcutsEqual, SETTINGS_SHORTCUT_DEFINITIONS, type ShortcutActionId } from "../lib/keyboard-shortcuts";
import { useAppStore } from "../stores";
import { showConfirm } from "./DialogService";
import { SelectMenu } from "../components/SelectMenu";
import { useDesktopPreferences } from "../hooks/useDesktopPreferences";
import { isDesktop } from "../desktop/runtime";
import type { ExternalBrowserLinkShortcut, PrimaryNumberShortcutTarget } from "../lib/shortcut-navigation";

export const ShortcutsTab = ({ searchTarget, active = true, toolbarHost }: { searchTarget?: string; active?: boolean; toolbarHost?: HTMLElement | null }) => {
  const { t: tr, locale } = useI18n();
  const { preferences, update } = useDesktopPreferences();
  const [savingPreferences, setSavingPreferences] = useState(false);
  const mac = /Mac/i.test(navigator.platform);
  const primary = mac ? "⌘" : "Ctrl+";
  const secondary = mac ? "⌃" : "Alt+";
  const copy = locale === "en-US" ? {
    number: "Number shortcuts", tabs: `${primary}1–9 for Tabs`, chats: `${primary}1–9 for Chats`,
    numberDescription: `Use ${primary}1–9 to switch ${preferences?.primaryNumberShortcutTarget === "sidebar" ? "chats" : "tabs"} and ${secondary}1–9 to switch ${preferences?.primaryNumberShortcutTarget === "sidebar" ? "tabs" : "chats"}`,
    external: "Open web link in default browser", externalDescription: "Hold the assigned keys while clicking a web link to open it in your default system browser",
    unassigned: "Unassigned", conflicts: "Some number shortcuts are already assigned to other actions",
  } : {
    number: "数字快捷键", tabs: `${primary}1–9 切换标签页`, chats: `${primary}1–9 选择聊天`,
    numberDescription: `使用 ${primary}1–9 切换${preferences?.primaryNumberShortcutTarget === "sidebar" ? "聊天" : "标签页"}，使用 ${secondary}1–9 切换${preferences?.primaryNumberShortcutTarget === "sidebar" ? "标签页" : "聊天"}`,
    external: "在默认浏览器中打开网页链接", externalDescription: "按住指定按键并点击网页链接，即可在系统默认浏览器中打开。",
    unassigned: "未分配", conflicts: "部分数字快捷键已分配给其他操作",
  };
  const externalLabels: Record<ExternalBrowserLinkShortcut, string> = {
    unassigned: copy.unassigned, primary: mac ? "⌘+Click" : "Ctrl+Click", alt: mac ? "⌥+Click" : "Alt+Click",
    primaryShift: mac ? "⇧⌘+Click" : "Ctrl+Shift+Click",
  };
  const savePreference = async (patch: { primaryNumberShortcutTarget?: PrimaryNumberShortcutTarget; externalBrowserLinkShortcut?: ExternalBrowserLinkShortcut }) => {
    setSavingPreferences(true);
    try { await update(patch); }
    finally { setSavingPreferences(false); }
  };
  const [query, setQuery] = useState("");
  const [byKeystrokes, setByKeystrokes] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [recording, setRecording] = useState<{ action: ShortcutActionId; index: number } | null>(null);
  const [error, setError] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const bindings = useAppStore(state => state.shortcutBindings);
  const appMode = useAppStore(state => state.appMode);
  const setShortcutBinding = useAppStore(state => state.setShortcutBinding);
  const resetShortcutBindings = useAppStore(state => state.resetShortcutBindings);
  useEffect(() => { if (searchTarget) { setQuery(searchTarget); setByKeystrokes(false); } }, [searchTarget]);
  useEffect(() => { if (!active) { setRecording(null); setError(""); setSearchFocused(false); } }, [active]);
  const normalizedQuery = query.trim().toLowerCase();
  const showPreference = (text: string) => isDesktop() && preferences !== null && !byKeystrokes
    && (!normalizedQuery || text.toLowerCase().includes(normalizedQuery));
  const showNumberPreference = showPreference(`${copy.number} ${copy.numberDescription} ${copy.tabs} ${copy.chats}`);
  const showExternalPreference = showPreference(`${copy.external} ${copy.externalDescription} ${externalLabels[preferences?.externalBrowserLinkShortcut ?? "primary"]}`);
  const customized = nativeShortcutOverrides(bindings);
  const showReset = customized.length > 0 || isDesktop() && preferences !== null
    && (preferences.primaryNumberShortcutTarget !== "tabs" || preferences.externalBrowserLinkShortcut !== "primary");
  const shortcuts = useMemo(() => SETTINGS_SHORTCUT_DEFINITIONS
    .filter(shortcut => appMode === "code" || !isCodeShortcut(shortcut.id))
    .map(shortcut => ({ ...shortcut, label: tr(shortcut.label), description: tr(shortcut.description) }))
    .filter(shortcut => !normalizedQuery || (byKeystrokes
      ? bindings[shortcut.id].some(binding => shortcutsEqual(binding, query))
      : `${shortcut.id} ${"nativeId" in shortcut ? shortcut.nativeId : ""} ${shortcut.label} ${shortcut.description} ${shortcut.action} ${formatShortcutForDisplay(bindings[shortcut.id])}`.toLowerCase().includes(normalizedQuery))),
  [appMode, bindings, byKeystrokes, normalizedQuery, query, tr]);

  const cancel = () => { setRecording(null); setError(""); };
  useEffect(() => {
    if (!recording || !active) return;
    const capture = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") { cancel(); return; }
      if ((event.key === "Backspace" || event.key === "Delete") && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        setShortcutBinding(recording.action, "", recording.index); cancel(); return;
      }
      const binding = shortcutFromEvent(event);
      if (!binding) return;
      if (!binding.split("+").some(token => ["Mod", "Ctrl", "Command", "Alt"].includes(token)) && !/^F\d+$/.test(event.key)) {
        setError(tr("快捷键需要 Ctrl/Cmd、Alt 或功能键。")); return;
      }
      const conflict = findShortcutConflict(bindings, recording.action, binding);
      if (conflict) { setError(tr("已用于“{v0}”。", { v0: tr(conflict.label) })); return; }
      setShortcutBinding(recording.action, binding, recording.index);
      cancel();
    };
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [active, bindings, recording, setShortcutBinding, tr]);

  const reset = async () => {
    if (!await showConfirm({ title: tr("重置所有键盘快捷键？"), message: tr("这将丢弃所有自定义快捷键并恢复默认设置。"), confirmLabel: tr("重置全部"), danger: true })) return;
    setSavingPreferences(true); cancel();
    try {
      if (isDesktop() && preferences?.primaryNumberShortcutTarget !== "tabs") await update({ primaryNumberShortcutTarget: "tabs" });
      resetShortcutBindings();
      if (isDesktop() && preferences) await update({ externalBrowserLinkShortcut: "primary" });
    } finally { setSavingPreferences(false); }
  };
  const resetAction = <button type="button" className="settings-action-button settings-shortcut-reset" disabled={!active || savingPreferences}
    onClick={() => void reset()}>{tr("全部恢复默认")}</button>;
  const externalPreference = showExternalPreference && <div className="settings-shortcut-row settings-shortcut-external-row">
    <span className="settings-shortcut-copy"><span className="settings-shortcut-action">{copy.external}</span><span className="settings-shortcut-description">{copy.externalDescription}</span></span>
    <div className="settings-shortcut-bindings settings-shortcut-external-control"><SelectMenu ariaLabel={copy.external} className="settings-select settings-select-regular settings-shortcut-external-select" align="end" menuWidth={240}
      disabled={!active || !preferences || savingPreferences} value={preferences?.externalBrowserLinkShortcut ?? "primary"}
      onValueChange={value => void savePreference({ externalBrowserLinkShortcut: value as ExternalBrowserLinkShortcut })}>
      {(["unassigned", "primary", "alt", "primaryShift"] as const).map(value => <option key={value} value={value}>{externalLabels[value]}</option>)}
    </SelectMenu></div>
  </div>;

  return <>
    {toolbarHost && active && showReset && createPortal(resetAction, toolbarHost)}
    <section className="settings-group settings-shortcuts">
      <div className="settings-section-heading settings-section-heading-row">
        <label className="settings-shortcut-search">
          <Search aria-hidden="true" />
          <input ref={searchRef} value={byKeystrokes ? formatShortcutForDisplay(query) : query} readOnly={byKeystrokes}
            onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
            data-shortcut-recording={active && byKeystrokes && searchFocused ? "true" : undefined}
            onChange={event => setQuery(event.currentTarget.value)} placeholder={tr(byKeystrokes ? "请按快捷键搜索" : "搜索快捷键")}
            aria-label={tr(byKeystrokes ? "请按快捷键搜索" : "搜索快捷键")}
            onKeyDown={event => {
              if (!byKeystrokes || event.nativeEvent.isComposing || event.repeat) return;
              event.preventDefault(); event.stopPropagation();
              if (event.key === "Escape") { setQuery(""); setByKeystrokes(false); return; }
              const chord = shortcutFromEvent(event.nativeEvent); if (chord) setQuery(chord);
            }} />
          {query && <button type="button" className="settings-shortcut-search-action" aria-label={tr("清除搜索")} onClick={() => { setQuery(""); searchRef.current!.focus(); }}><X size={14} /></button>}
          <button type="button" className="settings-shortcut-search-action" aria-label={tr("按键搜索")} title={tr("按键搜索")}
            aria-pressed={byKeystrokes} onMouseDown={event => event.preventDefault()}
            onClick={() => { cancel(); setQuery(""); setByKeystrokes(!byKeystrokes); searchRef.current!.focus(); }}><SettingsSourceIcon icon="shortcuts" size={16} /></button>
        </label>
      </div>
      {showNumberPreference && <div className="settings-card settings-shortcut-preference"><div className="settings-row">
        <div className="settings-row-copy"><div className="settings-row-title">{copy.number}</div><div className="settings-row-description">{copy.numberDescription}</div>
          {hasNumberShortcutConflicts(bindings, preferences!.primaryNumberShortcutTarget, appMode === "code") && <div className="settings-row-description">{copy.conflicts}</div>}</div>
        <SelectMenu ariaLabel={copy.number} className="settings-select settings-select-regular" align="end" menuWidth={240} disabled={!active || !preferences || savingPreferences}
          value={preferences!.primaryNumberShortcutTarget} onValueChange={value => void savePreference({ primaryNumberShortcutTarget: value as PrimaryNumberShortcutTarget })}>
          <option value="tabs">{copy.tabs}</option><option value="sidebar">{copy.chats}</option>
        </SelectMenu>
      </div></div>}
      {error && <div className="settings-shortcut-error" role="alert">{error}</div>}
      {(shortcuts.length > 0 || showExternalPreference) && <div className="settings-card settings-shortcuts-card">
        {shortcuts.map(shortcut => <Fragment key={shortcut.id}>
          <div className="settings-shortcut-row" data-shortcut-id={shortcut.id}>
            <span className="settings-shortcut-copy"><span className="settings-shortcut-action">{shortcut.label}</span>{shortcut.description !== shortcut.label && <span className="settings-shortcut-description">{shortcut.description}</span>}</span>
            <div className="settings-shortcut-bindings">{(bindings[shortcut.id].length ? bindings[shortcut.id] : [""]).map((binding, index) => {
              const capturing = recording?.action === shortcut.id && recording.index === index;
              return <div className="settings-shortcut-slot" key={index}>
                {capturing ? <><input autoFocus readOnly className="settings-shortcut-capture" aria-label={tr("编辑 {v0}", { v0: shortcut.label })}
                  data-shortcut-recording={active ? "true" : undefined} placeholder={tr("请按快捷键")} onBlur={cancel} /><button type="button" className="settings-action-button settings-shortcut-cancel" onMouseDown={event => event.preventDefault()} onClick={cancel}>{tr("取消")}</button></>
                  : <><div className="settings-shortcut-key-value"><kbd data-unassigned={!binding}>{formatShortcutForDisplay(binding) || tr("未分配")}</kbd>
                    <button type="button" className="settings-shortcut-binding" aria-label={tr("编辑 {v0}", { v0: shortcut.label })} disabled={!active || savingPreferences}
                      onClick={() => { setRecording({ action: shortcut.id, index }); setError(""); }}><SettingsHotkeySourceIcon icon="pencil" /></button></div>
                    {binding && <button type="button" className="settings-shortcut-delete" title={tr("删除绑定")} aria-label={tr("删除 {v0} 快捷键", { v0: shortcut.label })} disabled={!active || savingPreferences}
                      onClick={() => setShortcutBinding(shortcut.id, "", index)}><SettingsHotkeySourceIcon icon="trash" /></button>}</>}
              </div>;
            })}</div>
          </div>
          {shortcut.id === "browserTab" && externalPreference}
        </Fragment>)}
        {!shortcuts.some(shortcut => shortcut.id === "browserTab") && externalPreference}
      </div>}
      {shortcuts.length === 0 && !showExternalPreference && !showNumberPreference && <div className="settings-card"><div className="settings-empty-inline">{tr("没有匹配的快捷键。")}</div></div>}
    </section>
  </>;
};
