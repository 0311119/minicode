import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Globe2, MoreHorizontal, Search, X } from "../lib/icons";
import { desktop, type BrowserContact, type BrowserPersonalDataState, type BrowserSavedPassword } from "../desktop/runtime";
import { useI18n, type Translate } from "../i18n";
import { useEscapeKey, useFocusTrap } from "../hooks/useFocusTrap";
import { ContextMenu } from "../components/ContextMenu";
import { BrowserSiteSettings } from "./BrowserSiteSettings";

type ManagementSection = "passwords" | "contacts" | "sites";
type PersonalDataErrorField = "origin" | "password" | "fullName" | "email" | null;
type PasswordOriginIssue = "invalid_url" | "unsupported_protocol" | "url_credentials";

const EMPTY_CONTACT: BrowserContact = { id: "", fullName: "", organization: "", addressLine1: "", addressLine2: "", city: "", region: "", postalCode: "", country: "", email: "", phone: "" };
const CONTACT_FIELDS = [
  ["fullName", "姓名"], ["organization", "公司"], ["addressLine1", "地址行 1"], ["addressLine2", "地址行 2"],
  ["city", "城市"], ["region", "省/州"], ["postalCode", "邮政编码"], ["country", "国家或地区"], ["email", "电子邮箱"], ["phone", "电话号码"],
] as const;
const CONTACT_EMAIL_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function isValidContactEmail(email: string, input?: HTMLInputElement | null): boolean {
  return !input?.validity?.typeMismatch && CONTACT_EMAIL_RE.test(email);
}

const IPC_ERROR_PREFIX_RE = /^(?:(?:[A-Za-z]*Error:\s*)?Error invoking remote method '[^']+':\s*)+(?:[A-Za-z]*Error:\s*)?/i;

function stripElectronIpcPrefix(reason: unknown): string {
  const raw = reason instanceof Error ? reason.message : String(reason ?? "");
  const withoutStack = raw.split(/\r?\n\s+at\s+/)[0].trim();
  const stripped = withoutStack
    .replace(IPC_ERROR_PREFIX_RE, "")
    .replace(/^(?:Error|TypeError|RangeError):\s*/i, "")
    .trim();
  if (/minicode:browserPersonalData|Error invoking remote method/i.test(stripped)) return "";
  return stripped;
}

function classifyPasswordOriginIssue(origin: string): PasswordOriginIssue | null {
  let parsed: URL;
  try {
    parsed = new URL(origin.trim());
  } catch {
    return "invalid_url";
  }
  if (!["http:", "https:"].includes(parsed.protocol)) return "unsupported_protocol";
  if (parsed.username || parsed.password) return "url_credentials";
  return null;
}

function originIssueMessage(issue: PasswordOriginIssue, t: Translate): string {
  switch (issue) {
    case "unsupported_protocol":
      return t("网站地址仅支持 http:// 或 https:// 协议。");
    case "url_credentials":
      return t("网站地址不能包含用户名或密码。");
    case "invalid_url":
      return t("请输入有效的 HTTP 或 HTTPS 网站地址。");
  }
}

