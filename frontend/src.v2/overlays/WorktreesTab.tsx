import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Info, SquarePen, Trash2 } from "../lib/icons";
import { useI18n } from "../i18n";
import { useAppStore } from "../stores";
import { apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "../protocol/api";
import { showConfirm } from "./DialogService";
import { isImeComposingEvent } from "../hooks/useFocusTrap";
import { SelectMenu } from "../components/SelectMenu";
import { Tip } from "../components/Tooltip";
import { pushToast } from "./ToastContainer";
import { SettingsSourceIcon } from "./SettingsSourceIcon";
import "./WorktreesTab.css";

type CreationPreference = "ask" | "always" | "dirty" | "never";
type RepositoryPreference = { repository: { host_id: "local"; common_dir: string; root: string }; preference: CreationPreference | null; cwd: string | null };
const creationLabels = { ask: "需要时询问", always: "始终允许", dirty: "工作区有未提交更改时允许", never: "从不创建" } as const;
type Preferences = { default_creation_preference: CreationPreference; confirm_before_delete: boolean; worktree_root: string; default_worktree_root: string; auto_cleanup_enabled: boolean; keep_count: number; upstream_refresh_mode: "best-effort" | "never" };
type ManagedWorktree = { path: string; repo_root: string; branch: string; pinned: boolean; conversation_ids: string[]; can_remove: boolean; protection_reason: string };
const EMPTY_CONVERSATIONS: never[] = [];
const describeError = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
export function WorktreesTab({ active = true }: { active?: boolean }) {
  const { t } = useI18n();
  const conversations = useAppStore(state => active ? state.conversations : EMPTY_CONVERSATIONS);
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [repositories, setRepositories] = useState<RepositoryPreference[]>([]);
  const [repositoriesExpanded, setRepositoriesExpanded] = useState(false);
  const repositoryListId = useId();
  const [trees, setTrees] = useState<ManagedWorktree[]>([]);
  const [root, setRoot] = useState<string | null>(null);
  const [count, setCount] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmingAutoCleanupDisable, setConfirmingAutoCleanupDisable] = useState(false);
  const busy = saving || removing;
  const [loading, setLoading] = useState(active);
  const [revision, setRevision] = useState(0);
  const readOperation = useRef<AbortController>();
  const removalOperation = useRef<symbol>();
  const autoCleanupConfirmOperation = useRef<symbol>();
  useEffect(() => {
    setRemoving(false);
    setConfirmingAutoCleanupDisable(false);
    return () => {
      removalOperation.current = undefined;
      autoCleanupConfirmOperation.current = undefined;
    };
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const controller = readOperation.current = new AbortController(); setError("");
    setLoading(true);
    const reads = ["/api/settings/worktrees", "/api/settings/worktrees/managed", "/api/settings/worktrees/repositories"].map(async path => {
      const response = await fetchWithTimeout(new URL(path, apiBase()), { headers: authHeaders(), signal: controller.signal });
      if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
      return response.json();
    });
    void Promise.all(reads).then(([next, managed, repositoryRules]) => { if (!controller.signal.aborted) { setRepositories(Array.isArray((repositoryRules as { repositories?: RepositoryPreference[] })?.repositories) ? (repositoryRules as { repositories: RepositoryPreference[] }).repositories : []); setPreferences(next as Preferences); setTrees(Array.isArray((managed as { worktrees?: ManagedWorktree[] })?.worktrees) ? (managed as { worktrees: ManagedWorktree[] }).worktrees : []); } })
      .catch(reason => { if (!controller.signal.aborted) setError(describeError(reason)); });
    void Promise.allSettled(reads).then(() => {
      if (!controller.signal.aborted) setLoading(false);
      if (readOperation.current === controller) readOperation.current = undefined;
    });
    return () => controller.abort();
  }, [active, revision]);
  const write = async (path: string, patch: unknown, receive: (value: unknown) => void) => {
    // A read that started before this write could land after it and revert the
    // saved value; cancel it and reload once the write has settled.
    const interrupted = readOperation.current && !readOperation.current.signal.aborted;
    readOperation.current?.abort(); setLoading(false);
    setSaving(true); setError("");
    let saved = false;
    try {
      const response = await fetchWithTimeout(new URL(path, apiBase()), { method: "PUT", headers: authHeaders({ "content-type": "application/json" }), body: JSON.stringify(patch) });
      if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
      receive(await response.json());
      saved = true; setError("");
    } catch (reason) { setError(describeError(reason)); }
    finally {
      const overlapped = readOperation.current && !readOperation.current.signal.aborted;
      readOperation.current?.abort(); readOperation.current = undefined;
      setLoading(false); setSaving(false);
      if (saved && (interrupted || overlapped)) setRevision(value => value + 1);
    }
    return saved;
  };
  const save = (patch: Partial<Preferences>) => write("/api/settings/worktrees", patch, value => {
    setPreferences(value as Preferences);
    if ("worktree_root" in patch) setRoot(null);
    if ("keep_count" in patch) setCount(null);
  });
  const saveRepository = (row: RepositoryPreference, preference: CreationPreference | null) =>
    write("/api/settings/worktrees/repositories", { repository: row.repository, cwd: row.cwd, preference }, value => {
      setRepositories((value as { repositories: RepositoryPreference[] }).repositories);
    });
  const remove = async (tree: ManagedWorktree) => {
    if (!active || removalOperation.current) return;
    const operation = removalOperation.current = Symbol();
    const current = () => removalOperation.current === operation;
    setRemoving(true); setError("");
    try {
      if (preferences?.confirm_before_delete !== false) {
        let dontAskAgain = false;
        const confirmed = await showConfirm({ title: t("删除此工作树？"), confirmLabel: t("删除工作树"), danger: true,
          message: <div className="settings-worktree-delete-copy"><p>{t("这将删除工作树中的文件。删除前会保存快照，以便恢复。")}</p><code>{tree.path}</code>
            <label className="settings-worktree-delete-remember"><input type="checkbox" name="dontAskAgain" onChange={event => { dontAskAgain = event.target.checked; }} /><span>{t("不再询问")}</span></label></div> });
        if (!current() || !confirmed) return;
        if (dontAskAgain) {
          const saved = await save({ confirm_before_delete: false });
          if (!current()) return;
          if (!saved) pushToast(t("无法保存工作树删除偏好。"), "error");
        }
      }
      const response = await fetchWithTimeout(new URL("/api/settings/worktrees/remove", apiBase()), { method: "POST", headers: authHeaders({ "content-type": "application/json" }), body: JSON.stringify({ path: tree.path }) });
      if (!current()) return;
      if (!response.ok) throw new Error(errorMessageFromResponseText(await response.text(), response.statusText));
      const result = await response.json() as { removed: boolean; error?: string };
      if (!result.removed) throw new Error(result.error === "Worktree has local changes" ? t("工作树有未提交的更改，无法删除。") : result.error || t("无法删除工作树。"));
      setRevision(value => value + 1);
    } catch (reason) { if (current()) setError(describeError(reason)); }
    finally { if (current()) { removalOperation.current = undefined; setRemoving(false); } }
  };
  const commitRoot = () => {
    if (root === null || !preferences) return;
    if (root === preferences.worktree_root) {
      setRoot(null);
      return;
    }
    void save({ worktree_root: root });
  };
  const commitKeepCount = () => {
    if (count === null || !preferences) return;
    const trimmed = count.trim();
    if (!trimmed) {
      setCount(null);
      return;
    }
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric)) {
      setCount(null);
      return;
    }
    const nextCount = Math.max(1, Math.trunc(numeric));
    if (nextCount === preferences.keep_count) {
      setCount(null);
      return;
    }
    void save({ keep_count: nextCount });
  };
  const autoCleanupEnabled = preferences?.auto_cleanup_enabled ?? true;
  const toggleAutoCleanup = async () => {
    if (!preferences || busy || autoCleanupConfirmOperation.current) return;
    if (!preferences.auto_cleanup_enabled) {
      void save({ auto_cleanup_enabled: true });
      return;
    }
    const operation = autoCleanupConfirmOperation.current = Symbol();
    setConfirmingAutoCleanupDisable(true);
    let confirmed = false;
    let stillCurrent = false;
    try {
      confirmed = await showConfirm({
        title: t("停用工作树自动删除？"),
        message: t("关闭后，MiniCode 将停止自动清理旧工作树，需要自行管理磁盘空间。"),
        confirmLabel: t("停用自动删除"),
        cancelLabel: t("保持自动删除"),
      });
    } finally {
      stillCurrent = autoCleanupConfirmOperation.current === operation;
      if (stillCurrent) {
        autoCleanupConfirmOperation.current = undefined;
        setConfirmingAutoCleanupDisable(false);
      }
    }
    if (!stillCurrent || !confirmed) return;
    void save({ auto_cleanup_enabled: false });
  };
  const isEmpty = preferences !== null && trees.length === 0;
  const savedRepositoryCount = repositories.filter(row => row.preference !== null).length;
  const repositoryName = (row: RepositoryPreference) => row.repository.root.split(/[\\/]/).filter(Boolean).pop() || row.repository.root;
  const duplicateNames = new Set(repositories.map(repositoryName).filter((name, index, names) => names.indexOf(name) !== index));
  return <>
    {error && <p className="settings-worktrees-error" role="alert">{error}</p>}
    <div className="settings-worktrees-content">
      <section className="settings-group"><h3 className="settings-group-title">{t("创建与清理")}</h3><div className="settings-card">
        <div className="settings-row settings-row-compact"><div className="settings-row-copy"><div className="settings-row-title">{t("为编辑创建工作树")}</div><div className="settings-row-description">{t("MiniCode 可按需创建工作树，将它的编辑与你的编辑分开。")}</div></div>
          <SelectMenu ariaLabel={t("为编辑创建工作树")} className="settings-select settings-worktrees-creation-select" align="end" disabled={!preferences || busy} value={preferences?.default_creation_preference ?? "ask"} onValueChange={value => { if (value !== preferences?.default_creation_preference) void save({ default_creation_preference: value as CreationPreference }); }}>
            {Object.entries(creationLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </SelectMenu></div>
        {repositories.length > 0 && <div className="settings-worktrees-repository-rules">
          <button type="button" className="settings-row settings-row-compact settings-worktrees-repository-toggle" aria-expanded={repositoriesExpanded} aria-controls={repositoryListId} onClick={() => setRepositoriesExpanded(value => !value)}>
            <span className="settings-row-title">{savedRepositoryCount ? t("仓库规则 · 已保存 {count} 项", { count: savedRepositoryCount }) : t("仓库规则")}</span>{repositoriesExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
          {repositoriesExpanded && <div id={repositoryListId}>{repositories.map(row => {
            const name = repositoryName(row), duplicate = duplicateNames.has(name), label = duplicate ? row.repository.root : name;
            return <div key={row.repository.common_dir} className="settings-row settings-row-compact settings-worktrees-repository-row"><div className="settings-row-copy"><div className="settings-row-title" title={row.repository.root}>{name}</div>{duplicate && <div className="settings-row-description">{row.repository.root}</div>}</div>
              <div className="settings-worktrees-repository-actions">{row.preference !== null && <button type="button" className="settings-action-button" disabled={busy} aria-label={t("将 {repository} 重置为默认值", { repository: label })} onClick={() => void saveRepository(row, null)}>{t("重置")}</button>}
                <SelectMenu ariaLabel={t("{repository} 的工作树偏好", { repository: label })} className="settings-select settings-worktrees-creation-select" align="end" disabled={busy} value={row.preference ?? "inherit"} onValueChange={value => { const preference = value === "inherit" ? null : value as CreationPreference; if (preference !== row.preference) void saveRepository(row, preference); }}>
                  <option value="inherit">{t("使用默认值")}</option>{Object.entries(creationLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                </SelectMenu></div></div>;
          })}</div>}
        </div>}
        <div className="settings-row settings-row-compact"><div className="settings-row-copy"><div className="settings-row-title">{t("工作树根目录")}</div><div className="settings-row-description">{t("MiniCode 创建托管工作树的目录。留空则使用默认位置。")}</div></div><input className="settings-git-prefix" aria-label={t("工作树根目录")} disabled={!preferences || busy} placeholder={preferences?.default_worktree_root} value={root ?? preferences?.worktree_root ?? ""} onChange={event => setRoot(event.target.value)} onBlur={commitRoot} onKeyDown={event => { if (event.key === "Enter" && !isImeComposingEvent(event)) { event.preventDefault(); commitRoot(); } }} /></div>
        <div className="settings-row settings-row-compact"><div className="settings-row-copy"><div className="settings-row-title">{t("创建工作树前始终获取上游更新")}</div><div className="settings-row-description">{t("通常会在常规 Git 操作中获取分支更新。开启后还会在每次新建工作树前获取。")}</div></div><button type="button" className="settings-toggle" role="switch" aria-label={t("创建工作树前始终获取上游更新")} disabled={!preferences || busy} aria-checked={preferences?.upstream_refresh_mode === "best-effort"} data-active={preferences?.upstream_refresh_mode === "best-effort"} onClick={() => { void save({ upstream_refresh_mode: preferences!.upstream_refresh_mode === "best-effort" ? "never" : "best-effort" }); }}><span /></button></div>
        <div className="settings-row settings-row-compact"><div className="settings-row-copy"><div className="settings-row-title">{t("自动删除旧工作树")}</div><div className="settings-row-description"><span className="settings-worktrees-snapshot-copy">{t("先保存一份恢复快照")}<Tip inline interactive preventDismissOnClick content={t("在原仓库中保存本地提交和当前文件更改（包括 Git 未忽略的未跟踪文件），以便恢复工作树")}><button type="button" className="settings-worktrees-snapshot-info" aria-label={t("关于恢复快照")}><Info size={15} aria-hidden="true" /></button></Tip></span></div></div><button type="button" className="settings-toggle" role="switch" aria-label={t("自动删除旧工作树")} disabled={!preferences || busy} aria-checked={autoCleanupEnabled} data-active={autoCleanupEnabled} aria-haspopup={autoCleanupEnabled ? "dialog" : undefined} aria-expanded={autoCleanupEnabled ? confirmingAutoCleanupDisable : undefined} onClick={() => { void toggleAutoCleanup(); }}><span /></button></div>
        <div className="settings-row settings-row-compact"><div className="settings-row-copy"><div className="settings-row-title">{t("保留的工作树数量")}</div><div className="settings-row-description">{t("较旧的工作树会自动删除。已置顶或进行中的聊天所用的工作树会保留。")}</div></div><input type="number" min={1} step={1} inputMode="numeric" aria-label={t("保留的工作树数量")} disabled={!preferences || busy || !preferences.auto_cleanup_enabled} value={count ?? preferences?.keep_count ?? ""} onChange={event => setCount(event.target.value)} onBlur={commitKeepCount} onKeyDown={event => { if (event.key === "Enter" && !isImeComposingEvent(event)) { event.preventDefault(); commitKeepCount(); } }} /></div>
        <div className="settings-row settings-row-compact"><div className="settings-row-copy"><div className="settings-row-title">{t("删除工作树前询问")}</div><div className="settings-row-description">{t("适用于你手动删除的工作树。")}</div></div><button type="button" className="settings-toggle" role="switch" aria-label={t("删除工作树前询问")} disabled={!preferences || busy} aria-checked={preferences?.confirm_before_delete ?? true} data-active={preferences?.confirm_before_delete ?? true} onClick={() => void save({ confirm_before_delete: !preferences!.confirm_before_delete })}><span /></button></div>
      </div></section>
      <section className="settings-group"><div className="settings-section-heading settings-section-heading-row"><h3 className="settings-group-title">{t(isEmpty ? "暂无工作树" : "工作树")}</h3><button type="button" className="settings-icon-button settings-refresh-button settings-worktrees-refresh" aria-label={t("刷新")} title={t("刷新")} disabled={loading} aria-busy={loading} onClick={() => setRevision(value => value + 1)}>
        {loading ? <span className="settings-refresh-spinner"><SettingsSourceIcon icon="spinner" size={12} /></span> : <SettingsSourceIcon icon="refresh" />}
      </button></div>
        {!preferences && !error && <p className="settings-page-note" role="status">{t("正在获取工作树详情…")}</p>}
        <div className={isEmpty ? "settings-card settings-worktrees-empty-card" : "settings-card"}>
          {isEmpty && <p className="settings-worktrees-empty settings-section-description">{t("MiniCode 创建的工作树将显示在这里。")}</p>}
          {trees.map(tree => <details key={tree.path} className="settings-detail-block"><summary className="settings-row settings-row-compact"><span className="settings-row-copy"><span className="settings-row-title">{tree.repo_root.split(/[\\/]/).pop()} · {tree.branch}</span><span className="settings-row-description">{tree.path}</span></span></summary><div className="settings-worktrees-detail-body"><div className="settings-worktrees-detail-actions"><button type="button" className="settings-action-button" onClick={() => { const state = useAppStore.getState(); state.startConversationDraft({ bindWorkspace: true, workspaceRoot: tree.path, appMode: "cowork" }); }}><SquarePen size={15} />{t("在此工作树中新建聊天")}</button><button type="button" className="settings-action-button" disabled={busy || !tree.can_remove} title={tree.protection_reason} onClick={() => { void remove(tree); }}><Trash2 size={15} />{t("删除")}</button></div><h4 className="settings-worktrees-detail-heading">{t("已知聊天")}</h4><div className="settings-worktrees-known-chats">{tree.conversation_ids.map(id => <button type="button" className="settings-action-button" key={id} onClick={() => { const state = useAppStore.getState(); state.switchConversation(id); state.toggleSettings(); }}>{conversations.find(chat => chat.id === id)?.title || id}</button>)}</div></div></details>)}</div>
      </section>
    </div>
  </>;
}
