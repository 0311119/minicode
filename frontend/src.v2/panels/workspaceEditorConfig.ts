/**
 * Workspace .editorconfig resolution and .vscode/*.code-snippets loading.
 *
 * Uses existing workspace protocol APIs with per-workspace caching so missing
 * config files do not trigger repeated reads or interrupt editing.
 */
import type { CodeSnippet } from "../lib/workbench-preferences";
import { listWorkspaceTree, readWorkspaceFile } from "../protocol/workspace";
import { normalizeWorkspacePath, workspacePathWithin } from "../lib/workspace-path";
import { registeredSettingsEditorOwner } from "../desktop/runtime";

export interface ResolvedEditorConfig {
  indentStyle?: "space" | "tab";
  indentSize?: number;
  tabWidth?: number;
  endOfLine?: "lf" | "crlf";
  trimTrailingWhitespace?: boolean;
  insertFinalNewline?: boolean;
}

export interface EditorConfigSection {
  pattern: string;
  props: Record<string, string>;
}

export interface ParsedEditorConfig {
  root: boolean;
  sections: EditorConfigSection[];
}

const editorConfigFileCache = new Map<string, ParsedEditorConfig | null>();
const workspaceSnippetsCache = new Map<string, CodeSnippet[]>();
const workspaceSnippetsInflight = new Map<string, Promise<CodeSnippet[]>>();

function cacheKey(workspaceRoot: string): string {
  return normalizeWorkspacePath(workspaceRoot).replace(/\/+$/, "");
}

export function invalidateWorkspaceEditorConfigCache(workspaceRoot?: string): void {
  if (!workspaceRoot) {
    editorConfigFileCache.clear();
    workspaceSnippetsCache.clear();
    workspaceSnippetsInflight.clear();
    return;
  }
  const rootKey = cacheKey(workspaceRoot);
  const prefix = `${rootKey}/`;
  for (const key of [...editorConfigFileCache.keys()]) {
    if (key === rootKey || key.startsWith(prefix)) editorConfigFileCache.delete(key);
  }
  workspaceSnippetsCache.delete(rootKey);
  workspaceSnippetsInflight.delete(rootKey);
}

/** Parse INI-like .editorconfig text into root flag and ordered sections. */
export function parseEditorConfig(source: string): ParsedEditorConfig {
  let root = false;
  const sections: EditorConfigSection[] = [];
  let current: EditorConfigSection | null = null;

  for (const rawLine of source.split(/\r\n|\r|\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    if (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.length > 2) {
      current = { pattern: trimmed.slice(1, -1).trim(), props: {} };
      sections.push(current);
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const val = trimmed.slice(eq + 1).trim();
    if (!current) {
      if (key === "root" && val.toLowerCase() === "true") root = true;
    } else {
      current.props[key] = val;
    }
  }
  return { root, sections };
}

function expandBraces(pattern: string): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern);
  if (!match) return [pattern];
  const before = pattern.slice(0, match.index);
  const after = pattern.slice(match.index + match[0].length);
  const body = match[1];
  const rangeMatch = /^(-?\d+)\.\.(-?\d+)$/.exec(body);
  const alternatives = rangeMatch
    ? (() => {
        const start = Number(rangeMatch[1]);
        const end = Number(rangeMatch[2]);
        const step = start <= end ? 1 : -1;
        const out: string[] = [];
        for (let n = start; step > 0 ? n <= end : n >= end; n += step) {
          if (out.length >= 64) break;
          out.push(String(n));
        }
        return out;
      })()
    : body.split(",").map((part) => part.trim());

  const expanded: string[] = [];
  for (const alt of alternatives) {
    for (const tail of expandBraces(`${before}${alt}${after}`)) {
      expanded.push(tail);
    }
  }
  return expanded;
}

function globToRegExp(glob: string): RegExp {
  let regex = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 2;
        } else {
          regex += ".*";
          i += 1;
        }
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

