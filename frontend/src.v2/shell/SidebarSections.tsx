import { useState, type ReactElement, type ReactNode } from "react";
import { MoreHorizontal, Plus, SquarePen } from "../lib/icons";
import { ContextMenu } from "../components/ContextMenu";
import type { SidebarSection } from "../protocol/thread-metadata";
import { useI18n } from "../i18n";
import { SidebarSortableList, type SidebarDragBinding } from "./SidebarSortableList";
import { useProcessDisclosure } from "../agent-loop/components/useProcessDisclosure";

export function SidebarSectionFrame({ label, collapsed, onToggle, actions, children, className = "", binding, overlay = false }: {
  label: string;
  collapsed: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  binding?: SidebarDragBinding;
  overlay?: boolean;
}) {
  const { mounted, element } = useProcessDisclosure(!collapsed, true);
  return <section aria-label={label} className={`mc-sidebar-section ${className}`}>
    <div className="mc-sidebar-project-heading">
      <button ref={binding?.dragActivatorRef} {...binding?.dragAttributes} type="button"
        className="mc-sidebar-section-toggle" aria-expanded={!collapsed} onClick={onToggle}>
        <span className="mc-sidebar-project-label">{label}</span>
        <svg width={14} height={14} viewBox="0 0 20 21" fill="none" className="mc-sidebar-section-disclosure"
          data-collapsed={collapsed || undefined} data-source-icon="Yakm" aria-hidden="true">
          <path d="M15.2793 7.71101C15.539 7.45131 15.961 7.45131 16.2207 7.71101C16.4804 7.97071 16.4804 8.39272 16.2207 8.65242L10.4707 14.4024C10.211 14.6621 9.78902 14.6621 9.52932 14.4024L3.77932 8.65242L3.69436 8.54792C3.52385 8.28979 3.55205 7.93828 3.77932 7.71101C4.00659 7.48374 4.3581 7.45554 4.61623 7.62605L4.72073 7.71101L10 12.9903L15.2793 7.71101Z"
            fill="currentColor" stroke="currentColor" strokeWidth={0.6} />
        </svg>
      </button>
      {!overlay && actions && <div className="mc-sidebar-section-actions">{actions}</div>}
    </div>
    {!overlay && mounted && <div ref={element} className="mc-sidebar-section-body" aria-hidden={collapsed}>
      <div className="mc-sidebar-section-list">{children}</div>
    </div>}
  </section>;
}

type Props = {
  sections: SidebarSection[];
  visibleItemKeys: (section: SidebarSection) => string[];
  renderItem: (section: SidebarSection, key: string, binding?: SidebarDragBinding) => ReactElement | null;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  onNew: () => void;
  onEdit: (section: SidebarSection) => void;
  onRemove: (id: string) => void;
  onRead: (section: SidebarSection) => void;
  onArchive: (section: SidebarSection) => void;
  onNewChat: (section: SidebarSection) => void;
  onReorder: (section: SidebarSection | null, moved: string, before: string | null, visible: string[]) => Promise<boolean>;
};

export function SidebarSections(props: Props) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<{ section: SidebarSection; x: number; y: number; anchor: HTMLElement } | null>(null);
  const renderSection = (section: SidebarSection, binding?: SidebarDragBinding, overlay = false) => {
    const keys = props.visibleItemKeys(section), collapsed = props.collapsed.has(`section:${section.id}`);
    return <SidebarSectionFrame label={section.name} collapsed={collapsed} onToggle={() => props.onToggle(`section:${section.id}`)}
      className="mc-sidebar-custom-section" binding={binding} overlay={overlay} actions={<>
          <button type="button" className="btn-ghost mc-icon-button" aria-label={t("分组选项：{name}", { name: section.name })}
            aria-haspopup="menu" aria-expanded={menu?.section.id === section.id} onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setMenu({ section, x: rect.left, y: rect.bottom + 4, anchor: event.currentTarget }); }}><MoreHorizontal size={15} /></button>
          <button type="button" className="btn-ghost mc-icon-button" aria-label={t("在 {name} 中新建聊天", { name: section.name })}
            onClick={() => props.onNewChat(section)}><SquarePen size={15} /></button>
      </>}>
      <SidebarSortableList identifiers={keys} scope="section" ariaLabel={section.name}
        onDragStart={() => setMenu(null)} renderRow={(key, itemBinding) => props.renderItem(section, key, itemBinding)}
        renderOverlay={key => props.renderItem(section, key)} onReorder={(moved, before, visible) => props.onReorder(section, moved, before, visible)} />
    </SidebarSectionFrame>;
  };
  if (props.sections.length === 0) return null;
  return <>
    <SidebarSortableList scope="sections" identifiers={props.sections.map(section => section.id)} ariaLabel={t("移动到分组")}
      onDragStart={() => setMenu(null)} onReorder={(moved, before, visible) => props.onReorder(null, moved, before, visible)}
      renderRow={(id, binding) => renderSection(props.sections.find(section => section.id === id)!, binding)}
      renderOverlay={id => renderSection(props.sections.find(section => section.id === id)!, undefined, true)} />
    {menu && <ContextMenu position={menu} anchor={menu.anchor} onClose={() => setMenu(null)} items={[
      { label: t("编辑"), onClick: () => props.onEdit(menu.section) },
      { label: "", separator: true },
      { label: t("全部标记为已读"), onClick: () => props.onRead(menu.section) },
      { label: t("归档聊天"), onClick: () => props.onArchive(menu.section) },
      { label: "", separator: true },
      { label: t("新建分组"), icon: <Plus size={14} />, onClick: props.onNew },
      { label: t("移除"), onClick: () => props.onRemove(menu.section.id) },
    ]} />}
  </>;
}
