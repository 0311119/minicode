import { useCallback, useMemo, useState } from "react";

export interface ReviewViewedFile {
  path: string;
  status?: string;
  additions?: number | null;
  deletions?: number | null;
  patch?: string;
}

const MAX_VIEWED_SCOPES = 20;

const fnv1aHash = (input: string): number => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

/**
 * Deterministic fingerprint for a diff file entry. When the file's patch,
 * status, or line delta counts change, its viewed state invalidates.
 */
export function diffFileViewedSignature(file: ReviewViewedFile): string {
  const patch = file.patch ?? "";
  const body = `${file.status ?? ""}|${file.additions ?? 0}|${file.deletions ?? 0}|${patch.length}|${patch}`;
  return `${fnv1aHash(body).toString(16)}:${patch.length}`;
}

export function pruneViewedMap(
  viewed: ReadonlyMap<string, string>,
  files: ReadonlyArray<ReviewViewedFile>,
): Map<string, string> {
  if (viewed.size === 0 || files.length === 0) return new Map();
  const currentSignatures = new Map<string, string>();
  for (const file of files) {
    currentSignatures.set(file.path, diffFileViewedSignature(file));
  }
  const next = new Map<string, string>();
  for (const [path, signature] of viewed) {
    const current = currentSignatures.get(path);
    if (current !== undefined && current === signature) {
      next.set(path, signature);
    }
  }
  return next;
}

export function countViewedFiles(
  viewed: ReadonlyMap<string, string>,
  files: ReadonlyArray<ReviewViewedFile>,
): number {
  return pruneViewedMap(viewed, files).size;
}

export function useReviewViewed(scopeKey: string, files: ReadonlyArray<ReviewViewedFile>) {
  const [scopes, setScopes] = useState<Record<string, Map<string, string>>>({});

  const signatureByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const file of files) {
      map.set(file.path, diffFileViewedSignature(file));
    }
    return map;
  }, [files]);

  const activeMap = useMemo(
    () => pruneViewedMap(scopes[scopeKey] ?? new Map(), files),
    [scopes, scopeKey, files],
  );

  const isViewed = useCallback((path: string) => activeMap.has(path), [activeMap]);

  const toggleViewed = useCallback((path: string): boolean => {
    const nextViewed = !activeMap.has(path);
    const signature = signatureByPath.get(path);
    setScopes((previous) => {
      const nextMap = pruneViewedMap(previous[scopeKey] ?? new Map(), files);
      if (nextViewed && signature !== undefined) {
        nextMap.set(path, signature);
      } else {
        nextMap.delete(path);
      }
      const nextScopes: Record<string, Map<string, string>> = { ...previous, [scopeKey]: nextMap };
      const keys = Object.keys(nextScopes);
      if (keys.length > MAX_VIEWED_SCOPES) {
        delete nextScopes[keys[0]];
      }
      return nextScopes;
    });
    return nextViewed;
  }, [activeMap, files, scopeKey, signatureByPath]);

  const clearViewed = useCallback(() => {
    setScopes((previous) => {
      if (!previous[scopeKey] || previous[scopeKey].size === 0) return previous;
      const nextScopes = { ...previous };
      delete nextScopes[scopeKey];
      return nextScopes;
    });
  }, [scopeKey]);

  return {
    isViewed,
    toggleViewed,
    clearViewed,
    viewedCount: activeMap.size,
    totalCount: files.length,
  };
}