function formatPersonalDataError(
  reason: unknown,
  t: Translate,
  context: { scope: "save" | "action"; origin?: string; hasOrigin?: boolean },
): { field: PersonalDataErrorField; message: string } {
  console.warn("[browser-personal-data]", reason);
  const detail = stripElectronIpcPrefix(reason);

  if (/already exists/i.test(detail)) {
    return { field: "origin", message: t("该网站和用户名已保存过密码。") };
  }
  if (/without URL credentials/i.test(detail)) {
    const inferred = context.origin ? classifyPasswordOriginIssue(context.origin) : null;
    if (inferred === "unsupported_protocol" || inferred === "url_credentials") {
      return { field: "origin", message: originIssueMessage(inferred, t) };
    }
    return { field: "origin", message: t("网站地址仅支持 http:// 或 https://，且不能包含用户名或密码。") };
  }
  if (/must use HTTP or HTTPS/i.test(detail)) {
    return { field: "origin", message: t("网站地址仅支持 http:// 或 https:// 协议。") };
  }
  if (/valid HTTP or HTTPS website URL|Invalid URL/i.test(detail)) {
    return { field: "origin", message: t("请输入有效的 HTTP 或 HTTPS 网站地址。") };
  }
  if (/Enter a website and password/i.test(detail)) {
    return { field: context.hasOrigin === false ? "origin" : "password", message: t("请输入网站地址和密码。") };
  }
  if (/secure storage is unavailable/i.test(detail)) {
    return { field: null, message: t("操作系统安全存储不可用，无法保存更改。") };
  }
  if (/saved password no longer exists/i.test(detail)) {
    return { field: null, message: t("该已保存密码已不存在，请刷新列表后重试。") };
  }
  if (/saved contact no longer exists/i.test(detail)) {
    return { field: null, message: t("该联系信息已不存在，请刷新列表后重试。") };
  }
  if (/Enter contact information/i.test(detail)) {
    return { field: "fullName", message: t("请至少填写一项联系信息。") };
  }
  if (/valid email address/i.test(detail)) {
    return { field: "email", message: t("请输入有效的电子邮箱地址。") };
  }
  if (/Contact fields must contain text/i.test(detail)) {
    return { field: "fullName", message: t("联系信息字段格式无效。") };
  }

  if (context.scope === "save") {
    return {
      field: null,
      message: detail ? t("未能保存更改：{detail}", { detail }) : t("未能保存更改，请稍后重试。"),
    };
  }
  return {
    field: null,
    message: detail ? t("操作未完成：{detail}", { detail }) : t("操作未完成，请稍后重试。"),
  };
}

export function BrowserPersonalDataSettings(props: { section: ManagementSection; active: boolean; breadcrumb: (current: string, onCurrentClick?: () => void, trailing?: ReactNode) => ReactNode }) {
  return props.section === "sites" ? <BrowserSiteSettings active={props.active} breadcrumb={props.breadcrumb} /> : <BrowserPersonalDataManagement section={props.section} active={props.active} breadcrumb={current => props.breadcrumb(current)} />;
}

