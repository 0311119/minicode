import { ArrowLeft, BookOpenText, Check, FolderOpen, Globe2, RefreshCw, Search, Settings } from "../lib/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { useAppStore } from "../stores";
import type { MarketplaceSkill } from "../stores/types";
import { sendClientCommand } from "../protocol/ws-outbox";
import { authHeaders, errorMessageFromResponseText, fetchWithTimeout, LONG_HTTP_TIMEOUT_MS } from "../protocol/api";
import { SkillIcon } from "../components/SkillIcon";
import { ContextMenu, type ContextMenuItem } from "../components/ContextMenu";
import { isDesktop, pickDirectory } from "../desktop/runtime";
import { clearMarketplaceReturnFocus, consumeMarketplaceReturnFocus, openSettings } from "../lib/settings-navigation";
import { selectSkillForComposer } from "../lib/select-skill-for-composer";
import { readLS, writeLS } from "../stores/shared-helpers";
import { showPrompt } from "./DialogService";
import { PluginsTab } from "./PluginsTab";
import { InstalledSkillDetailsDialog } from "./InstalledSkillDetailsDialog";
import { SkillDetailsDialog, type SettingsSkill } from "./SkillDetailsDialog";
import { useSkillSettings } from "./useSkillSettings";
import { pushToast } from "./ToastContainer";
import { captureExtensionSettingsOwner, extensionSettingsOwnerMatches } from "../lib/extension-settings-events";
import "../styles/shared-controls.css";
import "./SkillsMarketplace.css";

type CatalogLoadError =
  | { kind: "raw"; message: string }
  | { kind: "openai_unavailable"; detail?: string }
  | { kind: "public_disabled" }
  | null;
type PublicSkill = MarketplaceSkill & { iconAsset?: string; shortDescription?: string };

export const SkillsMarketplace = () => {
  const { t } = useI18n();
  const open = useAppStore((s) => s.skillsMarketplaceOpen);
  const tab = useAppStore((s) => s.skillsMarketplaceTab);
  const leftSidebarVisible = useAppStore(state => state.leftSidebarWidth > 0);
  const returnTarget = useAppStore((s) => s.skillsMarketplaceReturnTarget);
  const returnSettingsTab = useAppStore((s) => s.skillsMarketplaceReturnSettingsTab);
  const pageRef = useRef<HTMLElement>(null);
  const returningToSettingsRef = useRef(false);
  const close = useCallback(() => {
    const targetTab = returnSettingsTab ?? tab;
    const captured = consumeMarketplaceReturnFocus();
    returningToSettingsRef.current = returnTarget === "settings";
    useAppStore.getState().toggleSkillsMarketplace();
    if (returnTarget === "settings") {
      openSettings(targetTab, {
        returnFocus: captured ? { tab: captured.tab ?? targetTab, element: captured.element, selector: captured.selector, fallbackSelector: captured.fallbackSelector } : {
          tab: targetTab,
          element: null,
          selector: targetTab === "computerUse" ? '[data-settings-tab="computerUse"] .settings-computer-use-plugin-details:not(:disabled)' : undefined,
          fallbackSelector: `[data-settings-tab="${targetTab}"] button:not(:disabled), [data-settings-tab="${targetTab}"] input:not(:disabled), [data-settings-tab="${targetTab}"] select:not(:disabled)`,
        },
      });
    }
  }, [returnSettingsTab, returnTarget, tab]);
  useEffect(() => {
    if (!open) {
      returningToSettingsRef.current = false;
      clearMarketplaceReturnFocus();
      return;
    }
    const trigger = document.activeElement as HTMLElement | null;
    const page = pageRef.current;
    page?.focus();
    return () => {
      if (returningToSettingsRef.current || useAppStore.getState().settingsOpen) {
        returningToSettingsRef.current = false;
        return;
      }
      if (page?.contains(document.activeElement) || document.activeElement === document.body) trigger?.focus();
    };
  }, [open]);
  const selectTab = (next: "plugins" | "skills") => useAppStore.setState({ skillsMarketplaceTab: next });
  return <main ref={pageRef} className="skills-workspace" data-sidebar-visible={leftSidebarVisible} aria-label={t("插件与技能")} tabIndex={-1} hidden={!open}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault(); event.stopPropagation(); close();
    }}>
    <header className="skills-workspace-toolbar" hidden={leftSidebarVisible}>
      <button type="button" className="skills-icon-button" hidden={leftSidebarVisible && returnTarget !== "settings"} onClick={close} aria-label={returnTarget === "settings" ? returnSettingsTab === "computerUse" ? t("返回电脑操控设置") : tab === "plugins" ? t("返回插件设置") : t("返回技能设置") : t("返回应用")}><ArrowLeft /></button>
      <div className="skills-product-tabs" role="tablist" aria-label={t("扩展")} onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? "plugins" : event.key === "End" ? "skills" : tab === "plugins" ? "skills" : "plugins";
        selectTab(next);
        event.currentTarget.querySelector<HTMLButtonElement>(`#extensions-tab-${next}`)?.focus();
      }}>
        {(["plugins", "skills"] as const).map((item) => <button key={item} type="button" role="tab" id={`extensions-tab-${item}`} aria-controls={`extensions-panel-${item}`} aria-selected={tab === item} tabIndex={tab === item ? 0 : -1} onClick={() => selectTab(item)}>{item === "plugins" ? t("插件") : t("技能")}</button>)}
      </div>
    </header>
    <div className="skills-workspace-scroll skills-workspace-plugin-panel" hidden={tab !== "plugins"} role="tabpanel" id="extensions-panel-plugins" aria-labelledby="extensions-tab-plugins">
      <PluginsTab catalog active={open && tab === "plugins"} />
    </div>
    <div className="skills-workspace-scroll" hidden={tab !== "skills"} role="tabpanel" id="extensions-panel-skills" aria-labelledby="extensions-tab-skills">
        <SkillsCatalog active={open && tab === "skills"} />
    </div>
  </main>;
};

