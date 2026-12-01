import { useI18n } from "../i18n";
import { memo, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { ChevronRight, LoaderCircle } from "../lib/icons";
import type { WorkspaceTreeNode } from "../protocol/workspace";
import { useAppStore } from "../stores";
import { workspaceFilePathComparisonKey, workspaceRootsEqual } from "../lib/workspace-path";
import {
  clearActiveTreeDrag,
  FILE_TREE_DRAG_MIME,
  readTreeDragPayload,
  resolveDropOrPasteTarget,
  setActiveTreeDrag,
  type FileTreeDragPayload,
} from "./fileTreeClipboard";
import {
  type GitStatus,
  type ExplorerDensity,
  type ContextMenuState,
  ROW_HEIGHT,
  GIT_STATUS_COLOR,
  GIT_STATUS_LABEL,
  treeChevronStyle,
  treeIconStyle,
  gitBadgeStyle,
  folderCountStyle,
  fileMetaStyle,
} from "./fileTreeTypes";
import {
  nodeMatchesQuery,
  filteredChildren,
  isSameTreePath,
  formatFileMeta,
  formatBytes,
  iconColor,
  fileIcon,
  folderIcon,
} from "./fileTreeHelpers";

export const TreeNode = memo(({
  node,
  depth,
  gitMap,
  loadingPaths,
  expandedPaths,
  query,
  workingDirectory,
  activeEditorPath,
  density,
  onToggleExpanded,
  onContextMenu,
  onNavigate,
  onMovePath,
  cutPath,
}: {
  node: WorkspaceTreeNode;
  depth: number;
  gitMap: Map<string, GitStatus>;
  loadingPaths: Set<string>;
  expandedPaths: Set<string>;
  query: string;
  workingDirectory: string;
  activeEditorPath: string | null;
  density: ExplorerDensity;
  onToggleExpanded: (path: string, shouldLoad?: boolean) => void;
  onContextMenu: (menu: ContextMenuState) => void;
  onNavigate?: () => void;
  onMovePath?: (sourcePath: string, sourceIsDir: boolean, targetDirPath: string) => void;
  cutPath?: string | null;
}) => {
  const { t: tr } = useI18n();
  const [isDropTarget, setIsDropTarget] = useState(false);
  const hasQuery = query.trim().length > 0;
  const expanded = expandedPaths.has(node.path) || (hasQuery && nodeMatchesQuery(node, query));
  const loading = loadingPaths.has(node.path);
  const selected = !node.is_dir && isSameTreePath(activeEditorPath, node.path, workingDirectory);
  const isCut = Boolean(cutPath && isSameTreePath(cutPath, node.path, workingDirectory));
  const draggable = node.path !== "." && !isSameTreePath(node.path, workingDirectory, workingDirectory);
  // filteredChildren walks + sorts the child list; compute it once per render
  // instead of twice (childCount badge + the recursive map below).
  const visibleChildren = useMemo(() => filteredChildren(node, query), [node, query]);
  const childCount = node.is_dir ? visibleChildren.length : 0;
  const gitStatus = gitMap.get(workspaceFilePathComparisonKey(node.path, workingDirectory));
  const toggle = () => {
    if (node.is_dir) onToggleExpanded(node.path, !expanded && (node.children?.length ?? 0) === 0);
  };

  const openFile = (preserveFocus = false) => {
    if (!node.is_dir) {
      useAppStore.getState().openEditorFile(node.path, node.name, { exact: true, preview: true, preserveFocus });
      onNavigate?.();
    }
  };

  const handleContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onContextMenu({ x: e.clientX, y: e.clientY, path: node.path, isDir: node.is_dir });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      node.is_dir ? toggle() : openFile();
    } else if (e.key === "ArrowRight" && node.is_dir && !expanded) {
      e.preventDefault();
      onToggleExpanded(node.path, (node.children?.length ?? 0) === 0);
    } else if (e.key === "ArrowLeft" && node.is_dir && expanded) {
      e.preventDefault();
      onToggleExpanded(node.path, false);
    }
  };

  const canDropHere = (payload: FileTreeDragPayload | null): payload is FileTreeDragPayload => {
    if (!node.is_dir || !onMovePath || !payload) return false;
    if (!workspaceRootsEqual(payload.workspaceRoot, workingDirectory)) return false;
    return resolveDropOrPasteTarget(payload.path, payload.isDir, node.path, workingDirectory, "move") !== null;
  };

  return (
    <div>
      <div
        role="treeitem"
        tabIndex={0}
        className="tree-node-hover"
        draggable={draggable}
        data-selected={selected || undefined}
        data-cut={isCut || undefined}
        data-drop-target={isDropTarget || undefined}
        aria-expanded={node.is_dir ? expanded : undefined}
        aria-selected={selected}
        aria-level={depth + 1}
        data-tree-path={node.path}
        onClick={node.is_dir ? toggle : () => openFile(true)}
        onDoubleClick={() => { if (!node.is_dir) useAppStore.getState().openEditorFile(node.path, node.name, { exact: true, preview: false }); }}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        onDragStart={(e) => {
          if (!draggable) return;
          const payload: FileTreeDragPayload = {
            path: node.path,
            isDir: node.is_dir,
            workspaceRoot: workingDirectory,
          };
          setActiveTreeDrag(payload);
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData(FILE_TREE_DRAG_MIME, JSON.stringify(payload));
          }
        }}
        onDragEnd={() => {
          clearActiveTreeDrag();
          setIsDropTarget(false);
        }}
        onDragOver={(e) => {
          const payload = readTreeDragPayload(e.dataTransfer);
          if (!canDropHere(payload)) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          if (!isDropTarget) setIsDropTarget(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsDropTarget(false);
          }
        }}
        onDrop={(e) => {
          const payload = readTreeDragPayload(e.dataTransfer);
          setIsDropTarget(false);
          if (!canDropHere(payload)) return;
          e.preventDefault();
          e.stopPropagation();
          clearActiveTreeDrag();
          onMovePath?.(payload.path, payload.isDir, node.path);
        }}
        title={formatFileMeta(node)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          height: ROW_HEIGHT[density],
          margin: "1px 7px",
          padding: "0 8px",
          paddingLeft: 8 + depth * 15,
          cursor: "pointer",
          opacity: isCut ? 0.6 : undefined,
          color: selected ? "var(--text-primary)" : node.is_dir ? "var(--text-primary)" : "var(--text-secondary)",
          background: isDropTarget ? "var(--surface-hover)" : selected ? "var(--surface-active)" : "transparent",
          border: "1px solid transparent",
          borderColor: isDropTarget ? "var(--accent-primary)" : "transparent",
          borderRadius: 8,
          boxShadow: "none",
          transition: "background-color var(--transition-micro), border-color var(--transition-micro), box-shadow var(--transition-micro)",
        }}
      >
        <span className="file-tree-chevron" style={treeChevronStyle} aria-hidden="true">
          {node.is_dir ? (
            <ChevronRight size={14} style={{ transform: expanded ? "rotate(90deg)" : "rotate(0deg)", transition: "transform var(--transition-fast)" }} />
          ) : (
            <span style={{ width: 14 }} />
          )}
        </span>
        <span style={{ ...treeIconStyle, color: iconColor(node) }} aria-hidden="true">
          {node.is_dir
            ? expanded
              ? folderIcon(true, 18, node.name)
              : folderIcon(false, 18, node.name)
            : fileIcon(node.name)}
        </span>
        <span style={{
          flex: 1,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          fontSize: "var(--text-sm)",
          lineHeight: "20px",
          fontFamily: "var(--font-ui)",
          color: gitStatus ? GIT_STATUS_COLOR[gitStatus] : undefined,
          fontWeight: selected ? 620 : node.is_dir ? 540 : 440,
        }}>
          {node.name}
        </span>
        {node.is_dir && childCount > 0 && density === "comfortable" && (
          <span style={folderCountStyle}>{childCount}</span>
        )}
        {typeof node.size_bytes === "number" && !node.is_dir && density === "comfortable" && !gitStatus && (
          <span style={fileMetaStyle}>{formatBytes(node.size_bytes)}</span>
        )}
        {gitStatus && (
          <span style={{ ...gitBadgeStyle, color: GIT_STATUS_COLOR[gitStatus] }}>
            {GIT_STATUS_LABEL[gitStatus]}
          </span>
        )}
        {loading && (
          <span role="status" aria-label={tr("正在加载 {v0}", { v0: node.name })} style={{ color: "var(--text-muted)", flexShrink: 0, display: "inline-flex" }}>
            <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
          </span>
        )}
      </div>
      {expanded && node.children && (
        <div style={{ position: "relative", marginLeft: depth > 0 ? 0 : 0 }}>
          {depth >= 0 && (
            <span style={{
              position: "absolute",
              left: 21 + depth * 15,
              top: 0,
              bottom: 0,
              width: 1,
              background: "var(--border-subtle)",
              opacity: 0.35,
              pointerEvents: "none",
            }} />
          )}
          {visibleChildren.map((child) => (
            <TreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
              gitMap={gitMap}
              loadingPaths={loadingPaths}
              expandedPaths={expandedPaths}
              query={query}
              workingDirectory={workingDirectory}
              activeEditorPath={activeEditorPath}
              density={density}
              onToggleExpanded={onToggleExpanded}
              onContextMenu={onContextMenu}
              onNavigate={onNavigate}
              onMovePath={onMovePath}
              cutPath={cutPath}
            />
          ))}
        </div>
      )}
    </div>
  );
});
