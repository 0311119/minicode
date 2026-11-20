import { useI18n } from "../i18n";
import { Clock, ClockFill, Folder, House, HouseOutline, MoreHorizontal, Plugin, PluginFill, Settings } from "../lib/codex-source-icons";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppStore } from "../stores";
import { closeAutomations, openAutomations, useAutomationsPageState } from "../lib/automations-navigation";
import { ContextMenu } from "../components/ContextMenu";
import { openPreferredWebLink } from "../lib/open-preferred-target";
import { desktop, type DesktopPetState } from "../desktop/runtime";
import { SourcePetIcon } from "../pets/SourcePetIcon";
import { MenuSourceIcon } from "../lib/menu-source-icons";
import { formatShortcut } from "../lib/keyboard-shortcuts";
import { pushToast } from "../overlays/ToastContainer";
import "./ShellMenus.css";

export function NavigationRail({ onExpandSidebar }: { onExpandSidebar?: () => void }) {
  const { t: tr } = useI18n();
  const settingsOpen = useAppStore((state) => state.settingsOpen);
  const { open: automationsOpen } = useAutomationsPageState();
  const marketplaceOpen = useAppStore((state) => state.skillsMarketplaceOpen);
  const marketplaceReturnTarget = useAppStore((state) => state.skillsMarketplaceReturnTarget);
  const appMode = useAppStore((state) => state.appMode);
  const projectsOpen = useAppStore((state) => state.projectsOpen);
  const fallbackDestination = automationsOpen ? "automations" : projectsOpen ? "projects" : appMode !== "code" ? "home" : null;
  const destination = automationsOpen ? "automations" : marketplaceOpen ? "plugins" : projectsOpen ? "projects" : appMode !== "code" ? "home" : null;
  const retainsDestination = settingsOpen || marketplaceOpen && marketplaceReturnTarget === "settings";
  const lastDestination = useRef(retainsDestination ? fallbackDestination : destination);
  useLayoutEffect(() => {
    if (!retainsDestination) lastDestination.current = destination;
  }, [destination, retainsDestination]);
  const railDestination = retainsDestination ? lastDestination.current : destination;
  const HomeIcon = railDestination === "home" ? House : HouseOutline;
  const AutomationsIcon = railDestination === "automations" ? ClockFill : Clock;
  const PluginsIcon = railDestination === "plugins" ? PluginFill : Plugin;
  const settingsShortcut = useAppStore(state => state.shortcutBindings.settings);
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<{ x: number; y: number } | null>(null);
  const profileTrigger = useRef<HTMLButtonElement>(null);
  const pets = desktop()?.pets;
  const [petState, setPetState] = useState<DesktopPetState>();
  useEffect(() => {
    if (!pets) return;
    let current = true;
    let receivedState = false;
    const unsubscribe = pets.onStateChanged(state => { receivedState = true; if (current) setPetState(state); });
    void pets.getState().then(state => { if (current && !receivedState) setPetState(state); }).catch(error => { if (current) pushToast(String(error), "error"); });
    return () => { current = false; unsubscribe(); };
  }, [pets]);
  const showWorkspace = () => {
    closeAutomations();
    const state = useAppStore.getState();
    if (state.settingsOpen) state.toggleSettings();
    useAppStore.setState({ skillsMarketplaceOpen: false, skillsMarketplaceReturnTarget: "app", projectsOpen: false });
  };
  const showChat = () => {
    showWorkspace();
    useAppStore.getState().setAppMode("cowork");
  };
  const showSettings = (tab: "workspaceGit" | "general") => {
    const state = useAppStore.getState();
    state.setSettingsTab(tab);
    if (!state.settingsOpen) state.toggleSettings();
  };
  return <nav className="mc-navigation-rail" aria-label={tr("应用导航")} onDoubleClick={event => {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof Element) || !event.currentTarget.contains(target)
      || target.closest('button, a, input, select, textarea, [role="button"], [role="link"], [role="menuitem"], [contenteditable="true"]')) return;
    onExpandSidebar?.();
  }}>
    <div className="mc-navigation-rail-main">
      <button type="button" title={tr("首页")} aria-label={tr("首页")} aria-current={railDestination === "home" ? "page" : undefined} onClick={showChat}><HomeIcon size={20} /></button>
      <button type="button" title={tr("定时任务")} aria-label={tr("定时任务")} aria-current={railDestination === "automations" ? "page" : undefined} onClick={openAutomations}><AutomationsIcon size={20} /></button>
      <button type="button" title={tr("插件")} aria-label={tr("插件")} aria-current={railDestination === "plugins" ? "page" : undefined} onClick={() => {
        closeAutomations();
        const state = useAppStore.getState();
        useAppStore.setState({ projectsOpen: false });
        if (state.settingsOpen) state.toggleSettings();
        if (!state.skillsMarketplaceOpen) state.toggleSkillsMarketplace("app", "plugins");
        else useAppStore.setState({ skillsMarketplaceTab: "plugins", skillsMarketplaceSelectedPluginId: null, skillsMarketplaceReturnTarget: "app" });
      }}><PluginsIcon size={20} /></button>
      <div className="mc-navigation-rail-more">
        <button type="button" title={tr("探索")} aria-label={tr("探索")} aria-current={railDestination === "projects" ? "page" : undefined} aria-haspopup="menu" aria-expanded={Boolean(moreMenu)} onClick={(event) => { const bounds = event.currentTarget.getBoundingClientRect(); setSettingsMenu(null); setMoreMenu(moreMenu ? null : { x: bounds.right + 4, y: bounds.top }); }}><MoreHorizontal size={20} /></button>
        {moreMenu && <ContextMenu position={moreMenu} onClose={() => setMoreMenu(null)} items={[
          { label: tr("项目"), icon: <Folder size={15} />, onClick: () => { showWorkspace(); useAppStore.setState({ projectsOpen: true }); } },
        ]} />}
      </div>
    </div>
    <button ref={profileTrigger} type="button" title={tr("打开个人资料菜单")} aria-label={tr("打开个人资料菜单")} className="mc-navigation-rail-settings" aria-haspopup="menu" aria-expanded={Boolean(settingsMenu)} onClick={event => {
      const bounds = event.currentTarget.getBoundingClientRect(); setMoreMenu(null);
      setSettingsMenu(settingsMenu ? null : { x: bounds.right + 4, y: bounds.bottom });
    }}><Settings size={20} /></button>
    {settingsMenu && <ContextMenu className="mc-profile-menu-rail" position={settingsMenu} anchor={profileTrigger.current!} returnFocusTo={profileTrigger.current!}
      side="right" align="end" alignOffset={-4} onClose={()=>setSettingsMenu(null)} items={[
      ...(pets && petState ? [{ label: tr(petState.miniOpen ? "隐藏虚拟宠物" : "显示虚拟宠物"), icon: <SourcePetIcon active={petState.miniOpen} />,
        onClick: () => { void pets.update({ petVisible: !petState.miniOpen }).catch(error => pushToast(String(error), "error")); } }] : []),
      {label:tr("设置"),icon:<MenuSourceIcon kind="settings" />,shortcut:formatShortcut(settingsShortcut),onClick:()=>showSettings("general")},
      {label:"",separator:true},
      {label:tr("帮助"),icon:<MenuSourceIcon kind="help" />,alignToParentBottom:true,submenuClassName:"mc-profile-help-menu",submenu:[
        {label:tr("新增内容"),icon:<MenuSourceIcon kind="whats-new" />,onClick:()=>{void openPreferredWebLink("https://developers.openai.com/codex/changelog");}},
        {label:"",separator:true},
        {label:tr("键盘快捷键"),icon:<MenuSourceIcon kind="shortcuts" />,onClick:()=>useAppStore.getState().toggleShortcutsHelp()},
        {label:tr("使用指南"),icon:<MenuSourceIcon kind="guide" />,onClick:()=>{void openPreferredWebLink("https://learn.chatgpt.com/docs/quickstart");}},
      ]},
    ]} />}
  </nav>;
}
