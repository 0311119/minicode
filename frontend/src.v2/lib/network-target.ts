export interface BrowserInputClassification {
  url: string;
  kind: "url" | "search";
}

/** Shared by the browser address bar and the Codex new-tab address field. */
export function classifyBrowserInput(value: string): BrowserInputClassification | null {
  const input = value.trim();
  if (!input) return null;
  if (/^(?:https?:\/\/|file:)/i.test(input)) return { url: input, kind: "url" };
  if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(input)) {
    return { url: `http://${input}`, kind: "url" };
  }
  if (/^[\w.-]+\.[a-z]{2,}(?::\d+)?(?:\/.*)?$/i.test(input)) {
    return { url: `https://${input}`, kind: "url" };
  }
  return {
    url: `https://www.google.com/search?${new URLSearchParams({ q: input }).toString()}`,
    kind: "search",
  };
}

/** Shared by the browser address bar and the Codex new-tab address field. */
export function normalizeBrowserInput(value: string): string {
  return classifyBrowserInput(value)?.url ?? "";
}

/** Parse navigation input; the desktop browser owns network approval. */
export function parseHttpUrl(value: string): URL | null {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** fDDa permits local file URLs on the browser's manual navigation path. */
export function parseLocalFileUrl(value: string): URL | null {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "file:" || parsed.hostname && parsed.hostname !== "localhost") return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}
