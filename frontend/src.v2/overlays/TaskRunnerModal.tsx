import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { useAppStore } from "../stores";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { appendOutputLog } from "../lib/output-channels";
import {
  discoverWorkspaceTasks,
  requestTerminalTaskCommand,
  type WorkspaceTaskItem,
} from "../lib/workspace-tasks";
import "./CommandPalette.css";
import "./UnifiedSearchDialog.css";

export function TaskRunnerModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t: tr } = useI18n();
  const workingDirectory = useAppStore((s) => s.workingDirectory);
  const openTerminal = useAppStore((s) => s.openTerminal);
  const dialogRef = useFocusTrap(open);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [tasks, setTasks] = useState<WorkspaceTaskItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIdx(0);
    inputRef.current?.focus();
    if (!workingDirectory) {
      setTasks([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void discoverWorkspaceTasks(workingDirectory)
      .then((list) => {
        if (!cancelled) setTasks(list);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, workingDirectory]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter(
      (task) =>
        task.label.toLowerCase().includes(q)
        || task.command.toLowerCase().includes(q)
        || (task.detail?.toLowerCase().includes(q) ?? false),
    );
  }, [tasks, query]);

  if (!open) return null;

  const clampedIdx = filtered.length ? Math.min(activeIdx, filtered.length - 1) : 0;

  const executeTask = (task: WorkspaceTaskItem | undefined) => {
    if (!task) return;
    appendOutputLog("Runtime", "info", `task: ${task.command}`);
    openTerminal();
    requestTerminalTaskCommand(task.command);
    onClose();
  };

  return (
    <div className="overlay-backdrop unified-search-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal-content command-palette-surface unified-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("工作区任务")}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <input
          ref={inputRef}
          className="command-palette-input"
          placeholder={tr("搜索工作区任务...")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIdx(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
            } else if (event.key === "Enter") {
              event.preventDefault();
              executeTask(filtered[clampedIdx]);
            }
          }}
        />
        <div className="command-palette-listbox" role="listbox" aria-label={tr("工作区任务")}>
          {loading ? (
            <div className="command-palette-state">{tr("正在扫描任务...")}</div>
          ) : filtered.length === 0 ? (
            <div className="command-palette-state">{tr("未检测到工作区任务")}</div>
          ) : (
            filtered.map((task, idx) => (
              <button
                key={task.id}
                type="button"
                className="command-palette-option"
                role="option"
                aria-selected={idx === clampedIdx}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => executeTask(task)}
              >
                <span style={{ flex: 1, minWidth: 0, display: "grid", gap: 3 }}>
                  <span>{task.label}</span>
                  {task.detail && <span className="command-palette-preview">{task.detail}</span>}
                </span>
                <kbd className="mc-kbd" style={{ color: "var(--text-muted)" }}>{task.source}</kbd>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
