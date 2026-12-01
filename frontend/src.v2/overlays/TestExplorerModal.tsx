import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileCode2, Play, RefreshCcw } from "../lib/icons";
import { useI18n } from "../i18n";
import { useAppStore } from "../stores";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { appendOutputLog } from "../lib/output-channels";
import { requestTerminalTaskCommand } from "../lib/workspace-tasks";
import {
  fetchWorkspaceTests,
  filterWorkspaceTestSuites,
  type TestFrameworkFilter,
  type WorkspaceTestSuite,
} from "../lib/workspace-tests";
import "./CommandPalette.css";
import "./UnifiedSearchDialog.css";

export function TestExplorerModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t: tr } = useI18n();
  const workingDirectory = useAppStore((s) => s.workingDirectory);
  const openTerminal = useAppStore((s) => s.openTerminal);
  const openEditorFile = useAppStore((s) => s.openEditorFile);
  const dialogRef = useFocusTrap(open);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [framework, setFramework] = useState<TestFrameworkFilter>("all");
  const [suites, setSuites] = useState<WorkspaceTestSuite[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const loadSuites = useCallback(async () => {
    if (!workingDirectory) {
      setSuites([]);
      setTruncated(false);
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await fetchWorkspaceTests(workingDirectory);
      setSuites(result.suites);
      setTruncated(result.truncated);
      setExpanded((prev) => {
        const next = { ...prev };
        for (const suite of result.suites.slice(0, 3)) {
          if (next[suite.path] === undefined) next[suite.path] = true;
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("扫描工作区测试失败"));
      setSuites([]);
    } finally {
      setLoading(false);
    }
  }, [workingDirectory, tr]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    inputRef.current?.focus();
    void loadSuites();
  }, [open, loadSuites]);

  const filtered = useMemo(
    () => filterWorkspaceTestSuites(suites, query, framework),
    [suites, query, framework],
  );
  const visibleCaseCount = useMemo(
    () => filtered.reduce((sum, suite) => sum + suite.cases.length, 0),
    [filtered],
  );

  if (!open) return null;

  const runTestCommand = (command: string) => {
    if (!command.trim()) return;
    appendOutputLog("Runtime", "info", `test: ${command}`);
    openTerminal();
    requestTerminalTaskCommand(command);
    onClose();
  };

  const openSourceLocation = (path: string, line?: number) => {
    openEditorFile(path, undefined, line ? { line, exact: true } : undefined);
    onClose();
  };

  return (
    <div className="overlay-backdrop unified-search-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal-content command-palette-surface unified-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("测试资源管理器")}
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
        <div className="flex items-center gap-2 px-3 py-2 border-b" style={{ borderColor: "var(--border-subtle)" }}>
          <input
            ref={inputRef}
            className="command-palette-input flex-1 border-0"
            placeholder={tr("搜索测试文件或用例...")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            type="button"
            className="mc-icon-btn"
            aria-label={tr("刷新测试列表")}
            title={tr("刷新测试列表")}
            onClick={() => { void loadSuites(); }}
          >
            <RefreshCcw size={14} aria-hidden="true" />
          </button>
        </div>
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b text-xs" style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}>
          <div className="inline-flex items-center gap-1" role="group" aria-label={tr("筛选测试框架")}>
            {(["all", "pytest", "vitest"] as const).map((item) => (
              <button
                key={item}
                type="button"
                className="px-2 py-0.5 rounded-[4px] border cursor-pointer"
                style={{
                  borderColor: framework === item ? "var(--accent-primary)" : "var(--border-subtle)",
                  background: framework === item ? "var(--accent-soft)" : "var(--surface-raised)",
                  color: framework === item ? "var(--text-primary)" : "var(--text-secondary)",
                }}
                onClick={() => setFramework(item)}
              >
                {item === "all" ? tr("全部") : item}
              </button>
            ))}
          </div>
          <span>
            {tr("{v0} 套件 · {v1} 用例", { v0: filtered.length, v1: visibleCaseCount })}
            {truncated ? ` · ${tr("结果已截断")}` : ""}
          </span>
        </div>
        <div className="command-palette-listbox" role="tree" aria-label={tr("工作区测试列表")}>
          {loading ? (
            <div className="command-palette-state">{tr("正在扫描测试...")}</div>
          ) : error ? (
            <div className="command-palette-state" role="alert" style={{ color: "var(--state-danger)" }}>{error}</div>
          ) : filtered.length === 0 ? (
            <div className="command-palette-state">{tr("未检测到工作区测试")}</div>
          ) : (
            filtered.map((suite) => {
              const isExpanded = Boolean(query.trim()) || Boolean(expanded[suite.path]);
              return (
                <div key={suite.path} role="treeitem" aria-expanded={isExpanded}>
                  <div className="command-palette-option flex items-center gap-1.5">
                    <button
                      type="button"
                      className="inline-flex items-center justify-center border-0 bg-transparent p-0.5 cursor-pointer"
                      aria-label={isExpanded ? tr("折叠测试套件") : tr("展开测试套件")}
                      onClick={() => setExpanded((prev) => ({ ...prev, [suite.path]: !isExpanded }))}
                    >
                      {isExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                    </button>
                    <button
                      type="button"
                      className="flex-1 min-w-0 text-left truncate border-0 bg-transparent p-0 cursor-pointer"
                      style={{ color: "var(--text-primary)", fontFamily: "var(--font-mono)" }}
                      title={suite.path}
                      onClick={() => setExpanded((prev) => ({ ...prev, [suite.path]: !isExpanded }))}
                    >
                      {suite.path}
                    </button>
                    <kbd className="mc-kbd" style={{ color: "var(--text-muted)" }}>{suite.framework}</kbd>
                    <button
                      type="button"
                      className="mc-icon-btn"
                      aria-label={tr("打开测试文件 {v0}", { v0: suite.path })}
                      title={tr("打开测试文件 {v0}", { v0: suite.path })}
                      onClick={() => openSourceLocation(suite.path)}
                    >
                      <FileCode2 size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="mc-icon-btn"
                      aria-label={tr("运行测试文件 {v0}", { v0: suite.path })}
                      title={tr("运行测试文件 {v0}", { v0: suite.path })}
                      onClick={() => runTestCommand(suite.command)}
                    >
                      <Play size={13} aria-hidden="true" />
                    </button>
                  </div>
                  {isExpanded && suite.cases.map((tc) => (
                    <div
                      key={tc.id}
                      className="command-palette-option flex items-center gap-2 pl-8"
                      role="treeitem"
                    >
                      <button
                        type="button"
                        className="flex-1 min-w-0 text-left truncate border-0 bg-transparent p-0 cursor-pointer text-xs"
                        style={{ color: "var(--text-secondary)" }}
                        title={`${tc.name} (L${tc.line})`}
                        onClick={() => openSourceLocation(suite.path, tc.line)}
                      >
                        {tc.name}
                      </button>
                      <span className="text-xs" style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                        L{tc.line}
                      </span>
                      <button
                        type="button"
                        className="mc-icon-btn"
                        aria-label={tr("运行测试用例 {v0}", { v0: tc.name })}
                        title={tr("运行测试用例 {v0}", { v0: tc.name })}
                        onClick={() => runTestCommand(tc.command)}
                      >
                        <Play size={12} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