const SkillsCatalog = ({ active }: { active: boolean }) => {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const sourceLabels: Record<string, string> = { builtin: t("系统"), managed: t("受管"), user: t("个人"), workspace: t("工作区") };
  const marketplaceSkills = useAppStore((s) => s.marketplaceSkills) as PublicSkill[];
  const { workspaceRoot, skills: inventory, loading: skillsLoading, error: settingsError, pendingPath, reload: reloadSkills, toggle: toggleSkill, uninstall: uninstallSkill, settingsCommitted } = useSkillSettings(active, undefined, true);
  const [scope, setScope] = useState("");
  const [query, setQuery] = useState("");
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [groupExpanded, setGroupExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<CatalogLoadError>(null);
  const [operation, setOperation] = useState("");
  const pendingRef = useRef(false);
  const loadAbortRef = useRef<AbortController | null>(null);
  const publicActiveRef = useRef(false);
  publicActiveRef.current = active && scope === "public";
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [detail, setDetail] = useState<{ kind: "public"; skill: PublicSkill } | null>(null);
  const [installedDetailPath, setInstalledDetailPath] = useState<string | null>(null);
  useEffect(() => { setInstalledDetailPath(null); }, [workspaceRoot]);
  const loadMarketplace = useCallback(async (force = false) => {
    loadAbortRef.current?.abort();
    if (!publicActiveRef.current) return;
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const owner = captureExtensionSettingsOwner();
    setLoading(true); setLoadError(null);
    try {
      const response = await fetchWithTimeout(`${owner.base}/api/skills/marketplace${force ? "?refresh=true" : ""}`, {
        cache: "no-store", headers: authHeaders(), signal: controller.signal,
      }, { timeoutMessage: tRef.current("技能目录加载超时，请重试。") });
      if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), tRef.current("目录请求失败（{status}）", { status: response.status })));
      const payload = await response.json();
      if (controller.signal.aborted || !extensionSettingsOwnerMatches(owner)) return;
      useAppStore.getState().setMarketplaceSkills((payload.skills ?? []).map((skill: MarketplaceSkill) => ({ ...skill, triggers: skill.triggers ?? [] })));
      const status = payload.source_status?.openai_skills;
      if (status?.ok === false) setLoadError({ kind: "openai_unavailable", detail: status.error || undefined });
      else if (status?.source === "disabled") setLoadError({ kind: "public_disabled" });
    } catch (error) {
      if (!controller.signal.aborted && extensionSettingsOwnerMatches(owner)) setLoadError({ kind: "raw", message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);
  const refresh = useCallback((force = false) => {
    if (scope === "public") void loadMarketplace(force);
    sendClientCommand({ type: "skills.list" }, { silent: true });
    void reloadSkills();
  }, [loadMarketplace, scope, reloadSkills]);
  useEffect(() => {
    if (active && scope === "public") void loadMarketplace();
    else setLoading(false);
    return () => loadAbortRef.current?.abort();
  }, [active, scope, loadMarketplace]);
  useEffect(() => { if (!active) setMenuPosition(null); }, [active]);

  const mutate = async (kind: "install" | "import", name = "") => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setOperation(`${kind}:${name}`);
    const owner = captureExtensionSettingsOwner();
    const headers = authHeaders({ "content-type": "application/json" });
    try {
      let sourcePath: string | null = null;
      if (kind === "import") {
        sourcePath = isDesktop() ? await pickDirectory() : await showPrompt({ title: tRef.current("导入本地技能"), message: tRef.current("输入后端所在电脑上的技能文件夹路径。"), placeholder: tRef.current("包含 SKILL.md 的文件夹"), confirmLabel: tRef.current("导入") });
        if (!sourcePath?.trim()) return;
      }
      const response = await fetchWithTimeout(`${owner.base}/api/skills/${kind}`, {
        method: "POST", headers,
        body: JSON.stringify(kind === "install" ? { skill_name: name } : { source_path: sourcePath?.trim() }),
      }, { timeoutMs: LONG_HTTP_TIMEOUT_MS, timeoutMessage: tRef.current("技能操作超时，请刷新查看安装状态。") });
      if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), tRef.current("技能操作失败")));
      if (extensionSettingsOwnerMatches(owner)) {
        const store = useAppStore.getState();
        store.setMarketplaceSkills(store.marketplaceSkills.map((skill) => skill.name === name ? { ...skill, installed: kind === "install" } : skill));
        if (scope === "public") void loadMarketplace(true);
      }
      await settingsCommitted(owner);
      pushToast(kind === "import" ? tRef.current("已导入本地技能") : tRef.current("已安装技能：{name}", { name }), "success");
    } catch (error) {
      pushToast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      pendingRef.current = false; setOperation("");
    }
  };
  const allInstalled = useMemo(() => {
    const priority: Record<string, number> = { workspace: 0, user: 1, builtin: 2, managed: 3 };
    const workspaceByGroup = new Map<string, SettingsSkill>();
    const byName = new Map<string, SettingsSkill>();
    for (const skill of inventory) {
      const group = skill.catalog_scope?.group_id;
      if ((skill.source_level || "") === "workspace" && group) {
        // Identity inside the workspace level is the project: two projects may
        // legitimately own same-name skills and both stay listed.
        const key = JSON.stringify([group, skill.name]);
        const previousGroup = workspaceByGroup.get(key);
        if (!previousGroup || skill.path.localeCompare(previousGroup.path) < 0) workspaceByGroup.set(key, skill);
        continue;
      }
      const previous = byName.get(skill.name);
      const rank = priority[skill.source_level || ""] ?? 4;
      const previousRank = priority[previous?.source_level || ""] ?? 4;
      if (!previous || rank < previousRank || (rank === previousRank && skill.path.localeCompare(previous.path) < 0)) byName.set(skill.name, skill);
    }
    const workspaceSkills = [...workspaceByGroup.values()];
    const shadowedByWorkspace = new Set(workspaceSkills.map((skill) => skill.name));
    return [...workspaceSkills, ...[...byName.values()].filter((skill) => !shadowedByWorkspace.has(skill.name))]
      .sort((a, b) => (a.display_name || a.name).localeCompare(b.display_name || b.name) || a.name.localeCompare(b.name));
  }, [inventory]);
  const q = query.trim().toLocaleLowerCase();
  const matches = (text: string) => !q || text.toLocaleLowerCase().includes(q);
  const selected = allInstalled.find(skill => skill.path === installedDetailPath);
  const installed = allInstalled.filter((skill) => matches(`${skill.name} ${skill.display_name ?? ""} ${skill.short_description ?? ""} ${skill.description}`));
  const catalog = marketplaceSkills.filter((skill) => matches(`${skill.name} ${skill.title} ${skill.shortDescription || ""} ${skill.description}`));
  const installedNames = new Set(allInstalled.map((skill) => skill.name));
  const detailInstalled = detail && (installedNames.has(detail.skill.name) || (marketplaceSkills.some((skill) => skill.name === detail.skill.name && skill.installed)));
  const groups = new Map<string, { title: string; skills: SettingsSkill[] }>();
  for (const skill of allInstalled) {
    const id = skill.catalog_scope?.group_id || skill.source_level || "user";
    const title = skill.catalog_scope?.group_name || sourceLabels[skill.source_level || "user"];
    const group = groups.get(id) ?? { title, skills: [] };
    group.skills.push(skill);
    groups.set(id, group);
  }
  const selectedScope = scope === "public" || groups.has(scope) ? scope : groups.keys().next().value ?? "";
  const scoped = groups.get(selectedScope)?.skills ?? [];
  const creator = inventory.find(skill => skill.name === "skill-creator" && skill.source_level === "builtin" && skill.enabled && skill.user_invocable !== false);
  const createSkill = creator ? () => {
    const state = useAppStore.getState();
    state.startConversationDraft({ forceNew: true, workspaceRoot: workspaceRoot || undefined,
      bindWorkspace: Boolean(workspaceRoot), appMode: state.appMode });
    const first = readLS("minicode.skillCreatorPrefillShown") !== "true";
    writeLS("minicode.skillCreatorPrefillShown", "true");
    selectSkillForComposer({ ...creator, default_prompt: first ? "help me create a skill" : "" }, { prefillDefaultPrompt: true });
  } : undefined;
  const showSkillDetails = (skill: SettingsSkill) => { setInstalledDetailPath(skill.path); setMenuPosition(null); };
  const menuItems: ContextMenuItem[] = [
    { label: t("创建技能"), disabled: !creator, onClick: createSkill },
    { label: t("导入本地技能"), icon: <FolderOpen />, onClick: () => void mutate("import") },
    { label: t("浏览公开技能"), icon: <Globe2 />, onClick: () => setScope("public") },
  ];
  const renderedLoadError = loadError?.kind === "raw"
    ? loadError.message
    : loadError?.kind === "openai_unavailable"
      ? (loadError.detail
        ? t("OpenAI 技能目录暂不可用：{detail}", { detail: loadError.detail })
        : t("OpenAI 技能目录暂不可用"))
      : loadError?.kind === "public_disabled"
        ? t("公开技能目录已由此环境停用，可继续导入和使用本地技能。")
        : "";
  const renderInstalled = (skill: SettingsSkill) => <article className="skills-catalog-row" key={`${skill.source_level}:${skill.path ?? skill.name}`}>
    <SkillLogo value={skill.display_name || skill.name} iconUrl={skill.icon_large || skill.icon} />
    <button type="button" className="skills-item-copy skills-item-open" onClick={() => showSkillDetails(skill)} aria-label={t("查看技能详情 {name}", { name: skill.name })}><span className="skills-item-title"><strong>{skill.display_name || skill.name}</strong>{!skill.enabled && <span>{t("已停用")}</span>}</span><span className="skills-item-description" title={skill.description}>{skill.short_description || skill.description}</span></button>
    <Check className="skills-installed-check" aria-label={t("已安装")} />
  </article>;
  const showMore = (skills: SettingsSkill[], expanded: boolean, change: (value: boolean) => void) => {
    if (skills.length <= 6) return null;
    const hidden = skills.slice(6);
    const names = hidden.slice(0, 2).map(skill => skill.display_name || skill.name).join(", ");
    const remaining = hidden.length - 2;
    return <button type="button" className="skills-show-more" onClick={() => change(!expanded)}>{expanded ? t("收起") : remaining > 0 ? t("查看{names}，另有 {remaining} 项", { names, remaining }) : t("查看{names}", { names })}</button>;
  };
  return <div className="skills-workspace-content skills-catalog-content">
    {active && selected && <InstalledSkillDetailsDialog skill={selected} presentation="catalog" workspaceRoot={selected.catalog_scope?.workspace_root ?? workspaceRoot} pending={Boolean(pendingPath || operation) || skillsLoading} onToggle={() => void toggleSkill(selected)}
      onUninstall={() => uninstallSkill(selected)} onClose={() => setInstalledDetailPath(null)} />}
    {settingsError && <div className="skills-detail-note" role="alert">{settingsError}</div>}
    {active && detail && <SkillDetailsDialog skill={{ name: detail.skill.name, display_name: detail.skill.title,
      description: detail.skill.description, path: detail.skill.path || "", enabled: false }} workspaceRoot="" pending={Boolean(operation)} readOnly presentation="catalog"
      canOpen={false} canReveal={false} onOpen={() => {}} onReveal={() => {}} onToggle={() => {}} onTry={() => {}} onClose={() => setDetail(null)}
      publicPreview={{ name: detail.skill.name, iconAsset: detail.skill.iconAsset, installed: Boolean(detailInstalled), onInstall: () => void mutate("install", detail.skill.name) }} />}
    <div>
    <header className="skills-catalog-page-header">
      <div className="skills-page-heading"><h1>{t("技能")}</h1><p>{t("通过任务专用技能扩展 MiniCode")}</p></div>
      <div className="skills-catalog-actions">
        <label className="skills-search"><Search aria-hidden="true" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("搜索技能")} aria-label={t("搜索技能")} /></label>
        <button type="button" className="skills-icon-button" disabled={loading || skillsLoading} onClick={() => refresh(true)} aria-label={t("刷新技能")} title={t("刷新技能")}><RefreshCw className={loading || skillsLoading ? "settings-spin" : undefined} /></button>
        <button type="button" className="skills-icon-button" onClick={() => openSettings("skills")} aria-label={t("技能设置")} title={t("技能设置")}><Settings /></button>
        <button type="button" className="skills-create-button" disabled={Boolean(operation)} aria-haspopup="menu" aria-expanded={Boolean(menuPosition)} onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenuPosition({ x: rect.right - 200, y: rect.bottom + 4 });
        }}>{t("添加")}</button>
      </div>
    </header>
    {!q && <section className="skills-catalog-section skills-overview" aria-label={t("已安装技能")}><h2>{t("已安装")}</h2><div className="skills-catalog-grid">{allInstalled.slice(0, overviewExpanded ? undefined : 6).map(renderInstalled)}</div>
      {!skillsLoading && allInstalled.length === 0 && <EmptyState title={t("尚未安装技能")} hint={t("添加本地技能文件夹。")} />}
      {showMore(allInstalled, overviewExpanded, setOverviewExpanded)}
    </section>}
    {!q && <div className="skills-catalog-toolbar"><div className="skills-scope-tabs" role="group" aria-label={t("技能来源")}>
      {[...groups].map(([key, group]) => <button key={key} type="button" aria-pressed={selectedScope === key} onClick={() => { setScope(key); setGroupExpanded(false); }}>{group.title}</button>)}
      {(scope === "public" || marketplaceSkills.length > 0) && <button type="button" aria-pressed={selectedScope === "public"} onClick={() => setScope("public")}>{t("推荐")}</button>}
    </div></div>}
    {q && <section className="skills-catalog-section" aria-label={t("技能搜索结果")}><div className="skills-catalog-grid">{installed.map(renderInstalled)}</div>
      {!skillsLoading && installed.length === 0 && (scope !== "public" || catalog.length === 0) && <EmptyState title={t("没有匹配的技能")} hint={t("尝试其他搜索词。")} />}</section>}
    {selectedScope === "public" ? <section className="skills-catalog-section" aria-label={t("公开技能")}>
      {renderedLoadError && <div className="skills-error" role="alert"><span>{renderedLoadError}</span><button type="button" disabled={loading} onClick={() => refresh(true)}>{t("重试")}</button></div>}
      <div className="skills-catalog-grid">{catalog.map((skill) => <article className="skills-catalog-row" key={skill.name}>
        <SkillLogo value={skill.title} iconUrl={skill.iconUrl} iconAsset={skill.iconAsset} />
        <button type="button" className="skills-item-copy skills-item-open" aria-label={t("查看公开技能详情 {name}", { name: skill.name })} onClick={() => setDetail({ kind: "public", skill })}><span className="skills-item-title"><strong>{skill.title}</strong></span><span className="skills-item-description">{skill.shortDescription || skill.description}</span></button>
        <button type="button" className="skills-text-button" disabled={Boolean(operation) || skill.installed || installedNames.has(skill.name)} onClick={() => void mutate("install", skill.name)} aria-label={t("安装技能 {name}", { name: skill.name })}>{operation === `install:${skill.name}` ? t("安装中…") : skill.installed || installedNames.has(skill.name) ? t("已安装") : t("安装")}</button>
      </article>)}</div>
      {catalog.length === 0 && <EmptyState title={loading ? t("正在加载目录") : t("没有可显示的技能")} hint={q ? t("尝试其他搜索词。") : t("目录状态不会影响已安装技能的使用。")} />}
    </section> : !q && scoped.length > 0 && <section className="skills-catalog-section" aria-label={t("{title}技能", { title: groups.get(selectedScope)?.title || "" })}><div className="skills-catalog-grid">{scoped.slice(0, groupExpanded ? undefined : 6).map(renderInstalled)}</div>{showMore(scoped, groupExpanded, setGroupExpanded)}</section>}
    {active && menuPosition && <ContextMenu items={menuItems} position={menuPosition} onClose={() => setMenuPosition(null)} />}
    </div>
  </div>;
};

const SkillLogo = ({ value, iconUrl, iconAsset }: { value: string; iconUrl?: string; iconAsset?: string }) => <span className="skills-logo" aria-hidden="true"><SkillIcon value={value} iconUrl={iconUrl} iconAsset={iconAsset} /></span>;
const EmptyState = ({ title, hint }: { title: string; hint: string }) => <div className="skills-empty-state"><BookOpenText aria-hidden="true" /><strong>{title}</strong><span>{hint}</span></div>;