function BrowserPersonalDataManagement({ section, active, breadcrumb }: { section: "passwords" | "contacts"; active: boolean; breadcrumb: (current: string) => ReactNode }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<BrowserPersonalDataState>();
  const [contacts, setContacts] = useState<BrowserContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [openingPassword, setOpeningPassword] = useState(false);
  const passwordRead = useRef<symbol | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const editorReturnFocusRef = useRef<HTMLElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasOpeningPassword = useRef(false);
  const editorReturnFocusTargetRef = useMemo<RefObject<HTMLElement | null>>(() => ({
    get current() {
      const primary = editorReturnFocusRef.current;
      if (primary && document.body.contains(primary) && !("disabled" in primary && Boolean((primary as HTMLButtonElement).disabled))) {
        return primary;
      }
      const fallback = addButtonRef.current;
      if (fallback && document.body.contains(fallback) && !fallback.disabled) {
        return fallback;
      }
      return null;
    },
  }), []);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [passwordDraft, setPasswordDraft] = useState<BrowserSavedPassword | null>(null);
  const [contactDraft, setContactDraft] = useState<BrowserContact | null>(null);
  const [menu, setMenu] = useState<{ position: { x: number; y: number }; id: string } | null>(null);
  useEffect(() => {
    setOpeningPassword(false);
    if (!active) setMenu(null);
    return () => { passwordRead.current = null; };
  }, [active, section]);
  useEffect(() => {
    const failedBeforeOpen = wasOpeningPassword.current && !openingPassword && !passwordDraft && !contactDraft;
    wasOpeningPassword.current = openingPassword;
    if (!failedBeforeOpen || !active) return;
    const current = document.activeElement;
    if (!current || current === document.body || current === document.documentElement) {
      editorReturnFocusTargetRef.current?.focus({ preventScroll: true });
    }
  }, [active, contactDraft, editorReturnFocusTargetRef, openingPassword, passwordDraft]);
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    setLoading(true); setError("");
    const load = async () => {
      const settings = await desktop()!.browserPersonalData.listPasswords();
      if (!mounted) return;
      setStatus(settings);
      if (section === "contacts" && settings.available) {
        const records = await desktop()!.browserPersonalData.listContacts();
        if (mounted) setContacts(records);
      }
    };
    void load().catch(reason => { if (mounted) setError(formatPersonalDataError(reason, t, { scope: "action" }).message); }).finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [section, active, revision, t]);
  const perform = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await operation(); setRevision(current => current + 1); }
    catch (reason) { setError(formatPersonalDataError(reason, t, { scope: "action" }).message); }
    finally { setBusy(false); }
  };
  const captureEditorReturnFocus = (returnFocusTarget?: HTMLElement | null) => {
    editorReturnFocusRef.current = returnFocusTarget
      ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  };
  const editPassword = async (id: string, returnFocusTarget?: HTMLElement | null) => {
    if (!active || busy || openingPassword) return;
    captureEditorReturnFocus(returnFocusTarget);
    const operation = passwordRead.current = Symbol();
    setOpeningPassword(true); setError("");
    try {
      const value = await desktop()!.browserPersonalData.getPassword({ id });
      if (passwordRead.current === operation) setPasswordDraft(value);
    } catch (reason) { if (passwordRead.current === operation) setError(formatPersonalDataError(reason, t, { scope: "action" }).message); }
    finally { if (passwordRead.current === operation) { passwordRead.current = null; setOpeningPassword(false); } }
  };
  const openNewPassword = (returnFocusTarget?: HTMLElement | null) => {
    captureEditorReturnFocus(returnFocusTarget);
    setPasswordDraft({ id: "", origin: "", username: "", password: "" });
  };
  const openContactEditor = (draft: BrowserContact, returnFocusTarget?: HTMLElement | null) => {
    captureEditorReturnFocus(returnFocusTarget);
    setContactDraft(draft);
  };
  const title = section === "passwords" ? t("密码管理器") : t("联系信息");
  const toggleAutofill = () => void perform(async () => {
    const field = section === "passwords" ? "passwordAutofillEnabled" : "contactAutofillEnabled";
    setStatus(await desktop()!.browserPersonalData.setAutofillSettings({ [field]: !status![field] }));
  });
  const search = query.trim().toLocaleLowerCase();
  const passwords = status?.items.filter(item => `${item.origin} ${item.username}`.toLocaleLowerCase().includes(search)) ?? [];
  const matchingContacts = contacts.filter(item => Object.values(item).join(" ").toLocaleLowerCase().includes(search));
  const actions = (event: MouseEvent<HTMLButtonElement>, id: string) => {
    menuTriggerRef.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ position: { x: rect.right - 180, y: rect.bottom + 6 }, id });
  };
  return <section className="settings-browser-personal-data" aria-label={title}>
    {breadcrumb(title)}
    <header className="settings-page-heading"><div className="settings-page-heading-copy"><h2>{title}</h2></div></header>
    {error && <p role="alert">{error}</p>}
    {loading ? <p role="status">{t("正在加载…")}</p> : !status?.available ? <p>{t("操作系统安全存储不可用，无法管理浏览器个人数据。")}</p> : <>
      <div className="settings-card"><div className="settings-row"><div className="settings-row-copy"><div className="settings-row-title">{section === "passwords" ? t("自动填充密码") : t("保存并填写地址")}</div></div><button type="button" role="switch" className="settings-toggle" aria-label={section === "passwords" ? t("自动填充密码") : t("保存并填写地址")} aria-checked={section === "passwords" ? status.passwordAutofillEnabled : status.contactAutofillEnabled} data-active={section === "passwords" ? status.passwordAutofillEnabled : status.contactAutofillEnabled} disabled={busy || openingPassword} onClick={toggleAutofill}><span /></button></div></div>
      <label className="settings-search settings-browser-history-search"><Search size={16} aria-hidden="true" /><input aria-label={t("搜索 {title}", { title })} placeholder={t("搜索 {title}", { title })} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="settings-browser-history-section-heading"><h3>{section === "passwords" ? t("已保存的密码") : t("已保存的地址")}</h3><button ref={addButtonRef} type="button" className="settings-action-button" disabled={busy || openingPassword} onClick={event => section === "passwords" ? openNewPassword(event.currentTarget) : openContactEditor({ ...EMPTY_CONTACT }, event.currentTarget)}>{t("添加")}</button></div>
      {section === "passwords" ? passwords.length ? <div className="settings-card">{passwords.map(item => <div className="settings-row settings-browser-personal-row" key={item.id}><Globe2 size={18} aria-hidden="true" /><button type="button" disabled={busy || openingPassword} className="settings-browser-personal-item" aria-label={[new URL(item.origin).hostname, item.username].filter(Boolean).join(" ")} onClick={event => void editPassword(item.id, event.currentTarget)}><span>{new URL(item.origin).hostname}</span><small>{item.username}</small></button><button type="button" className="settings-browser-history-actions" aria-label={t("密码操作：{site}", { site: item.origin })} aria-haspopup="menu" disabled={busy || openingPassword} onClick={event => actions(event, item.id)}><MoreHorizontal size={16} /></button></div>)}</div> : <p>{query ? t("没有匹配的密码") : t("尚未保存密码")}</p>
        : matchingContacts.length ? <div className="settings-card">{matchingContacts.map(item => <div className="settings-row settings-browser-personal-row" key={item.id}><button type="button" disabled={busy || openingPassword} className="settings-browser-personal-item" aria-label={[item.fullName || item.email || item.addressLine1 || item.phone, [item.addressLine1, item.city, item.email, item.phone].filter(Boolean).join(" · ")].filter(Boolean).join(" ")} onClick={event => openContactEditor({ ...item }, event.currentTarget)}><span>{item.fullName || item.email || item.addressLine1 || item.phone}</span><small>{[item.addressLine1, item.city, item.email, item.phone].filter(Boolean).join(" · ")}</small></button><button type="button" className="settings-browser-history-actions" aria-label={t("联系信息操作：{name}", { name: item.fullName || item.email || item.phone })} aria-haspopup="menu" disabled={busy || openingPassword} onClick={event => actions(event, item.id)}><MoreHorizontal size={16} /></button></div>)}</div> : <p>{query ? t("没有匹配的联系信息") : t("尚未保存地址")}</p>}
    </>}
    {active && menu && <ContextMenu position={menu.position} onClose={() => setMenu(null)} items={[
      { label: t("编辑"), onClick: () => section === "passwords" ? void editPassword(menu.id, menuTriggerRef.current) : openContactEditor({ ...contacts.find(item => item.id === menu.id)! }, menuTriggerRef.current) },
      { label: t("删除"), onClick: () => void perform(() => section === "passwords" ? desktop()!.browserPersonalData.removePassword({ id: menu.id }) : desktop()!.browserPersonalData.removeContact({ id: menu.id })) },
    ]} />}
    {passwordDraft && <PasswordEditor active={active} initial={passwordDraft} fallbackFocusRef={editorReturnFocusTargetRef} onClose={() => setPasswordDraft(null)} onSaved={() => { setPasswordDraft(null); setRevision(current => current + 1); }} />}
    {contactDraft && <ContactEditor active={active} initial={contactDraft} fallbackFocusRef={editorReturnFocusTargetRef} onClose={() => setContactDraft(null)} onSaved={() => { setContactDraft(null); setRevision(current => current + 1); }} />}
  </section>;
}

