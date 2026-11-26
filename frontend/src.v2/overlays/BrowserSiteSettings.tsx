import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Globe2, Search, X } from "../lib/icons";
import { desktop, type BrowserSiteCategory, type BrowserSiteCategoryGroup, type BrowserSiteDecision, type BrowserSitePolicy } from "../desktop/runtime";
import { SelectMenu } from "../components/SelectMenu";
import { useI18n } from "../i18n";

const CATEGORY_LABELS = {
  camera: "摄像头",
  microphone: "麦克风",
  geolocation: "位置",
  notifications: "通知",
  "clipboard-read": "剪贴板",
  automaticDownloads: "自动下载",
  usb: "USB 设备",
  javascript: "JavaScript",
  images: "图片",
  popups: "弹出式窗口和重定向",
  sound: "声音",
  pdfDocuments: "PDF 文档",
  insecureContent: "不安全内容",
  mediaKeySystem: "受保护内容 ID",
} as const satisfies Record<BrowserSiteCategory, string>;
const DECISION_LABELS = {
  ask: "询问",
  allow: "允许",
  block: "阻止",
  "open-in-browser": "在浏览器中打开 PDF",
  download: "下载 PDF",
} as const satisfies Record<BrowserSiteDecision, string>;
const GROUP_TITLES = {
  permissions: "权限",
  additionalPermissions: "其他权限",
  content: "内容",
  additionalContent: "其他内容设置",
} as const satisfies Record<BrowserSiteCategoryGroup, string>;