/** Match an .editorconfig section pattern against a relative POSIX path. */
export function matchEditorConfigGlob(pattern: string, relativePath: string): boolean {
  const cleanRel = normalizeWorkspacePath(relativePath).replace(/^\/+/, "");
  if (!pattern || !cleanRel) return false;
  const basename = cleanRel.split("/").pop() ?? cleanRel;
  for (const variant of expandBraces(pattern)) {
    const cleanPattern = variant.replace(/^\/+/, "");
    const target = cleanPattern.includes("/") ? cleanRel : basename;
    if (globToRegExp(cleanPattern).test(target)) return true;
  }
  return false;
}

function applySectionProps(target: ResolvedEditorConfig, props: Record<string, string>): void {
  const style = props.indent_style?.toLowerCase();
  if (style === "space" || style === "tab") target.indentStyle = style;

  const rawIndentSize = props.indent_size?.toLowerCase();
  const rawTabWidth = props.tab_width?.toLowerCase();
  const parsedTabWidth = rawTabWidth ? Number.parseInt(rawTabWidth, 10) : Number.NaN;
  if (Number.isFinite(parsedTabWidth) && parsedTabWidth > 0) target.tabWidth = parsedTabWidth;

  if (rawIndentSize === "tab") {
    target.indentSize = target.tabWidth ?? target.indentSize;
  } else if (rawIndentSize) {
    const parsedSize = Number.parseInt(rawIndentSize, 10);
    if (Number.isFinite(parsedSize) && parsedSize > 0) target.indentSize = parsedSize;
  }

  const eol = props.end_of_line?.toLowerCase();
  if (eol === "lf" || eol === "crlf") target.endOfLine = eol;

  const trim = props.trim_trailing_whitespace?.toLowerCase();
  if (trim === "true" || trim === "false") target.trimTrailingWhitespace = trim === "true";

  const finalNl = props.insert_final_newline?.toLowerCase();
  if (finalNl === "true" || finalNl === "false") target.insertFinalNewline = finalNl === "true";
}

function toRelativePosix(filePath: string, workspaceRoot: string): string | null {
  if (!filePath || !workspaceRoot || registeredSettingsEditorOwner(filePath, workspaceRoot)) return null;
  const normFile = normalizeWorkspacePath(filePath);
  const normRoot = cacheKey(workspaceRoot);
  if (!normRoot) return null;
  const isAbsolute = normFile.startsWith("/") || /^[A-Za-z]:\//.test(normFile);
  if (!isAbsolute) return normFile.replace(/^\/+/, "") || null;
  if (!workspacePathWithin(normFile, normRoot)) return null;
  return normFile.slice(normRoot.length).replace(/^\/+/, "") || null;
}

async function readParsedEditorConfig(dirRel: string, workspaceRoot: string): Promise<ParsedEditorConfig | null> {
  const rootPrefix = cacheKey(workspaceRoot);
  const relFile = dirRel ? `${dirRel}/.editorconfig` : ".editorconfig";
  const key = `${rootPrefix}/${relFile}`;
  if (editorConfigFileCache.has(key)) return editorConfigFileCache.get(key) ?? null;

  try {
    const res = await readWorkspaceFile(relFile, workspaceRoot);
    const parsed = parseEditorConfig(res.content ?? "");
    editorConfigFileCache.set(key, parsed);
    return parsed;
  } catch {
    editorConfigFileCache.set(key, null);
    return null;
  }
}

/** Resolve merged .editorconfig properties for a workspace file from parent directories. */
export async function resolveEditorConfigForFile(
  workspaceRoot: string,
  filePath: string,
): Promise<ResolvedEditorConfig> {
  if (typeof fetch !== "function") return {};
  const rel = toRelativePosix(filePath, workspaceRoot);
  if (!rel) return {};

  const parts = rel.split("/");
  const dirsFromFileUp: string[] = [];
  for (let i = parts.length - 1; i >= 0; i--) {
    dirsFromFileUp.push(parts.slice(0, i).join("/"));
  }

  const chain: Array<{ dirPrefix: string; config: ParsedEditorConfig }> = [];
  for (const dirRel of dirsFromFileUp) {
    const cfg = await readParsedEditorConfig(dirRel, workspaceRoot);
    if (cfg) {
      chain.unshift({ dirPrefix: dirRel, config: cfg });
      if (cfg.root) break;
    }
  }

  const merged: ResolvedEditorConfig = {};
  for (const { dirPrefix, config } of chain) {
    const pathFromDir = dirPrefix ? rel.slice(dirPrefix.length + 1) : rel;
    for (const section of config.sections) {
      if (matchEditorConfigGlob(section.pattern, pathFromDir)) {
        applySectionProps(merged, section.props);
      }
    }
  }
  return merged;
}