function PersonalDataDialog({
  active,
  title,
  children,
  busy,
  error,
  errorId,
  errorVersion = 0,
  errorFieldRef,
  fallbackFocusRef,
  canSave,
  onClose,
  onSave,
}: {
  active: boolean;
  title: string;
  children: ReactNode;
  busy: boolean;
  error: string;
  errorId?: string;
  errorVersion?: number;
  errorFieldRef?: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  canSave: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const trap = useFocusTrap(active, fallbackFocusRef);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const wasBusyRef = useRef(false);
  const handledErrorVersionRef = useRef(0);

  useEscapeKey(() => {
    if (!busy) onClose();
  }, active, trap);

  useEffect(() => {
    if (!active) {
      wasBusyRef.current = false;
      return;
    }
    const failedSave = !busy && error && (wasBusyRef.current || errorVersion > handledErrorVersionRef.current);
    wasBusyRef.current = busy;
    if (!failedSave) return;
    handledErrorVersionRef.current = errorVersion;

    const container = trap.current;
    const fieldTarget = errorFieldRef?.current;
    const submitTarget = submitButtonRef.current;
    const firstEnabledControl = container?.querySelector<HTMLElement>(
      "input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled])",
    );
    const candidates = [fieldTarget, submitTarget, firstEnabledControl, container];
    for (const target of candidates) {
      if (!target || !document.body.contains(target) || ("disabled" in target && Boolean((target as HTMLButtonElement).disabled))) continue;
      target.focus({ preventScroll: true });
      break;
    }
  }, [active, busy, error, errorVersion, errorFieldRef, trap]);

  if (!active) return null;
  return createPortal(
    <div className="settings-browser-import-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div
        ref={trap}
        role="dialog"
        aria-modal="true"
        aria-labelledby="browser-personal-editor-title"
        tabIndex={-1}
        className="settings-browser-import-dialog settings-browser-personal-dialog"
        onClick={event => event.stopPropagation()}
      >
        <form
          className="settings-browser-personal-form"
          noValidate
          onSubmit={event => {
            event.preventDefault();
            if (!busy && canSave) onSave();
          }}
        >
          <header>
            <h2 id="browser-personal-editor-title">{title}</h2>
            <button type="button" aria-label={t("关闭")} disabled={busy} onClick={onClose}><X size={18} /></button>
          </header>
          <fieldset disabled={busy}>{children}</fieldset>
          {error && <p id={errorId} role="alert">{error}</p>}
          <footer>
            <button type="button" disabled={busy} onClick={onClose}>{t("取消")}</button>
            <button ref={submitButtonRef} type="submit" data-primary="true" disabled={busy || !canSave}>{t("保存")}</button>
          </footer>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function PasswordEditor({ active, initial, fallbackFocusRef, onClose, onSaved }: { active: boolean; initial: BrowserSavedPassword; fallbackFocusRef?: RefObject<HTMLElement | null>; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<PersonalDataErrorField>(null);
  const [errorVersion, setErrorVersion] = useState(0);
  const errorId = useId();
  const originRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const clearError = () => {
    if (error) setError("");
    if (errorField) setErrorField(null);
  };

  const save = async () => {
    if (busy) return;
    const originIssue = classifyPasswordOriginIssue(draft.origin);
    if (originIssue) {
      setErrorField("origin");
      setError(originIssueMessage(originIssue, t));
      setErrorVersion(version => version + 1);
      return;
    }
    if (!draft.password) {
      setErrorField("password");
      setError(t("请输入网站地址和密码。"));
      setErrorVersion(version => version + 1);
      return;
    }

    setBusy(true);
    setError("");
    setErrorField(null);
    try {
      await desktop()!.browserPersonalData.savePassword(draft);
      onSaved();
    } catch (reason) {
      const formatted = formatPersonalDataError(reason, t, {
        scope: "save",
        origin: draft.origin,
        hasOrigin: Boolean(draft.origin.trim()),
      });
      setErrorField(formatted.field);
      setError(formatted.message);
      setErrorVersion(version => version + 1);
    } finally {
      setBusy(false);
    }
  };

  const errorFieldRef = errorField === "password" ? passwordRef : errorField === "origin" ? originRef : undefined;

  return (
    <PersonalDataDialog
      active={active}
      title={initial.id ? t("编辑密码") : t("添加密码")}
      busy={busy}
      error={error}
      errorId={errorId}
      errorVersion={errorVersion}
      errorFieldRef={errorFieldRef}
      fallbackFocusRef={fallbackFocusRef}
      canSave={Boolean(draft.origin.trim() && draft.password) && (!initial.id || JSON.stringify(draft) !== JSON.stringify(initial))}
      onClose={onClose}
      onSave={() => void save()}
    >
      <label>
        {t("网站")}
        <input
          ref={originRef}
          required
          type="url"
          autoComplete="off"
          aria-invalid={errorField === "origin" ? true : undefined}
          aria-describedby={error && errorField === "origin" ? errorId : undefined}
          value={draft.origin}
          onChange={event => {
            clearError();
            setDraft(current => ({ ...current, origin: event.target.value }));
          }}
        />
      </label>
      <label>
        {t("用户名")}
        <input
          autoComplete="off"
          aria-describedby={error && errorField === "origin" ? errorId : undefined}
          value={draft.username}
          onChange={event => {
            clearError();
            setDraft(current => ({ ...current, username: event.target.value }));
          }}
        />
      </label>
      <label>
        {t("密码")}
        <input
          ref={passwordRef}
          required
          type="password"
          autoComplete="new-password"
          aria-invalid={errorField === "password" ? true : undefined}
          aria-describedby={error && errorField === "password" ? errorId : undefined}
          value={draft.password}
          onChange={event => {
            clearError();
            setDraft(current => ({ ...current, password: event.target.value }));
          }}
        />
      </label>
    </PersonalDataDialog>
  );
}

function ContactEditor({ active, initial, fallbackFocusRef, onClose, onSaved }: { active: boolean; initial: BrowserContact; fallbackFocusRef?: RefObject<HTMLElement | null>; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<PersonalDataErrorField>(null);
  const [errorVersion, setErrorVersion] = useState(0);
  const errorId = useId();
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  const clearError = () => {
    if (error) setError("");
    if (errorField) setErrorField(null);
  };

  const save = async () => {
    if (busy) return;
    const trimmedEmail = draft.email.trim();
    if (trimmedEmail && !isValidContactEmail(trimmedEmail, emailRef.current)) {
      setErrorField("email");
      setError(t("请输入有效的电子邮箱地址。"));
      setErrorVersion(version => version + 1);
      return;
    }

    setBusy(true);
    setError("");
    setErrorField(null);
    try {
      await desktop()!.browserPersonalData.saveContact(draft);
      onSaved();
    } catch (reason) {
      const formatted = formatPersonalDataError(reason, t, { scope: "save" });
      setErrorField(formatted.field);
      setError(formatted.message);
      setErrorVersion(version => version + 1);
    } finally {
      setBusy(false);
    }
  };

  const errorFieldRef = errorField === "email" ? emailRef : errorField === "fullName" ? firstFieldRef : undefined;

  return (
    <PersonalDataDialog
      active={active}
      title={initial.id ? t("编辑地址") : t("添加地址")}
      busy={busy}
      error={error}
      errorId={errorId}
      errorVersion={errorVersion}
      errorFieldRef={errorFieldRef}
      fallbackFocusRef={fallbackFocusRef}
      canSave={CONTACT_FIELDS.some(([field]) => draft[field].trim()) && (!initial.id || JSON.stringify(draft) !== JSON.stringify(initial))}
      onClose={onClose}
      onSave={() => void save()}
    >
      {CONTACT_FIELDS.map(([field, label]) => {
        const isEmail = field === "email";
        const fieldInvalid = errorField === field;
        return (
          <label key={field}>
            {t(label)}
            <input
              ref={field === "fullName" ? firstFieldRef : isEmail ? emailRef : undefined}
              type={isEmail ? "email" : field === "phone" ? "tel" : "text"}
              autoComplete="off"
              aria-invalid={fieldInvalid ? true : undefined}
              aria-describedby={fieldInvalid && error ? errorId : undefined}
              value={draft[field]}
              onChange={event => {
                clearError();
                setDraft(current => ({ ...current, [field]: event.target.value }));
              }}
            />
          </label>
        );
      })}
    </PersonalDataDialog>
  );
}
