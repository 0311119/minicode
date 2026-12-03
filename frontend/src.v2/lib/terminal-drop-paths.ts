import { normalizeWorkspacePath, workspacePathWithin } from "./workspace-path";

export function quoteShellPath(rawPath: string): string {
  const clean = rawPath.trim();
  if (!clean) return "";
  if (/^[a-zA-Z0-9_./:~=+-]+$/.test(clean)) return clean;
  return `'${clean.replace(/'/g, "'\\''")}'`;
}

function toDisplayDropPath(rawPath: string, workingDirectory?: string): string {
  const clean = rawPath.trim();
  if (!clean || !workingDirectory) return clean;
  const normFile = normalizeWorkspacePath(clean);
  const normRoot = normalizeWorkspacePath(workingDirectory).replace(/\/+$/, "");
  if (!normRoot || !workspacePathWithin(normFile, normRoot)) return clean;
  const rel = normFile.slice(normRoot.length).replace(/^\/+/, "");
  return rel || ".";
}

function decodeFileUri(uri: string): string | null {
  if (!/^file:\/\//i.test(uri)) return null;
  try {
    const parsed = new URL(uri);
    let path = decodeURIComponent(parsed.pathname);
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    return path || null;
  } catch {
    return null;
  }
}

export interface DropDataTransferLike {
  files?: ArrayLike<File | { path?: unknown }>;
  types?: ArrayLike<string>;
  getData?: (format: string) => string;
}

export function hasDroppedFilePayload(dataTransfer: DropDataTransferLike | null | undefined): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  if (dataTransfer.types) {
    for (let i = 0; i < dataTransfer.types.length; i++) {
      const kind = dataTransfer.types[i];
      if (kind === "Files" || kind === "text/uri-list") return true;
    }
  }
  return false;
}

export function extractDroppedFilePaths(
  dataTransfer: DropDataTransferLike | null | undefined,
): string[] {
  if (!dataTransfer) return [];
  const results: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (candidate: string | null | undefined) => {
    const clean = typeof candidate === "string" ? candidate.trim() : "";
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    results.push(clean);
  };

  if (dataTransfer.files) {
    for (let i = 0; i < dataTransfer.files.length; i++) {
      const file = dataTransfer.files[i] as { path?: unknown } | undefined;
      if (typeof file?.path === "string" && file.path.trim()) {
        pushUnique(file.path);
      }
    }
  }

  if (results.length === 0 && typeof dataTransfer.getData === "function") {
    const uriList = dataTransfer.getData("text/uri-list");
    if (uriList) {
      for (const line of uriList.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        pushUnique(decodeFileUri(trimmed));
      }
    }
  }

  return results;
}

export function formatDroppedPathsForShell(
  paths: readonly string[],
  workingDirectory?: string,
): string {
  return paths
    .map((path) => quoteShellPath(toDisplayDropPath(path, workingDirectory)))
    .filter(Boolean)
    .join(" ");
}