/** Strip JSONC comments and trailing commas without altering string contents. */
export function cleanJsonc(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i + 1 < raw.length && raw[i + 1] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i += 1;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < raw.length && /\s/.test(raw[j])) j++;
      if (raw[j] === "}" || raw[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

/** Parse VS Code .code-snippets or JSONC snippet dictionary into CodeSnippet entries. */
export function parseVsCodeSnippetsJsonc(raw: string, fallbackLanguage = "*"): CodeSnippet[] {
  if (!raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanJsonc(raw));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];

  const snippets: CodeSnippet[] = [];
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as { prefix?: unknown; body?: unknown; description?: unknown; scope?: unknown };
    const prefixes = Array.isArray(entry.prefix)
      ? entry.prefix.filter((p): p is string => typeof p === "string" && p.length > 0)
      : typeof entry.prefix === "string" && entry.prefix.length > 0
        ? [entry.prefix]
        : [];
    const body = Array.isArray(entry.body)
      ? entry.body.filter((line): line is string => typeof line === "string").join("\n")
      : typeof entry.body === "string"
        ? entry.body
        : "";
    if (prefixes.length === 0 || !body) continue;

    const scopes = typeof entry.scope === "string" && entry.scope.trim()
      ? entry.scope.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
      : [fallbackLanguage.toLowerCase()];
    const description = typeof entry.description === "string" ? entry.description : name;

    for (const language of scopes) {
      for (const prefix of prefixes) {
        snippets.push({
          id: `ws:${name}:${language}:${prefix}`,
          language,
          prefix,
          body,
          description,
        });
      }
    }
  }
  return snippets;
}

export async function loadWorkspaceSnippets(workspaceRoot: string): Promise<CodeSnippet[]> {
  if (!workspaceRoot || typeof fetch !== "function") return [];
  const key = cacheKey(workspaceRoot);
  if (workspaceSnippetsCache.has(key)) return workspaceSnippetsCache.get(key) ?? [];
  const inflight = workspaceSnippetsInflight.get(key);
  if (inflight) return inflight;

  const task = (async () => {
    const collected: CodeSnippet[] = [];
    try {
      const tree = await listWorkspaceTree(workspaceRoot, ".vscode");
      const snippetFiles = (tree?.children ?? [])
        .filter((node) => !node.is_dir && node.name.endsWith(".code-snippets"));
      for (const file of snippetFiles) {
        try {
          const loaded = await readWorkspaceFile(`.vscode/${file.name}`, workspaceRoot);
          collected.push(...parseVsCodeSnippetsJsonc(loaded.content ?? ""));
        } catch { /* ignore unreadable snippet file */ }
      }
    } catch { /* .vscode directory is optional */ }

    try {
      const mini = await readWorkspaceFile(".minicode/snippets.json", workspaceRoot);
      collected.push(...parseVsCodeSnippetsJsonc(mini.content ?? ""));
    } catch { /* .minicode/snippets.json is optional */ }

    workspaceSnippetsCache.set(key, collected);
    return collected;
  })().finally(() => {
    workspaceSnippetsInflight.delete(key);
  });

  workspaceSnippetsInflight.set(key, task);
  return task;
}

export function getCachedWorkspaceSnippets(workspaceRoot: string): CodeSnippet[] {
  if (!workspaceRoot) return [];
  return workspaceSnippetsCache.get(cacheKey(workspaceRoot)) ?? [];
}

export function primeWorkspaceSnippets(workspaceRoot: string): void {
  if (!workspaceRoot || typeof fetch !== "function") return;
  const key = cacheKey(workspaceRoot);
  if (workspaceSnippetsCache.has(key) || workspaceSnippetsInflight.has(key)) return;
  void loadWorkspaceSnippets(workspaceRoot);
}
