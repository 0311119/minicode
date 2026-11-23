export interface NativePromptLink { start: number; end: number; label: string; path: string }
// Native URL.parse returns null for invalid input. Keep that contract on the
// project's ES2022 DOM target without adding a second URL interpretation.
export function parseNativePromptUrl(value: string): URL | null {
  try { return new URL(value); } catch { return null; }
}

// EULo.ex and rS3J.ex deliberately scan authored prompt links rather than
// interpreting the prompt as rich Markdown.
export function scanAuthoredPromptLink(text: string, offset: number): NativePromptLink | null {
  let index = offset;
  scan: for (; index < text.length;) {
    const start = text.indexOf("[", index);
    if (start === -1) return null;
    let labelEnd = start + 1;
    for (; labelEnd < text.length;) {
      const character = text[labelEnd], next = text[labelEnd + 1];
      if (character === "\n" || character === "\r") { index = labelEnd + 1; continue scan; }
      if (character === "\\" && (next === "\\" || next === "]" && text[labelEnd + 2] !== "(")) { labelEnd += 2; continue; }
      if (character === "]") break;
      labelEnd += 1;
    }
    if (labelEnd >= text.length) return null;
    if (labelEnd === start + 1 || text[labelEnd + 1] !== "(") { index = labelEnd + 1; continue; }
    let pathEnd = labelEnd + 2;
    for (; pathEnd < text.length;) {
      const character = text[pathEnd], next = text[pathEnd + 1];
      if (character === "\n" || character === "\r") { index = pathEnd + 1; continue scan; }
      if (character === "\\" && (next === "\n" || next === "\r")) { index = pathEnd + 2; continue scan; }
      if (character === "\\" && next !== undefined) { pathEnd += 2; continue; }
      if (character === ")") {
        if (pathEnd === labelEnd + 2) { index = pathEnd + 1; continue scan; }
        return { start, end: pathEnd + 1, label: text.slice(start + 1, labelEnd), path: text.slice(labelEnd + 2, pathEnd) };
      }
      pathEnd += 1;
    }
    return null;
  }
  return null;
}
export const nativePromptHref = (value: string) => value.replace(/\\([!-/:-@[-`{-~])/g, "$1");
export const nativePromptLabel = (value: string) => value.replace(/\\([\\[\]()])/g, "$1");
export function normalizeNativePromptUrl(value: string): string | null {
  const href = value.trim();
  if (href.length === 0 || /\s/u.test(href)) return null;
  const url = parseNativePromptUrl(href);
  return url !== null && (url.protocol === "http:" || url.protocol === "https:") ? href : null;
}
function decodedSuffix(href: string, prefix: string): string | null {
  if (!href.startsWith(prefix)) return null;
  try { return decodeURIComponent(href.slice(prefix.length)).trim() || null; } catch { return null; }
}
export function nativePromptResource(href: string) {
  if (!href.startsWith("mcp-resource://")) return null;
  const value = href.slice(15), slash = value.indexOf("/");
  if (slash === -1) return null;
  try {
    const server = decodeURIComponent(value.slice(0, slash)), rest = value.slice(slash + 1), question = rest.indexOf("?");
    const search = new URLSearchParams(question < 0 ? "" : rest.slice(question + 1));
    const hosted = search.has("connector_id") || search.has("link_id");
    const resourceUri = decodeURIComponent(hosted ? rest.slice(0, question) : rest);
    if (server.length === 0 || resourceUri.length === 0) return null;
    if (!hosted) return { server, resourceUri };
    const connectorId = search.get("connector_id"), linkId = search.get("link_id");
    return connectorId && linkId ? { server, resourceUri, connectorId, linkId } : null;
  } catch { return null; }
}
export function nativePromptPage(href: string) {
  const match = /^(page|space):\/\/([A-Za-z0-9][A-Za-z0-9._~-]{0,199})(?:#([A-Za-z0-9][A-Za-z0-9._~-]{0,199}))?$/u.exec(href);
  if (match) return match[1] === "space" ? match[3] === undefined ? { kind: "space", id: match[2] } : null : { kind: "page", id: match[2], blockId: match[3] };
  const url = parseNativePromptUrl(href);
  if (url === null) return null;
  const prefix = url.pathname.startsWith("/codex/app/space/") ? "/codex/app/space/" : "/space/";
  const id = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : "", blockId = url.hash === "" ? undefined : url.hash.slice(1);
  const validId = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$/u;
  return url.origin === "https://chatgpt.com" && url.username === "" && url.password === "" && !url.searchParams.has("thread")
    && !url.searchParams.has("message") && validId.test(id) && (blockId === undefined || validId.test(blockId)) ? { kind: "page", id, blockId } : null;
}
function validUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) { const next = value.charCodeAt(index + 1); if (!(next >= 0xdc00 && next <= 0xdfff)) return false; index++; }
    else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}
export function nativePromptBrowserTab(href: string) {
  if (href.length > 261120) return null;
  const ids = ["browser@openai-bundled", "chrome@openai-bundled", "browser@openai-curated-remote", "chrome-dev@openai-bundled", "chrome-internal@openai-bundled"];
  const pluginId = ids.find(id => href.startsWith(`plugin://${id}?`));
  if (pluginId === undefined) return null;
  const search = new URLSearchParams(href.slice(`plugin://${pluginId}?`.length));
  const source = pluginId === ids[0] && search.get("source") !== "extension" ? "iab" : "extension";
  const keys = pluginId === ids[0] && source === "extension" ? ["mention", "source", "browserId", "tabId", "title", "url"] : ["mention", "browserId", "tabId", "title", "url"];
  const actualKeys = [...search.keys()];
  if (keys.length !== actualKeys.length || keys.some((key, index) => key !== actualKeys[index]) || search.get("mention") !== "tab-v1") return null;
  const browserId = search.get("browserId")!, tabId = search.get("tabId")!, title = search.get("title")!, url = search.get("url")!;
  if (browserId.length > 128 || browserId.trim().length === 0 || !validUnicode(browserId) || tabId.length > 1024 || tabId.trim().length === 0
    || !validUnicode(tabId) || title.length > 4096 || !validUnicode(title) || url.length > 16384 || !validUnicode(url)) return null;
  const label = title.replace(/[\r\n]+/g, " ").trim() || url.replace(/[\r\n]+/g, " ").trim();
  if (!label) return null;
  const canonical = new URLSearchParams();
  canonical.set("mention", "tab-v1"); if (pluginId === ids[0] && source === "extension") canonical.set("source", "extension");
  canonical.set("browserId", browserId); canonical.set("tabId", tabId); canonical.set("title", title); canonical.set("url", url);
  return `plugin://${pluginId}?${canonical}` === href ? { browserId, tabId, pluginId, source, title, url, label } : null;
}
function mentionedThread(href: string): string | null {
  if (href.startsWith("agent://")) return href.slice(8).trim() || null;
  if (href.startsWith("subagent://")) return href.slice(11).trim() || null;
  if (!href.startsWith("thread://")) return null;
  const match = /^([a-zA-Z0-9_-]+)(?:\?hostId=([^?#&/]+)(?:&environmentId=([^?#&/]+))?)?$/.exec(href.slice(9));
  if (match === null) return null;
  if (match[2] !== undefined) { try { if (!/^[a-zA-Z0-9._:-]+$/.test(decodeURIComponent(match[2]))) return null; } catch { return null; } }
  return match[1];
}
export function nativePromptKind(href: string, label: string): string {
  if (href.startsWith("browser-skill:")) return "browser-skill";
  if (href.startsWith("agent://") || href.startsWith("subagent://") || mentionedThread(href) !== null) return "agent";
  if (nativePromptBrowserTab(href) !== null) return "browser-tab";
  if (href.startsWith("plugin://")) return "plugin";
  if (decodedSuffix(href, "chatgpt-conversation://") !== null) return "chatgpt-conversation";
  if (nativePromptResource(href) !== null) return "mcp-resource";
  if (decodedSuffix(href, "sites-project://") !== null) return "sites-project";
  if (nativePromptPage(href) !== null) return "page-reference";
  if (href.startsWith("app://")) return "app";
  return label.trim().startsWith("$") && normalizeNativePromptUrl(href) === null ? "skill" : "text";
}
