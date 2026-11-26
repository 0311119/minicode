import { useI18n } from "../i18n";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Check, Folder, GitBranch, Laptop, Plus, Search, X } from "../lib/icons";
import { Tip } from "../components/Tooltip";
import { useAppStore } from "../stores";
import { activateWorkspaceFolder } from "../workspace/openWorkspaceFolder";
import { projectExecutionRoot, projectOwnsWorkspace, projectWorkspaceRoots } from "../lib/project-registry";
import { canonicalWorkspacePath, workspaceDisplayName } from "../lib/workspace-display";
import { workspaceRootsEqual } from "../lib/workspace-path";
import { isDesktop } from "../desktop/runtime";
import { usePanelVisible } from "../shell/panelVisibility";

const projectName = (root: string) => workspaceDisplayName(canonicalWorkspacePath(root));
type ProjectMenuPosition = { left: number; top: number; minWidth: number; maxWidth: number; maxHeight: number; side: "top" | "bottom" };

export function ProjectScopePicker() {
  const { t: tr } = useI18n();
  const visible = usePanelVisible();
  const workingDirectory = useAppStore(state => state.workingDirectory);
  const projects = useAppStore(state => state.recentWorkspaces);
  const workspaceGit = useAppStore(state => state.workspaceGit);
  const appMode = useAppStore(state => state.appMode);
  const conversationId = useAppStore(state => state.conversationId);
  const conversation = useAppStore(state => state.conversations.find(item => item.id === state.conversationId));
  const draftId = useAppStore(state => state.activeConversationDraftId);
  const workspaceRoot = conversation?.executionCwd && !conversation.workspaceRoot && !conversation.worktreePath ? "" : workingDirectory;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuPosition, setMenuPosition] = useState<ProjectMenuPosition | null>(null);
  const menuReady = menuPosition !== null;
  const [clearSuppressed, setClearSuppressed] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const selectedValueId = useId();
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  const clearProject = () => {
    close();
    if (workspaceRoot) useAppStore.getState().startConversationDraft({ bindWorkspace: false, appMode: "cowork" });
  };
  useEffect(() => {
    if (!visible) return;
    const openPicker = () => { setQuery(""); setOpen(true); };
    window.addEventListener("composer:open-project-picker", openPicker);
    return () => window.removeEventListener("composer:open-project-picker", openPicker);
  }, [visible]);
  useEffect(() => { setOpen(false); }, [workspaceRoot, draftId, conversation?.id, visible]);
  useLayoutEffect(() => {
    if (!open || !visible) { setMenuPosition(null); return; }
    const place = () => {
      const anchor = trigger.current;
      const surface = menu.current;
      if (!anchor || !surface) return;
      const viewport = window.visualViewport;
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const viewportRight = viewportLeft + viewportWidth;
      const viewportBottom = viewportTop + viewportHeight;
      const rect = anchor.getBoundingClientRect();
      // ZZgR -> nzx4: start alignment, 6px collisions and 5px standalone gap.
      const maxWidth = Math.max(0, viewportWidth - 16);
      const minWidth = Math.min(260, maxWidth);
      const width = Math.min(maxWidth, Math.max(minWidth, surface.offsetWidth || minWidth));
      const options = surface.querySelector<HTMLDivElement>(".composer-project-options");
      const contentHeight = surface.scrollHeight + Math.max(0, (options?.scrollHeight ?? 0) - (options?.clientHeight ?? 0));
      const desiredHeight = Math.min(350, contentHeight);
      const above = Math.max(0, rect.top - viewportTop - 6 - 5);
      const below = Math.max(0, viewportBottom - rect.bottom - 6 - 5);
      const preferredSide = anchor.closest<HTMLElement>("[data-dropdown-overlay-side]")?.dataset.dropdownOverlaySide;
      let opensAbove = preferredSide === "top" || preferredSide === "auto" && above > below;
      if ((opensAbove ? above : below) < desiredHeight && (opensAbove ? below : above) > (opensAbove ? above : below)) opensAbove = !opensAbove;
      const maxHeight = Math.min(350, opensAbove ? above : below, Math.max(0, viewportHeight - 16));
      const height = Math.min(contentHeight, maxHeight);
      const left = Math.max(viewportLeft + 6, Math.min(rect.left, viewportRight - width - 6));
      const top = Math.max(viewportTop + 6, Math.min(opensAbove ? rect.top - height - 5 : rect.bottom + 5, viewportBottom - height - 6));
      const next: ProjectMenuPosition = { left, top, minWidth, maxWidth, maxHeight, side: opensAbove ? "top" : "bottom" };
      setMenuPosition(previous => previous && Object.keys(next).every(key => previous[key as keyof ProjectMenuPosition] === next[key as keyof ProjectMenuPosition]) ? previous : next);
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    observer?.observe(trigger.current!);
    observer?.observe(menu.current!);
    if (picker.current) observer?.observe(picker.current);
    const followScroll = (event: Event) => { if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) place(); };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", followScroll, true);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", followScroll, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [open, visible]);
  useEffect(() => {
    if (!open || !visible || !menuReady) return;
    menu.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
  }, [open, visible, menuReady]);
  useEffect(() => {
    if (!open || !visible) return;
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !picker.current?.contains(event.target) && !menu.current?.contains(event.target)) setOpen(false);
    };
    const blur = () => setOpen(false);
    document.addEventListener("mousedown", outside);
    window.addEventListener("blur", blur);
    return () => { document.removeEventListener("mousedown", outside); window.removeEventListener("blur", blur); };
  }, [open, visible]);
  const selectedProject = projects.find(project => project.path === conversation?.projectId)
    ?? projects.find(project => projectOwnsWorkspace(project, workspaceRoot));
  const filtered = projects.filter(project => `${project.name} ${project.path} ${projectWorkspaceRoots(project).join(" ")}`.toLowerCase().includes(query.toLowerCase()));
  const branch = workspaceRoot && workspaceGit && workspaceRootsEqual(workspaceGit.currentPath, workspaceRoot)
    ? workspaceGit.branch
    : workspaceRoot && conversation && workspaceRootsEqual(conversation.worktreePath || conversation.workspaceRoot, workspaceRoot) ? conversation.gitBranch : undefined;
  const worktree = Boolean(workspaceRoot && (
    (workspaceGit?.isWorktree && workspaceRootsEqual(workspaceGit.currentPath, workspaceRoot))
    || (conversation?.worktreePath && workspaceRootsEqual(conversation.worktreePath, workspaceRoot))
  ));
  const localDesktop = isDesktop() && !window.__MINICODE_RUNTIME__?.remoteHost;
  const localCoworkHome = appMode === "cowork" && conversationId === null && localDesktop && !worktree;
  const clearAvailable = Boolean(workspaceRoot) && !open && !clearSuppressed;
  // The current runtime has no execution-target picker; keep this status read-only.
  const location = localDesktop && (localCoworkHome || workspaceRoot)
    ? <span className="composer-scope-location" data-location-kind={worktree ? "worktree" : "local"}>
      <Laptop size={16} aria-hidden="true" /><span>{localCoworkHome ? tr("此计算机") : worktree ? tr("工作树") : tr("本地")}</span>
    </span> : null;
  return <div ref={picker} className="composer-project-scope">
    {localCoworkHome && location}
    <div className="composer-project-trigger-wrapper" data-clear-selector-available={clearAvailable ? "" : undefined}
      onPointerEnter={() => setClearSuppressed(false)} onPointerLeave={() => setClearSuppressed(false)}
      onPointerDownCapture={event => {
        if (!(event.target instanceof Element) || !event.target.closest("[data-clear-selector-button]")) setClearSuppressed(true);
      }}>
      <button ref={trigger} type="button" className="composer-project-trigger" aria-label={tr("选择项目")} aria-describedby={selectedValueId}
        aria-expanded={open && visible} aria-controls={open && visible ? menuId : undefined} aria-haspopup="dialog" data-composer-navigation-target="workspace-project" title={workspaceRoot}
        onClick={() => { setOpen(value => !value); setQuery(""); }}>
        <Folder size={16} className="composer-project-icon" data-clear-selector-icon="" aria-hidden="true" />
        <span id={selectedValueId} className="composer-project-label">{selectedProject?.name || (workspaceRoot ? projectName(workspaceRoot) : tr("选择项目"))}</span>
      </button>
      {workspaceRoot && <Tip content={clearAvailable ? tr("不在项目中工作") : null} open={clearAvailable ? undefined : false}>
        <button type="button" className="composer-project-clear" tabIndex={-1} aria-label={tr("不在项目中工作")}
          data-clear-selector-button="" disabled={!clearAvailable} onClick={clearProject}>
          <X size={16} aria-hidden="true" />
        </button>
      </Tip>}
      {open && visible && createPortal(<div ref={menu} id={menuId} className="mc-dropdown-menu composer-project-menu" role="dialog" aria-label={tr("选择项目")}
        data-side={menuPosition?.side ?? "bottom"} style={{ position: "fixed", left: menuPosition?.left ?? 0, top: menuPosition?.top ?? 0,
          bottom: "auto", right: "auto", minWidth: menuPosition?.minWidth, maxWidth: menuPosition?.maxWidth, maxHeight: menuPosition?.maxHeight,
          visibility: menuPosition ? undefined : "hidden", "--mc-menu-origin": menuPosition?.side === "top" ? "bottom left" : "top left" } as CSSProperties} onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        if (event.target instanceof HTMLInputElement && event.key !== "ArrowDown") return;
        event.preventDefault(); event.stopPropagation();
        const buttons = Array.from(menu.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        if (!buttons.length) return;
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
          : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      }}>
        <label><Search size={15} /><input aria-label={tr("搜索项目")} placeholder={tr("搜索项目")} value={query} onChange={event => setQuery(event.target.value)} /></label>
        <div className="composer-project-options">
          {filtered.map(project => <button type="button" key={project.path} aria-pressed={project.path === selectedProject?.path} title={projectWorkspaceRoots(project).join("\n")} onClick={() => {
            close(); if (!projectOwnsWorkspace(project, workspaceRoot)) {
              if (draftId) useAppStore.getState().startConversationDraft({ bindWorkspace: true, workspaceRoot: projectExecutionRoot(project), appMode: "cowork" });
              else void activateWorkspaceFolder(projectExecutionRoot(project), "cowork");
            }
          }}><Folder size={16} /><span>{project.name || projectName(project.path)}</span>{project.path === selectedProject?.path && <Check size={16} className="composer-project-selected" aria-hidden="true" />}</button>)}
          {!filtered.length && <p className="composer-add-status">{tr("没有匹配的项目")}</p>}
        </div>
        <div className="composer-project-actions">
          <button type="button" onClick={() => { close(); useAppStore.setState({ projectEditTarget: "create" }); }}><Plus size={16} /><span>{tr("新建项目")}</span></button>
          <button type="button" aria-pressed={!workspaceRoot} onClick={clearProject}><X size={16} /><span>{tr("不在项目中工作")}</span></button>
        </div>
      </div>, document.body)}
    </div>
    {!localCoworkHome && location}
    {branch && <button type="button" className="composer-scope-branch" aria-label={tr("查看分支 {branch}", { branch })} title={branch} onClick={() => useAppStore.getState().openBottomTab("git")}><GitBranch size={16} /><span>{branch}</span></button>}
  </div>;
}
