import { readWorkspaceFile } from "../protocol/workspace";
import { cleanJsonc } from "../panels/workspaceEditorConfig";

export interface WorkspaceTaskItem {
  id: string;
  label: string;
  command: string;
  source: "npm" | "vscode" | "make";
  detail?: string;
}

export const RUN_TERMINAL_TASK_EVENT = "minicode:terminal-run-task";
let pendingTerminalTaskCommand: string | null = null;

export function requestTerminalTaskCommand(command: string): void {
  const trimmed = command.trim();
  if (!trimmed) return;
  pendingTerminalTaskCommand = trimmed;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(RUN_TERMINAL_TASK_EVENT));
  }
}

export function consumeTerminalTaskCommand(): string | null {
  const cmd = pendingTerminalTaskCommand;
  pendingTerminalTaskCommand = null;
  return cmd;
}

export function parsePackageJsonTasks(raw: string): WorkspaceTaskItem[] {
  if (!raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return [];
  const tasks: WorkspaceTaskItem[] = [];
  for (const [name, script] of Object.entries(scripts as Record<string, unknown>)) {
    if (!name.trim() || typeof script !== "string" || !script.trim()) continue;
    tasks.push({
      id: `npm:${name}`,
      label: `npm: ${name}`,
      command: `npm run ${name}`,
      source: "npm",
      detail: script.trim(),
    });
  }
  return tasks;
}

function shellQuoteIfNeeded(arg: string): string {
  if (/^[a-zA-Z0-9._/:=-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function parseVsCodeTasksJsonc(raw: string): WorkspaceTaskItem[] {
  if (!raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanJsonc(raw));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const rawTasks = (parsed as { tasks?: unknown }).tasks;
  if (!Array.isArray(rawTasks)) return [];

  const tasks: WorkspaceTaskItem[] = [];
  for (let i = 0; i < rawTasks.length; i++) {
    const entry = rawTasks[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as { label?: unknown; taskName?: unknown; command?: unknown; args?: unknown; type?: unknown; script?: unknown };
    const label = typeof rec.label === "string" && rec.label.trim()
      ? rec.label.trim()
      : typeof rec.taskName === "string" && rec.taskName.trim()
        ? rec.taskName.trim()
        : "";

    let cmd = "";
    if (typeof rec.command === "string" && rec.command.trim()) {
      const args = Array.isArray(rec.args)
        ? rec.args.filter((a): a is string => typeof a === "string" && a.length > 0).map(shellQuoteIfNeeded)
        : [];
      cmd = args.length ? `${rec.command.trim()} ${args.join(" ")}` : rec.command.trim();
    } else if (rec.type === "npm" && typeof rec.script === "string" && rec.script.trim()) {
      cmd = `npm run ${rec.script.trim()}`;
    }

    if (!cmd) continue;
    tasks.push({
      id: `vscode:${i}:${label || cmd}`,
      label: label || cmd,
      command: cmd,
      source: "vscode",
      detail: cmd,
    });
  }
  return tasks;
}

export function parseMakefileTasks(raw: string): WorkspaceTaskItem[] {
  if (!raw.trim()) return [];
  const tasks: WorkspaceTaskItem[] = [];
  const seen = new Set<string>();
  const targetRegex = /^([a-zA-Z0-9][a-zA-Z0-9_.-]*)\s*:(?!=)/;
  for (const line of raw.split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || line.startsWith("#")) continue;
    const match = targetRegex.exec(line);
    if (!match) continue;
    const target = match[1];
    if (target.startsWith(".") || seen.has(target)) continue;
    seen.add(target);
    tasks.push({
      id: `make:${target}`,
      label: `make: ${target}`,
      command: `make ${target}`,
      source: "make",
      detail: `make ${target}`,
    });
  }
  return tasks;
}

export async function discoverWorkspaceTasks(workspaceRoot: string): Promise<WorkspaceTaskItem[]> {
  if (!workspaceRoot || typeof fetch !== "function") return [];
  const readOptional = async (rel: string): Promise<string> => {
    try {
      const file = await readWorkspaceFile(rel, workspaceRoot);
      return typeof file?.content === "string" ? file.content : "";
    } catch {
      return "";
    }
  };
  const [pkgRaw, vsRaw, makeRaw] = await Promise.all([
    readOptional("package.json"),
    readOptional(".vscode/tasks.json"),
    readOptional("Makefile"),
  ]);
  return [
    ...parseVsCodeTasksJsonc(vsRaw),
    ...parsePackageJsonTasks(pkgRaw),
    ...parseMakefileTasks(makeRaw),
  ];
}
