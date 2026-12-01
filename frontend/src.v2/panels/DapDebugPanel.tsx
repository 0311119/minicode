import { useEffect, useState } from "react";
import { ArrowDown, ArrowRight, ArrowUp, Bug, Play, Square, Trash2 } from "../lib/icons";
import { useI18n } from "../i18n";
import { useAppStore } from "../stores";
import { toWorkspaceRelativePath } from "./useGitGutterDecorations";
import {
  clearWorkspaceDebugBreakpoints,
  evaluateDebugExpression,
  fetchDebugSessionSnapshot,
  getActiveDebugSession,
  launchDebugSession,
  listWorkspaceDebugBreakpoints,
  sendDebugControlAction,
  subscribeWorkspaceDebug,
  syncDebugBreakpoints,
  toggleDebugBreakpoint,
  type DebugControlAction,
  type DebugSessionSnapshot,
} from "../lib/workspace-debug";
import { pushToast } from "../overlays/ToastContainer";

export function DapDebugPanel() {
  const { t: tr } = useI18n();
  const workingDirectory = useAppStore((s) => s.workingDirectory);
  const activeEditorPath = useAppStore((s) => s.activeEditorPath);
  const openEditorFile = useAppStore((s) => s.openEditorFile);
  const messagesCount = useAppStore((s) => s.messages.length);
  const toolCallCount = useAppStore((s) => s.toolCallCount);
  const isStreaming = useAppStore((s) => s.isStreaming);
  const isConnected = useAppStore((s) => s.isConnected);

  const [program, setProgram] = useState("");
  const [argsInput, setArgsInput] = useState("");
  const [stopOnEntry, setStopOnEntry] = useState(false);
  const [evalInput, setEvalInput] = useState("");
  const [evalOutput, setEvalOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const [, setEpoch] = useState(0);

  const session: DebugSessionSnapshot | null = getActiveDebugSession();
  const breakpoints = workingDirectory ? listWorkspaceDebugBreakpoints(workingDirectory) : {};

  useEffect(() => {
    return subscribeWorkspaceDebug(() => {
      setEpoch((prev) => prev + 1);
    });
  }, []);

  useEffect(() => {
    if (!activeEditorPath || !workingDirectory) return;
    const rel = toWorkspaceRelativePath(activeEditorPath, workingDirectory);
    if (rel && rel.endsWith(".py")) {
      setProgram((prev) => prev || rel);
    }
  }, [activeEditorPath, workingDirectory]);

  useEffect(() => {
    if (!workingDirectory || !session || (session.status !== "running" && session.status !== "starting")) {
      return;
    }
    const timer = window.setInterval(() => {
      void fetchDebugSessionSnapshot(workingDirectory, session.session_id).catch(() => {});
    }, 400);
    return () => window.clearInterval(timer);
  }, [workingDirectory, session]);

  useEffect(() => {
    const top = session?.status === "paused" ? session.stack_frames[0] : undefined;
    if (top?.path) {
      openEditorFile(top.path, undefined, { line: top.line, exact: true });
    }
  }, [session?.session_id, session?.status, session?.stack_frames?.[0]?.path, session?.stack_frames?.[0]?.line, openEditorFile]);

  const handleLaunch = async () => {
    if (!workingDirectory) return;
    const target = program.trim() || (activeEditorPath ? toWorkspaceRelativePath(activeEditorPath, workingDirectory) ?? "" : "");
    if (!target) {
      pushToast(tr("请先输入或打开需要调试的 Python 脚本路径"), "error");
      return;
    }
    setBusy(true);
    setEvalOutput("");
    try {
      const parsedArgs = argsInput.trim() ? argsInput.trim().split(/\s+/) : [];
      await launchDebugSession(workingDirectory, { program: target, args: parsedArgs, stopOnEntry });
    } catch (error) {
      pushToast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleControl = async (action: DebugControlAction) => {
    if (!workingDirectory || !session) return;
    setBusy(true);
    try {
      await sendDebugControlAction(workingDirectory, session.session_id, action);
    } catch (error) {
      pushToast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleEvaluate = async () => {
    if (!workingDirectory || !session || !evalInput.trim()) return;
    try {
      const res = await evaluateDebugExpression(
        workingDirectory,
        session.session_id,
        evalInput.trim(),
        session.stack_frames[0]?.id ?? null,
      );
      setEvalOutput(`${res.result}${res.type ? ` (${res.type})` : ""}`);
    } catch (error) {
      setEvalOutput(error instanceof Error ? error.message : String(error));
    }
  };

  const canStep = Boolean(session && session.status === "paused" && !busy);
  const canStop = Boolean(session && (session.status === "paused" || session.status === "running") && !busy);

  return (
    <div className="p-2.5 flex flex-col gap-2 text-xs h-full overflow-auto" style={{ color: "var(--text-primary)" }}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 font-medium" style={{ color: "var(--text-secondary)" }}>
          <Bug size={13} aria-hidden="true" />
          DAP
        </span>
        <input
          type="text"
          className="px-2 py-1 rounded border text-xs flex-1 min-w-[160px]"
          style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)", fontFamily: "var(--font-mono)" }}
          placeholder={tr("脚本路径（如 app.py）")}
          aria-label={tr("调试脚本路径")}
          value={program}
          onChange={(e) => setProgram(e.target.value)}
        />
        <input
          type="text"
          className="px-2 py-1 rounded border text-xs w-36"
          style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)", fontFamily: "var(--font-mono)" }}
          placeholder={tr("参数（可选）")}
          aria-label={tr("调试参数")}
          value={argsInput}
          onChange={(e) => setArgsInput(e.target.value)}
        />
        <label className="inline-flex items-center gap-1 cursor-pointer select-none" style={{ color: "var(--text-secondary)" }}>
          <input
            type="checkbox"
            checked={stopOnEntry}
            onChange={(e) => setStopOnEntry(e.target.checked)}
          />
          {tr("首行暂停")}
        </label>
        <button
          type="button"
          className="px-2 py-1 rounded border inline-flex items-center gap-1 cursor-pointer"
          style={{ borderColor: "var(--accent-primary)", background: "var(--accent-soft)", color: "var(--text-primary)" }}
          disabled={busy || !workingDirectory}
          onClick={() => { void handleLaunch(); }}
        >
          <Play size={12} aria-hidden="true" />
          {tr("启动调试")}
        </button>
        <button
          type="button"
          className="mc-icon-btn"
          title={tr("继续")}
          aria-label={tr("继续")}
          disabled={!canStep}
          onClick={() => { void handleControl("continue"); }}
        >
          <Play size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="mc-icon-btn"
          title={tr("单步跳过")}
          aria-label={tr("单步跳过")}
          disabled={!canStep}
          onClick={() => { void handleControl("next"); }}
        >
          <ArrowRight size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="mc-icon-btn"
          title={tr("步入")}
          aria-label={tr("步入")}
          disabled={!canStep}
          onClick={() => { void handleControl("stepIn"); }}
        >
          <ArrowDown size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="mc-icon-btn"
          title={tr("步出")}
          aria-label={tr("步出")}
          disabled={!canStep}
          onClick={() => { void handleControl("stepOut"); }}
        >
          <ArrowUp size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="mc-icon-btn"
          title={tr("停止调试")}
          aria-label={tr("停止调试")}
          disabled={!canStop}
          onClick={() => { void handleControl("terminate"); }}
        >
          <Square size={12} aria-hidden="true" />
        </button>
        {session && (
          <span style={{ color: session.status === "paused" ? "var(--accent-primary)" : "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
            [{session.status}{session.stop_reason ? ` · ${session.stop_reason}` : ""}]
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 min-h-[110px]">
        <div className="rounded border p-2 overflow-auto max-h-40" style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)" }}>
          <div className="flex items-center justify-between mb-1 font-medium" style={{ color: "var(--text-secondary)" }}>
            <span>{tr("断点")}</span>
            {Object.keys(breakpoints).length > 0 && workingDirectory && (
              <button
                type="button"
                className="mc-icon-btn"
                title={tr("清空断点")}
                aria-label={tr("清空断点")}
                onClick={() => {
                  const files = Object.keys(breakpoints);
                  clearWorkspaceDebugBreakpoints(workingDirectory);
                  if (session && (session.status === "paused" || session.status === "running")) {
                    for (const file of files) {
                      void syncDebugBreakpoints(workingDirectory, session.session_id, file, []).catch(() => {});
                    }
                  }
                }}
              >
                <Trash2 size={11} aria-hidden="true" />
              </button>
            )}
          </div>
          {Object.keys(breakpoints).length === 0 ? (
            <div style={{ color: "var(--text-muted)" }}>{tr("点击行号旁或按 F9 设置断点")}</div>
          ) : (
            Object.entries(breakpoints).flatMap(([file, lines]) =>
              lines.map((ln) => (
                <div key={`${file}:${ln}`} className="flex items-center justify-between gap-1 py-0.5 font-mono">
                  <button
                    type="button"
                    className="text-left truncate border-0 bg-transparent p-0 cursor-pointer"
                    style={{ color: "var(--text-primary)" }}
                    onClick={() => openEditorFile(file, undefined, { line: ln, exact: true })}
                  >
                    {file}:{ln}
                  </button>
                  <button
                    type="button"
                    className="border-0 bg-transparent p-0 cursor-pointer"
                    style={{ color: "var(--text-muted)" }}
                    aria-label={`${file}:${ln}`}
                    onClick={() => {
                      if (!workingDirectory) return;
                      const updated = toggleDebugBreakpoint(workingDirectory, file, ln);
                      if (session && (session.status === "paused" || session.status === "running")) {
                        void syncDebugBreakpoints(workingDirectory, session.session_id, file, updated).catch(() => {});
                      }
                    }}
                  >
                    ×
                  </button>
                </div>
              )),
            )
          )}
        </div>

        <div className="rounded border p-2 overflow-auto max-h-40" style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)" }}>
          <div className="mb-1 font-medium" style={{ color: "var(--text-secondary)" }}>{tr("调用栈")}</div>
          {!session || session.stack_frames.length === 0 ? (
            <div style={{ color: "var(--text-muted)" }}>{tr("未暂停在栈帧")}</div>
          ) : (
            session.stack_frames.map((frame) => (
              <button
                key={frame.id}
                type="button"
                className="w-full text-left truncate border-0 bg-transparent py-0.5 px-1 rounded cursor-pointer font-mono block"
                style={{ color: "var(--text-primary)" }}
                onClick={() => {
                  if (frame.path) openEditorFile(frame.path, undefined, { line: frame.line, exact: true });
                }}
              >
                {frame.name} ({frame.path || "?"}:{frame.line})
              </button>
            ))
          )}
        </div>

        <div className="rounded border p-2 overflow-auto max-h-40 flex flex-col gap-1" style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)" }}>
          <div className="font-medium" style={{ color: "var(--text-secondary)" }}>{tr("变量与求值")}</div>
          <div className="flex items-center gap-1">
            <input
              type="text"
              className="px-1.5 py-0.5 rounded border text-xs flex-1 min-w-0 font-mono"
              style={{ borderColor: "var(--border-subtle)", background: "var(--surface-sidebar)" }}
              placeholder={tr("表达式求值...")}
              value={evalInput}
              onChange={(e) => setEvalInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleEvaluate();
              }}
            />
            <button
              type="button"
              className="px-1.5 py-0.5 rounded border cursor-pointer"
              style={{ borderColor: "var(--border-subtle)", background: "var(--surface-raised)" }}
              disabled={!canStep || !evalInput.trim()}
              onClick={() => { void handleEvaluate(); }}
            >
              =
            </button>
          </div>
          {evalOutput && (
            <div className="font-mono text-[11px] truncate" style={{ color: "var(--accent-primary)" }} title={evalOutput}>
              {evalOutput}
            </div>
          )}
          <div className="flex-1 overflow-auto font-mono text-[11px]">
            {session?.variables.map((v) => (
              <div key={v.name} className="truncate">
                <span style={{ color: "var(--accent-primary)" }}>{v.name}</span>
                <span style={{ color: "var(--text-muted)" }}> ({v.type}) = </span>
                <span>{v.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {session?.output && (
        <pre
          className="max-h-24 overflow-auto m-0 p-1.5 rounded border text-[11px] font-mono"
          style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)", color: "var(--text-secondary)" }}
        >
          {session.output.slice(-2000)}
        </pre>
      )}

      <div className="flex flex-wrap gap-3 text-[11px] pt-1 border-t font-mono" style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}>
        <span>{tr("连接：")}{String(isConnected)}</span>
        <span>{tr("流式输出：")}{String(isStreaming)}</span>
        <span>{tr("消息：")}{messagesCount}</span>
        <span>{tr("工具调用：")}{toolCallCount}</span>
      </div>
    </div>
  );
}