export function BrowserSiteSettings({ active, breadcrumb }: { active: boolean; breadcrumb: (current: string, onCurrentClick?: () => void, trailing?: ReactNode) => ReactNode }) {
  const { t } = useI18n();
  const [policy, setPolicy] = useState<BrowserSitePolicy>();
  const [category, setCategory] = useState<BrowserSiteCategory | null>(null);
  const [origin, setOrigin] = useState("");
  const [query, setQuery] = useState("");
  const [newSiteOrigin, setNewSiteOrigin] = useState("");
  const [newSiteSetting, setNewSiteSetting] = useState<BrowserSiteDecision>("allow");
  const [openAdditionalPermissions, setOpenAdditionalPermissions] = useState(false);
  const [openAdditionalContent, setOpenAdditionalContent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    const read = () => {
      const current = ++revision.current;
      void desktop()!.embeddedBrowser.getSitePolicy().then(next => { if (mounted && current === revision.current) setPolicy(next); }).catch(reason => { if (mounted) setError(String(reason)); });
    };
    read();
    const unsubscribe = desktop()!.embeddedBrowser.onSettingsChanged(read);
    return () => { mounted = false; unsubscribe(); };
  }, [active]);
  const commit = async (operation: () => Promise<BrowserSitePolicy>) => {
    setBusy(true); setError("");
    try { const next = await operation(); ++revision.current; setPolicy(next); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  const setDecision = (id: BrowserSiteCategory, setting: BrowserSiteDecision | "default", site?: string) => void commit(() => desktop()!.embeddedBrowser.setSitePolicy({ ...(site ? { origin: site } : {}), category: id, setting }));
  const definitions = policy?.categories ?? [];
  const categoryDefinition = (id: BrowserSiteCategory) => definitions.find(item => item.id === id);
  const defaultDecision = (id: BrowserSiteCategory): BrowserSiteDecision =>
    policy?.defaults[id]
    ?? categoryDefinition(id)?.defaultSettings[0]
    ?? categoryDefinition(id)?.allowedSettings[0]
    ?? "block";
  const decisionMenu = (id: BrowserSiteCategory, site?: string, locked = false) => {
    const definition = categoryDefinition(id)!;
    const value = site ? policy!.sites.find(item => item.origin === site)?.settings[id] ?? "default" : defaultDecision(id);
    const currentDefault = defaultDecision(id);
    return <SelectMenu ariaLabel={t(CATEGORY_LABELS[id])} value={value} onValueChange={setting => setDecision(id, setting as BrowserSiteDecision | "default", site)} disabled={busy || locked} className="settings-select settings-select-regular" align="end">
      {site && <option value="default">{t("默认设置：{setting}", { setting: t(DECISION_LABELS[currentDefault]) })}</option>}
      {(site ? definition.allowedSettings : definition.defaultSettings).map(setting => <option key={setting} value={setting}>{t(DECISION_LABELS[setting])}</option>)}
    </SelectMenu>;
  };
  const openCategory = (id: BrowserSiteCategory) => {
    const def = categoryDefinition(id);
    setCategory(id);
    setQuery("");
    setNewSiteOrigin("");
    setNewSiteSetting(def?.allowedSettings.includes("allow") ? "allow" : (def?.allowedSettings[0] ?? "block"));
    setError("");
  };
  const visibleSites = (policy?.sites ?? []).filter(site => (!category || site.settings[category] !== undefined) && site.origin.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const selectedDefinition = category ? categoryDefinition(category) : undefined;
  const supportsDefaultChoice = selectedDefinition?.supportsDefaultChoice !== false;
  const supportsSiteExceptions = selectedDefinition?.supportsSiteExceptions !== false && category !== "pdfDocuments";
  const isPdfGuestLocked = category === "pdfDocuments" && Boolean(policy?.guestMode);
  const perSiteDefinitions = definitions.filter(item => item.supportsSiteExceptions !== false && item.id !== "pdfDocuments");
  const hasGroups = definitions.some(item => Boolean(item.group));

  const renderCategoryRow = (item: BrowserSitePolicy["categories"][number]) => {
    const summaryLabel = item.supportsDefaultChoice === false
      ? t("默认阻止")
      : t(DECISION_LABELS[defaultDecision(item.id)]);
    return <button type="button" className="settings-row settings-browser-site-row" key={item.id} aria-label={`${t(CATEGORY_LABELS[item.id])} ${summaryLabel}`} onClick={() => openCategory(item.id)}>
      <span>{t(CATEGORY_LABELS[item.id])}</span>
      <span className="settings-browser-policy-summary">{summaryLabel}</span>
      <ChevronRight size={16} />
    </button>;
  };

  const renderCategoryOverview = () => {
    if (!hasGroups) {
      return <div className="settings-card">{definitions.map(renderCategoryRow)}</div>;
    }
    const groups = {
      permissions: definitions.filter(item => (item.group ?? "permissions") === "permissions"),
      additionalPermissions: definitions.filter(item => item.group === "additionalPermissions"),
      content: definitions.filter(item => item.group === "content"),
      additionalContent: definitions.filter(item => item.group === "additionalContent"),
    };
    return <>
      {groups.permissions.length > 0 && <>
        <h3 className="settings-group-title">{t(GROUP_TITLES.permissions)}</h3>
        <div className="settings-card">{groups.permissions.map(renderCategoryRow)}</div>
      </>}
      {groups.additionalPermissions.length > 0 && <>
        <div className="settings-card">
          <button type="button" className="settings-row settings-browser-site-row" aria-expanded={openAdditionalPermissions} onClick={() => setOpenAdditionalPermissions(value => !value)}>
            <span>{t(GROUP_TITLES.additionalPermissions)}</span>
            <ChevronRight size={16} style={{ transform: openAdditionalPermissions ? "rotate(90deg)" : undefined }} />
          </button>
          {openAdditionalPermissions && groups.additionalPermissions.map(renderCategoryRow)}
        </div>
      </>}
      {groups.content.length > 0 && <>
        <h3 className="settings-group-title">{t(GROUP_TITLES.content)}</h3>
        <div className="settings-card">{groups.content.map(renderCategoryRow)}</div>
      </>}
      {groups.additionalContent.length > 0 && <>
        <div className="settings-card">
          <button type="button" className="settings-row settings-browser-site-row" aria-expanded={openAdditionalContent} onClick={() => setOpenAdditionalContent(value => !value)}>
            <span>{t(GROUP_TITLES.additionalContent)}</span>
            <ChevronRight size={16} style={{ transform: openAdditionalContent ? "rotate(90deg)" : undefined }} />
          </button>
          {openAdditionalContent && groups.additionalContent.map(renderCategoryRow)}
        </div>
      </>}
    </>;
  };

  const categoryNote = (() => {
    if (origin || category === "javascript" || category === "images") return t("更改 JavaScript 或图片权限将在重新加载页面后生效。");
    if (category === "automaticDownloads") return t("控制网站是否可以自动下载多个文件。");
    if (category === "pdfDocuments") return policy?.guestMode ? t("访客模式下无法更改 PDF 打开偏好。") : t("选择是在浏览器中直接打开 PDF，还是自动下载 PDF 文件。");
    if (category === "insecureContent") return t("HTTPS 页面上的不安全 HTTP 子资源默认会被阻止。您可以在下方为指定网站添加允许或阻止例外。");
    return "";
  })();

  const addException = () => {
    if (!category || !supportsSiteExceptions || !newSiteOrigin.trim()) return;
    void commit(async () => {
      const next = await desktop()!.embeddedBrowser.setSitePolicy({
        origin: newSiteOrigin.trim(),
        category,
        setting: newSiteSetting,
      });
      setNewSiteOrigin("");
      return next;
    });
  };

  return <section className="settings-browser-personal-data" aria-label={t("网站设置")}>
    {breadcrumb(t("网站设置"), (category || origin) ? () => { setOrigin(""); setCategory(null); setQuery(""); setError(""); } : undefined,
      (category || origin) ? <>{category && <><ChevronRight size={14} aria-hidden="true" />{origin ? <button type="button" onClick={() => { setOrigin(""); setQuery(""); }}>{t(CATEGORY_LABELS[category])}</button> : <span aria-current="page">{t(CATEGORY_LABELS[category])}</span>}</>}{origin && <><ChevronRight size={14} aria-hidden="true" /><span aria-current="page">{origin}</span></>}</> : undefined)}
    <header className="settings-page-heading"><div className="settings-page-heading-copy"><h2>{origin || (category ? t(CATEGORY_LABELS[category]) : t("网站设置"))}</h2></div></header>
    {error && <p role="alert">{error}</p>}
    {!policy ? !error && <p role="status">{t("正在加载…")}</p> : <>
      {categoryNote && <p className="settings-page-note">{categoryNote}</p>}
      {origin ? <>
        <div className="settings-card">{perSiteDefinitions.map(item => <div className="settings-row" key={item.id}><div className="settings-row-title">{t(CATEGORY_LABELS[item.id])}</div>{decisionMenu(item.id, origin)}</div>)}</div>
        <button type="button" className="settings-action-button" disabled={busy} onClick={() => void commit(async () => { await desktop()!.embeddedBrowser.removeSitePermissions({ origin }); return desktop()!.embeddedBrowser.getSitePolicy(); })}>{t("重置权限")}</button>
      </> : <>
        {category ? <div className="settings-card"><div className="settings-row"><div className="settings-row-copy"><div className="settings-row-title">{t("默认行为")}</div>{!supportsDefaultChoice && <div className="settings-row-description">{t("默认阻止（HTTPS 页面不加载不安全的 HTTP 内容）")}</div>}</div>{supportsDefaultChoice && decisionMenu(category, undefined, isPdfGuestLocked)}</div></div> : renderCategoryOverview()}
        {(!category || supportsSiteExceptions) && <>
          {category && selectedDefinition && <div className="settings-card">
            <div className="settings-row">
              <input className="settings-input" aria-label={t("添加网站")} placeholder="https://example.com" value={newSiteOrigin} onChange={event => setNewSiteOrigin(event.target.value)} />
              <SelectMenu ariaLabel={t("例外行为")} value={newSiteSetting} onValueChange={setting => setNewSiteSetting(setting as BrowserSiteDecision)} disabled={busy} className="settings-select settings-select-regular" align="end">
                {selectedDefinition.allowedSettings.map(setting => <option key={setting} value={setting}>{t(DECISION_LABELS[setting])}</option>)}
              </SelectMenu>
              <button type="button" className="settings-action-button" disabled={busy || !newSiteOrigin.trim()} onClick={addException}>{t("添加")}</button>
            </div>
          </div>}
          <label className="settings-search settings-browser-history-search"><Search size={16} /><input aria-label={t("搜索网站权限")} placeholder={t("搜索网站权限")} value={query} onChange={event => setQuery(event.target.value)} /></label>
          <h3 className="settings-group-title">{t("已保存的网站权限")}</h3>
          {visibleSites.length ? <div className="settings-card">{visibleSites.map(site => <button type="button" className="settings-row settings-browser-site-row" key={site.origin} aria-label={category ? `${site.origin} ${t(DECISION_LABELS[site.settings[category]!])}` : site.origin} onClick={() => setOrigin(site.origin)}><Globe2 size={18} /><span>{site.origin}</span>{category && <span className="settings-browser-policy-summary">{t(DECISION_LABELS[site.settings[category]!])}</span>}<ChevronRight size={16} /></button>)}</div> : <p>{t("尚未保存网站权限")}</p>}
        </>}
      </>}
      {(category === "usb" || origin && policy.devices.some(device => device.origin === origin)) && <><h3 className="settings-group-title">{t("已连接的 USB 设备")}</h3><p className="settings-page-note">{t("移除授权后，此网站将无法再次访问该设备。已打开的连接会在页面关闭后结束。")}</p><div className="settings-card">{policy.devices.filter(device => !origin || device.origin === origin).map(device => <div className="settings-row settings-browser-personal-row" key={device.id}><div className="settings-row-copy"><div className="settings-row-title">{device.name}</div><div className="settings-row-description">{device.origin}</div></div><button type="button" className="settings-browser-history-actions" disabled={busy} aria-label={t("移除设备授权 {name}", { name: device.name })} onClick={() => void commit(() => desktop()!.embeddedBrowser.removeSiteDevice({ id: device.id }))}><X size={16} /></button></div>)}</div></>}
    </>}
  </section>;
}
