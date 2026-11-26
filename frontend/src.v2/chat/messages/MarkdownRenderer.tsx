import { Children, isValidElement, memo, useState, useCallback, useEffect, useId, useMemo, useRef, createContext, useContext, useDeferredValue } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { fromMarkdown } from "mdast-util-from-markdown";
import { decodeString } from "micromark-util-decode-string";
import { marked, type Tokens } from "marked";
import { formatHex } from "culori";
import { StreamingMarkdownPartition, type MarkdownPart } from "./streamingMarkdown";
import {
  OrdinaryVisualizationElement,
  OrdinaryVisualizationScope,
  prepareOrdinaryVisualizationMarkdown,
  remarkOrdinaryVisualizations,
  type OrdinaryVisualizationRenderer,
  type PreparedVisualizationMarkdown,
} from "../visualizations/ordinary-visualization-markdown";
import { getCodeBlockStyle, useMarkdownCodeBlockWordWrap, codeBlockLanguageLabel } from "./code-block-presentation";
import { promptFileReference, type PromptPathReference } from "./prompt-file-reference";
import { CodeBlockContent } from "./CodeBlockContent";
import CodeThemeHighlighter from "./CodeThemeHighlighter";
import { useMeasuredMarkdownBlock } from "./useMeasuredMarkdownBlock";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";
import { fileIcon } from "../../lib/file-icons";
import { userAttachmentFileIcon } from "../components/user-attachment-icons";
import { createSourceIconFactory } from "../../lib/source-icon";
import { useAppStore } from "../../stores";
import { programmaticScrollBehavior } from "../../stores/shared-helpers";
import type { Citation } from "../../stores/types";
import { pushToast } from "../../overlays/ToastContainer";
import { isPreviewableHttpUrl } from "../openWebInBrowser";
import { openWebInBrowser } from "../openWebInBrowser";
import { openWebTarget } from "../openWebTarget";
import { openArtifactPreview, openLocalFilePreview, openWorkspaceFileLink, openWorkspaceFilePreview } from "../openAttachmentPreview";
import { artifactIdFromReference, artifactResourceUrl } from "../../lib/artifact-resource";
import { getWebSocket } from "../../hooks/useWebSocket";
import { removeCitationMarkers } from "./citationText";
import { WebsiteLink } from "./WebsiteLink";
import { apiBase, workspaceRawResourceUrlWithToken } from "../../protocol/api";
import { workspaceRequestOwner } from "../../protocol/workspace-owner";
import { workspaceRequestPath } from "../../protocol/workspace-request-path";
import { conversationBrowserRawUrl } from "../../protocol/conversation-browser";
import { fileWorkspaceOwner, workspaceFileAbsolutePath } from "../../protocol/file-workspace";
import type { WorkspaceFileOwner } from "../../stores/types";
import { isDesktop, openPath, revealPath } from "../../desktop/runtime";
import { useContextMenu } from "../../components/useContextMenu";
import { copyText } from "../../lib/clipboard";
import { openPreferredFile } from "../../lib/open-preferred-target";
import { useI18n } from "../../i18n";
import { copyContent } from "../../lib/clipboard";
import { readMarkdownClipboard } from "../../lib/markdown-clipboard";
import { ResourceCodeIcon, ResourceCopyIcon, ResourceCopiedIcon } from "../../lib/conversation-resource-icons";
import { DisableWordWrap } from "../../lib/file-viewer-source-icons";
import { VisualizationExpandIcon } from "../visualizations/VisualizationSourceIcons";
import { ImageViewCloseIcon } from "../../components/image-preview/image-view-dialog-icons";
import { useImageViewWindowLayout } from "../../components/image-preview/image-view-dialog-window";
import { useFocusTrap, useEscapeKey } from "../../hooks/useFocusTrap";
import { Tip } from "../../components/Tooltip";
import "../../components/image-preview/image-view-dialog.css";
import { withoutCodeCommentDirectives } from "../../lib/code-comment";
import {
  isWindowsLikeWorkspacePath,
  normalizeWorkspacePath,
  workspacePathWithin,
  workspacePathsEqual,
  workspaceFilePathComparisonKey,
} from "../../lib/workspace-path";
import {
  createMarkdownHeadingIdAssigner,
  decodeMarkdownFragment,
  markdownHeadingSlug,
} from "../../lib/markdown";

interface Props {
  content: string;
  isStreaming?: boolean;
  citations?: Citation[];
  workspaceRoot?: string;
  /** Directory of the rendered document; relative links resolve against it. */
  documentDirectory?: string;
  fileOwner?: WorkspaceFileOwner;
  conversationId?: string;
  turnId?: string;
  sourceThreadId?: string;
  /** A renderer is supplied only after its real service capability is available. */
  renderInlineVisualizations?: OrdinaryVisualizationRenderer;
  allowVisualizationInteractions?: boolean;
  knownFilePaths?: string[];
  openFileLinksInSidePanel?: boolean;
  allowWideBlocks?: boolean;
}

type MarkdownNode = {
  type?: string;
  value?: string;
  checked?: boolean | null;
  depth?: number;
  url?: string;
  identifier?: string;
  label?: string | null;
  referenceType?: string;
  children?: MarkdownNode[];
  data?: { hProperties?: Record<string, unknown> };
  position?: { start: { offset?: number; line?: number; column?: number }; end: { offset?: number; line?: number; column?: number } };
};

type MarkdownHtmlNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: MarkdownHtmlNode[];
  position?: MarkdownNode["position"];
  data?: { markdownTableSource?: string };
};

type ResolvedTheme = "light" | "dark";
type MarkdownComponents = NonNullable<React.ComponentProps<typeof ReactMarkdown>["components"]>;
type MarkdownRemarkPlugins = NonNullable<React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"]>;
type MarkdownRehypePlugins = NonNullable<React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"]>;
type MarkdownNodePosition = { position?: { start: { line: number }; end: { line: number } } };
type MarkdownCodeProps = React.HTMLAttributes<HTMLElement> & {
  node?: MarkdownNodePosition;
};
type MarkdownElementProps<T> = T & { node?: unknown };
type MarkdownPositionedProps<T> = T & { node?: MarkdownNodePosition };
type EditorTarget = PromptPathReference;
type FileTarget = PromptPathReference;
type FolderTarget = { path: string };

const fallbackStrongPattern = /\*\*([^*\r\n]+?)\*\*/g;

const splitFallbackStrongText = (value: string, source: string): MarkdownNode[] | null => {
  fallbackStrongPattern.lastIndex = 0;
  const parts: MarkdownNode[] = [];
  let lastIndex = 0;
  let sourceIndex = 0;
  let match: RegExpExecArray | null;

  const isEscaped = (offset: number): boolean => {
    let backslashes = 0;
    while (offset > 0 && source[--offset] === "\\") backslashes += 1;
    return backslashes % 2 === 1;
  };
  const decodedLength = (text: string): number => decodeString(text).length;

  // Match literal delimiters in the source, then map only their ranges through
  // the Markdown parser's escape/entity decoder into the accepted text node.
  while ((match = fallbackStrongPattern.exec(source)) !== null) {
    const sourceEnd = match.index + match[0].length;
    if (isEscaped(match.index) || isEscaped(sourceEnd - 2)) continue;
    const start = lastIndex + decodedLength(source.slice(sourceIndex, match.index));
    const end = start + decodedLength(match[0]);
    if (start > lastIndex) {
      parts.push({ type: "text", value: value.slice(lastIndex, start) });
    }
    parts.push({
      type: "strong",
      children: [{ type: "text", value: value.slice(start + 2, end - 2) }],
    });
    lastIndex = end;
    sourceIndex = sourceEnd;
  }

  if (parts.length === 0) return null;
  if (lastIndex < value.length) {
    parts.push({ type: "text", value: value.slice(lastIndex) });
  }
  return parts;
};

const normalizeFallbackStrongMarkers = () => (tree: MarkdownNode, file: { toString(): string }) => {
  const source = file.toString();
  const visit = (node: MarkdownNode): void => {
    const children = node.children;
    if (!children) return;

    const nextChildren: MarkdownNode[] = [];
    for (const child of children) {
      if (child.type === "text" && child.value?.includes("**")) {
        const split = splitFallbackStrongText(child.value,
          source.slice(child.position!.start.offset!, child.position!.end.offset!));
        if (split) {
          nextChildren.push(...split);
          continue;
        }
      }
      visit(child);
      nextChildren.push(child);
    }
    node.children = nextChildren;
  };

  visit(tree);
};

function preserveTaskListLabels(this: { parse(source: string): MarkdownNode }) {
  const parse = this.parse.bind(this);
  return (tree: MarkdownNode, file: { toString(): string }) => {
    const source = file.toString();
    const definitions: string[] = [];
    const collectDefinitions = (node: MarkdownNode): void => {
      if ((node.type === "definition" || node.type === "footnoteDefinition") && node.identifier) {
        const label = node.identifier.replace(/[\r\n]/g, " ");
        definitions.push(node.type === "definition" ? `[${label}]: /` : `[^${label}]: reference`);
      }
      node.children?.forEach(collectDefinitions);
    };
    collectDefinitions(tree);
    const visit = (node: MarkdownNode): void => {
      if (node.type === "listItem" && typeof node.checked === "boolean") {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start !== undefined && end !== undefined) {
          const prefix = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
          const quoteCount = (prefix.match(/>/g) ?? []).length;
          const indentation = quoteCount ? prefix.slice(prefix.lastIndexOf(">") + 1).replace(/^[\t ]/, "").length : prefix.length;
          const stripPrefix = (raw: string): string => {
            let line = raw;
            for (let quote = 0; quote < quoteCount; quote++) line = line.replace(/^[\t ]*>[\t ]?/, "");
            return line.replace(new RegExp(`^[\\t ]{0,${indentation}}`), "");
          };
          const itemSource = source.slice(start, end).split("\n").map((line, index) => {
            return index === 0 ? line : stripPrefix(line);
          }).join("\n");
          // The native JcEh caller labels each checkbox with marked's own item
          // text, retaining that item's Markdown and excluding its siblings.
          const list = marked.lexer(itemSource).find((token): token is Tokens.List => token.type === "list");
          if (list?.type === "list" && list.items[0]?.task) {
            const item = list.items[0];
            node.data = { ...node.data, hProperties: { ...node.data?.hProperties, "data-markdown-task-label": item.text } };
            const firstToken = item.tokens.find((token) => token.type !== "space");
            const paragraph = node.children?.[0];
            const paragraphStart = paragraph?.position?.start.offset;
            const paragraphEnd = paragraph?.position?.end.offset;
            if (firstToken?.type === "heading" && paragraph?.type === "paragraph" && paragraphStart !== undefined && paragraphEnd !== undefined) {
              const listIndent = /^(?:[-+*]|\d+[.)])[\t ]+/.exec(itemSource)?.[0].length ?? 0;
              const offsets: { start: number; removed: number }[] = [];
              let offset = paragraphStart;
              const fragment = source.slice(paragraphStart, paragraphEnd).split("\n").map((raw, index) => {
                const line = index === 0 ? raw : stripPrefix(raw).replace(new RegExp(`^[\\t ]{0,${listIndent}}`), "");
                offsets.push({ start: offset, removed: raw.length - line.length });
                offset += raw.length + 1;
                return line;
              }).join("\n");
              if (/^ {0,3}#{1,6}(?:[\t ]|$)/.test(fragment)) {
                // Reuse this caller's configured GFM/math parser for the first
                // task paragraph. Context definitions only preserve reference
                // recognition; the real document definitions remain untouched.
                const parsed = parse(`${fragment}\n\n${definitions.join("\n")}`);
                const replacements = parsed.children?.filter((child) => (child.position?.start.offset ?? Infinity) < fragment.length) ?? [];
                if (replacements[0]?.type === "heading" && replacements[0].depth === firstToken.depth) {
                  const original = new Map<string, MarkdownNode>();
                  const key = (node: MarkdownNode) => `${node.type}:${node.position?.start.offset}:${node.position?.end.offset}`;
                  const remember = (node: MarkdownNode): void => { original.set(key(node), node); node.children?.forEach(remember); };
                  paragraph.children?.forEach(remember);
                  const sameInline = (left: MarkdownNode, right: MarkdownNode): boolean => left.type === right.type
                    && left.value === right.value && left.url === right.url && left.identifier === right.identifier
                    && left.label === right.label && left.referenceType === right.referenceType
                    && (left.children?.length ?? 0) === (right.children?.length ?? 0)
                    && (left.children?.every((child, index) => sameInline(child, right.children![index])) ?? true);
                  const relocate = (current: MarkdownNode): MarkdownNode => {
                    if (current.position) {
                      for (const point of [current.position.start, current.position.end]) {
                        const line = (point.line ?? 1) - 1;
                        const mapping = offsets[line];
                        if (!mapping) continue;
                        const column = (point.column ?? 1) - 1;
                        point.offset = mapping.start + mapping.removed + column;
                        point.column = (line === 0 ? paragraph.position?.start.column ?? 1 : 1) + mapping.removed + column;
                        point.line = (paragraph.position?.start.line ?? 1) + line;
                      }
                    }
                    current.children = current.children?.map(relocate);
                    const previous = original.get(key(current));
                    return previous && sameInline(previous, current) ? previous : current;
                  };
                  node.children!.splice(0, 1, ...replacements.map(relocate));
                }
              }
            }
          }
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

const normalizeTaskListStructure = () => (tree: MarkdownHtmlNode) => {
  const isHeading = (node: MarkdownHtmlNode | undefined) => node?.type === "element" && /^(?:h1|h2|h3)$/.test(node.tagName ?? "");
  const meaningful = (node: MarkdownHtmlNode) => node.type !== "text" || Boolean(node.value?.trim());
  const visit = (node: MarkdownHtmlNode): void => {
    if (node.type === "element" && node.tagName === "li" && node.children) {
      const properties = node.properties ??= {};
      const classes = Array.isArray(properties.className) ? properties.className : [];
      const task = classes.includes("task-list-item");
      let checkbox: MarkdownHtmlNode | undefined;
      if (task) {
        const paragraph = node.children.find((child) => child.type === "element" && child.tagName === "p");
        const parent = paragraph?.children?.some((child) => child.tagName === "input" && child.properties?.type === "checkbox") ? paragraph : node;
        const index = parent.children?.findIndex((child) => child.tagName === "input" && child.properties?.type === "checkbox") ?? -1;
        if (index >= 0) {
          checkbox = parent.children!.splice(index, 1)[0];
          const following = parent.children![index];
          if (following?.type === "text" && following.value?.startsWith(" ")) following.value = following.value.slice(1);
          if (parent === paragraph && !parent.children!.some(meaningful)) node.children.splice(node.children.indexOf(parent), 1);
          checkbox.properties = { ...checkbox.properties, ariaLabel: properties["data-markdown-task-label"] };
        }
        delete properties["data-markdown-task-label"];
      }
      const content = node.children.filter(meaningful);
      const headingEdges = {
        ...(isHeading(content[0]) ? { "data-starts-with-heading": true } : {}),
        ...(isHeading(content.at(-1)) ? { "data-ends-with-heading": true } : {}),
      };
      if (checkbox) {
        node.children = content.some(isHeading)
          ? [checkbox, { type: "element", tagName: "div", properties: { "data-markdown-copy": "contents", "data-markdown-list-item-content": "", ...headingEdges }, children: node.children }]
          : [checkbox, ...node.children];
      } else {
        Object.assign(properties, headingEdges);
      }
    }
    node.children?.forEach(visit);
  };
  visit(tree);
};

const MarkdownTaskCheckmark = createSourceIconFactory({
  "checkmark-lg-bold-12": {
    viewBox: "0 0 12 12",
    body: '<path d="M9.24743 2.02422C9.48262 1.68338 9.9495 1.5978 10.2904 1.83281C10.6312 2.0681 10.717 2.53491 10.4818 2.87578L5.69275 9.81719L5.69177 9.81621C5.40014 10.2394 4.79685 10.2966 4.432 9.93438L1.59411 7.11797C1.30019 6.82623 1.29854 6.35143 1.59021 6.05742C1.88196 5.76349 2.35675 5.7618 2.65075 6.05352L4.9154 8.30059L9.24743 2.02422Z" fill="currentColor"/>',
  },
})(["checkmark-lg-bold-12"]);

const CODE_FILE_EXTENSIONS = [
  "astro",
  "bash",
  "c",
  "cc",
  "cjs",
  "cpp",
  "cs",
  "css",
  "go",
  "h",
  "hpp",
  "htm",
  "html",
  "java",
  "js",
  "jsx",
  "json",
  "kt",
  "md",
  "mdx",
  "mjs",
  "php",
  "ps1",
  "py",
  "rb",
  "rs",
  "scss",
  "sh",
  "sql",
  "svelte",
  "toml",
  "ts",
  "tsx",
  "vue",
  "xml",
  "yaml",
  "yml",
].join("|");

const GENERIC_FILE_EXTENSIONS = [
  "7z", "avif", "bmp", "csv", "doc", "docx", "gif", "gz", "ico", "jpeg", "jpg",
  "mov", "mp3", "mp4", "odt", "pdf", "png", "ppt", "pptx", "svg", "tar", "tif", "tiff",
  "conf", "ini", "jsonl", "log", "ndjson", "rst", "txt", "tsv", "wav", "webm", "webp",
  "xls", "xlsx", "zip",
].join("|");
const externalDeliverablePathPattern = /\.(?:7z|aac|avif|bmp|csv|doc|docx|epub|flac|gif|ico|jpe?g|json|m4a|md|mov|mp3|mp4|odp|ods|odt|ogg|pdf|png|ppt|pptx|rtf|tar|tiff?|tsv|txt|wav|webm|webp|xls|xlsx|xml|ya?ml|zip)$/i;
const fileLocationSuffix = String.raw`(?::\d+(?::\d+|[-–—]\d+)?|#L\d+(?:[-–—]L?\d+)?)`;
const fileLineFragmentPattern = /^#L\d+(?:[-–—]L?\d+)?$/i;
const fileLocationLabelPattern = new RegExp(String.raw`^(.+\.[^:\s#]+)(${fileLocationSuffix})$`, "i");

const bareFileRefPattern = new RegExp(
  String.raw`(^|[\s([{'",;!?，。；：、！？“”‘’（])((?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|[/\\])?(?:[^\s` + "`" + String.raw`"'<>()[\]{}|:,;!?，。；：、！？“”‘’（）]+[\\/])*[^\s` + "`" + String.raw`"'<>()[\]{}|:,;!?，。；：、！？“”‘’（）]+\.(?:${CODE_FILE_EXTENSIONS}|${GENERIC_FILE_EXTENSIONS}))(${fileLocationSuffix})?(?=$|[\s.,，。;；:：、)）\]}!?！？“”‘’])`,
  "gi",
);

const editorLinkUrl = (path: string, line: string, column?: string): string => {
  const params = new URLSearchParams({ path, line });
  if (column) params.set("column", column);
  return `minicode-file-ref:${params.toString()}`;
};

const editorTargetPattern = new RegExp(String.raw`^(.+\.(?:${CODE_FILE_EXTENSIONS}))(?::(\d+)(?::(\d+)|[-–—]\d+)?|#L(\d+)(?:[-–—]L?\d+)?)?$`, "i");

const normalizeSlashes = (value: string): string => value.replace(/\\/g, "/").replace(/\/+/g, "/");

const isWorkspaceRelativeEditorPath = (path: string): boolean => {
  const trimmed = path.trim();
  if (!trimmed || trimmed.includes("\0")) return false;
  if (trimmed.includes("://") || trimmed.includes(":")) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || trimmed.startsWith("~")) return false;
  if (/^[A-Za-z]:[/\\]/.test(trimmed) || /^file:/i.test(trimmed)) return false;
  return !trimmed.split(/[\\/]+/).some((part) => part === "..");
};

// Inside a rendered document, parent segments are legal; the workspace root
// still bounds the resolved path.
const isDocumentRelativePath = (path: string): boolean => isWorkspaceRelativeEditorPath(path.split("..").join("parent"));

const stripFileRefDecorations = (value: string, preserveLineTarget = false): string => {
  const clean = value.trim().replace(/[.,，。;；)）\]}]+$/, "");
  const path = clean.split(/[?#]/, 1)[0];
  const fragment = clean.match(/#.*$/)?.[0] ?? "";
  return preserveLineTarget && fileLineFragmentPattern.test(fragment) ? `${path}${fragment}` : path;
};

const parseEditorPathTarget = (value: string): { path: string; line?: number; column?: number } | null => {
  const match = editorTargetPattern.exec(value.trim());
  if (!match) return null;
  return {
    path: match[1],
    line: parsePositiveInt(match[2] ?? match[4]),
    column: parsePositiveInt(match[3]),
  };
};

const isCodeFilePath = (path: string): boolean => parseEditorPathTarget(path) !== null;

const splitBareFileRefs = (value: string, scope: MessageResourceScope): MarkdownNode[] | null => {
  bareFileRefPattern.lastIndex = 0;
  const parts: MarkdownNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = bareFileRefPattern.exec(value)) !== null) {
    const prefix = match[1] ?? "";
    const path = match[2] ?? "";
    const fullRef = `${path}${match[3] ?? ""}`;
    const refStart = match.index + prefix.length;
    if (!isWorkspaceRelativeEditorPath(path) && !/^[A-Za-z]:[/\\]/.test(path)) continue;
    const parsedTarget: EditorTarget = parseEditorPathTarget(fullRef) ?? { path };
    const knownTarget = knownFileTarget(parsedTarget, scope, true);
    if (!knownTarget) continue;
    if (refStart > lastIndex) {
      parts.push({ type: "text", value: value.slice(lastIndex, refStart) });
    }
    parts.push({
      type: "link",
      url: knownTarget.line ? editorLinkUrl(knownTarget.path, String(knownTarget.line), knownTarget.column?.toString())
        : `minicode-local-file:${encodeURIComponent(knownTarget.path)}`,
      children: [{ type: "text", value: fullRef }],
    });
    lastIndex = refStart + fullRef.length;
  }

  if (parts.length === 0) return null;
  if (lastIndex < value.length) parts.push({ type: "text", value: value.slice(lastIndex) });
  return parts;
};

const linkifyBareFileReferences = (scope: MessageResourceScope) => (tree: MarkdownNode) => {
  const visit = (node: MarkdownNode): void => {
    const children = node.children;
    if (!children || node.type === "link" || node.type === "code" || node.type === "inlineCode") return;

    const nextChildren: MarkdownNode[] = [];
    for (const child of children) {
      if (child.type === "text" && child.value) {
        const split = splitBareFileRefs(child.value, scope);
        if (split) {
          nextChildren.push(...split);
          continue;
        }
      }
      visit(child);
      nextChildren.push(child);
    }
    node.children = nextChildren;
  };

  visit(tree);
};

const windowsAbsolutePathPattern = /^[A-Za-z]:(?:[\\/]|%5[cC])/;

const isExplicitLocalImageUrl = (url: string): boolean => (
  url.startsWith("file://")
  || windowsAbsolutePathPattern.test(url)
  || url.startsWith("/")
);

const isLocalImageUrl = (url: string): boolean => (
  isExplicitLocalImageUrl(url)
  || isWorkspaceRelativeEditorPath(url)
);

const isInlineImageDataUrl = (url: string): boolean =>
  /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(url.trim());

const isSafeSvgReference = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("#")) return true;
  try {
    const parsed = new URL(trimmed, window.location.href);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

const isSafeMermaidCss = (css: string): boolean => {
  if (!css.trim()) return false;
  if (/@import|@font-face|expression\s*\(|javascript:|behavior\s*:|-moz-binding/i.test(css)) {
    return false;
  }
  const withoutFragmentUrls = css.replace(/url\(\s*(['"]?)#[^)]+\1\s*\)/gi, "");
  return !/url\s*\(/i.test(withoutFragmentUrls);
};

const sanitizeMermaidSvg = (rawSvg: string): string => {
  if (!rawSvg.trim().startsWith("<svg")) return "";
  try {
    const doc = new DOMParser().parseFromString(rawSvg, "image/svg+xml");
    if (doc.querySelector("parsererror")) return "";
    doc.querySelectorAll("script, foreignObject, iframe, object, embed, link, meta").forEach((node) => {
      node.remove();
    });
    doc.querySelectorAll("style").forEach((node) => {
      if (!isSafeMermaidCss(node.textContent || "")) node.remove();
    });
    doc.querySelectorAll("*").forEach((node) => {
      for (const attr of Array.from(node.attributes)) {
        const name = attr.name.toLowerCase();
        const value = attr.value || "";
        if (name.startsWith("on") || name === "style") {
          node.removeAttribute(attr.name);
          continue;
        }
        if ((name === "href" || name === "xlink:href") && !isSafeSvgReference(value)) {
          node.removeAttribute(attr.name);
        }
      }
    });
    const viewBox = doc.documentElement.getAttribute("viewBox");
    if (viewBox) {
      const [, , width, height] = viewBox.trim().split(/[\s,]+/);
      doc.documentElement.setAttribute("width", width);
      doc.documentElement.setAttribute("height", height);
    }
    return new XMLSerializer().serializeToString(doc.documentElement);
  } catch {
    return "";
  }
};

/**
 * Normalize model-authored math before remark-math sees it.
 *
 * Models commonly emit display math as `$$formula$$` on one line, or split a
 * formula over lines with the closing `$$` after prose. That is valid intent
 * but not valid micromark block-math syntax: remark-math then treats the first
 * delimiter as an opener and consumes the rest of the answer as one broken
 * formula. Pair the delimiters here and put them on their own lines. Unpaired
 * delimiters are escaped while a stream is incomplete, so the visible answer
 * remains text until the pair arrives.
 */
const normalizeDollarMathSegment = (segment: string): string => {
  let output = "";
  let cursor = 0;

  while (cursor < segment.length) {
    const open = segment.indexOf("$$", cursor);
    if (open < 0) {
      output += segment.slice(cursor);
      break;
    }

    output += segment.slice(cursor, open);
    const close = segment.indexOf("$$", open + 2);
    if (close < 0) {
      // Keep an incomplete stream parseable. The next delta will replace this
      // escaped marker with a real paired block once its closing delimiter is
      // present.
      output += "\\$\\$";
      output += segment.slice(open + 2);
      break;
    }

    const body = segment.slice(open + 2, close).trim();
    if (!body) {
      output += "$$$$";
    } else {
      output += `\n\n$$\n${body}\n$$\n\n`;
    }
    cursor = close + 2;
  }

  return output;
};

const normalizeLatexDelimiters = (value: string): string => {
  return normalizeDollarMathSegment(value)
    .replace(/\\\[([\s\S]*?)\\\]/g, (_match, body: string) => {
      const trimmed = body.trim();
      return trimmed ? `\n\n$$\n${trimmed}\n$$\n\n` : "";
    })
    .replace(/\\\(([\s\S]*?)\\\)/g, (_match, body: string) => {
      const trimmed = body.trim();
      return trimmed ? `$${trimmed}$` : "";
    });
};

const EnableMarkdownWordWrapIcon = createSourceIconFactory({
  "text-overflow-light-16": {
    viewBox: "0 0 16 16",
    body: '<path d="M7.99976 10.1411C8.28971 10.1411 8.52515 10.3766 8.52515 10.6665V13.3335C8.52497 13.6233 8.2896 13.8579 7.99976 13.8579C7.71003 13.8578 7.47454 13.6232 7.47437 13.3335V10.6665C7.47437 10.3766 7.70992 10.1412 7.99976 10.1411Z" fill="currentColor"/><path d="M10.9626 5.62939C11.1677 5.42437 11.4998 5.42437 11.7048 5.62939L13.5281 7.45264C13.8303 7.75532 13.8306 8.24583 13.5281 8.54834L11.7048 10.3716C11.4999 10.5764 11.1677 10.5762 10.9626 10.3716C10.7576 10.1666 10.7576 9.83442 10.9626 9.62939L12.0662 8.52588H2.66675C2.37696 8.52588 2.14162 8.29021 2.14136 8.00049C2.14136 7.71054 2.3768 7.4751 2.66675 7.4751H12.0662L10.9626 6.37158C10.7576 6.16656 10.7576 5.83442 10.9626 5.62939Z" fill="currentColor"/><path d="M7.99976 2.14111C8.28971 2.14111 8.52515 2.37655 8.52515 2.6665V5.3335C8.52497 5.6233 8.2896 5.85791 7.99976 5.85791C7.71003 5.85778 7.47454 5.62321 7.47437 5.3335V2.6665C7.47437 2.37664 7.70992 2.14125 7.99976 2.14111Z" fill="currentColor"/>',
  },
})(["text-overflow-light-16"]);

const CopyButton = ({ text, label, className = "code-action-btn", onCopy, onKeyDown }: {
  text: string; label?: string; className?: string; onCopy?: () => Promise<boolean>;
  onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>;
}) => {
  const { t } = useI18n();
  const [copiedSource, setCopiedSource] = useState<{ text: string } | null>(null);
  const copied = copiedSource?.text === text;
  useEffect(() => {
    if (!copiedSource) return;
    const timer = window.setTimeout(() => setCopiedSource(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedSource]);
  const handleCopy = useCallback(async () => {
    if (await (onCopy ? onCopy() : copyText(text, t("代码")))) setCopiedSource({ text });
  }, [text, t, onCopy]);
  const title = copied ? t("已复制") : label ?? t("复制代码");

  return (
    <Tip content={title} delayDuration={250}><button
      type="button"
      onClick={handleCopy}
      onKeyDown={onKeyDown}
      aria-label={title}
      className={className}
      data-markdown-copy="exclude"
    >
      {copied ? <ResourceCopiedIcon size={16} aria-hidden="true" /> : <ResourceCopyIcon size={16} aria-hidden="true" />}
    </button></Tip>
  );
};

const PlainCodeBlock = ({ text }: { text: string }) => {
  const [wordWrap] = useMarkdownCodeBlockWordWrap();
  return (
    <pre
      style={getCodeBlockStyle(wordWrap)}
      className="code-block-source overflow-x-auto"
      dir="ltr"
      data-markdown-copy="code-block"
      data-markdown-copy-text={text}
    >
      <code data-markdown-copy-content><CodeBlockContent text={text} /></code>
    </pre>
  );
};

const MeasuredMarkdownBlock = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => {
  const ref = useMeasuredMarkdownBlock<HTMLDivElement>();
  return <div {...props} ref={ref} className={`md-measured-block ${className}`} />;
};

const CodeBlockFrame = ({ text, language, children }: { text: string; language?: string; children: React.ReactNode }) => {
  const { t } = useI18n();
  const [wordWrap, setWordWrap] = useMarkdownCodeBlockWordWrap();
  const title = wordWrap ? t("禁用自动换行") : t("启用自动换行");
  const label = codeBlockLanguageLabel(language);
  const languageLabel = label === "Plain text" ? t("纯文本") : label;
  return <MeasuredMarkdownBlock className="code-block-wrapper relative" data-markdown-copy="code-block" data-markdown-copy-text={text}>
    <div className="code-block-header" data-markdown-copy="exclude" contentEditable={false}>
      {languageLabel && <ResourceCodeIcon size={20} aria-hidden="true" />}
      <span className="code-block-title">{languageLabel}</span>
      <div className="code-block-controls" data-code-block-controls role="presentation">
        <Tip content={title} delayDuration={250}><button type="button" className="code-action-btn"
          aria-label={title} aria-pressed={wordWrap} onClick={() => setWordWrap(previous => !previous)}>
          {wordWrap ? <DisableWordWrap size={16} aria-hidden="true" /> : <EnableMarkdownWordWrapIcon size={16} aria-hidden="true" />}
        </button></Tip>
        <CopyButton text={text} />
      </div>
    </div>
    {children}
  </MeasuredMarkdownBlock>;
};

const MermaidBlock = ({ chart, resolvedTheme }: { chart: string; resolvedTheme: ResolvedTheme }) => {
  const { t } = useI18n();
  const reactId = useId();
  const renderId = useMemo(
    () => `md-mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    [reactId],
  );
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    setSvg("");
    setError("");

    import("mermaid")
      .then(async (module) => {
        const mermaid = module.default;
      const rootStyle = getComputedStyle(document.documentElement);
      // Mermaid's color parser does not accept the OKLCH tokens used by the UI.
      const tokenColor = (name: string, fallbackLight: string, fallbackDark: string) =>
        formatHex(rootStyle.getPropertyValue(name).trim()
          || (resolvedTheme === "light" ? fallbackLight : fallbackDark));
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        htmlLabels: false,
        fontFamily: getComputedStyle(document.body).fontFamily,
        theme: resolvedTheme === "light" ? "default" : "dark",
        flowchart: { htmlLabels: false },
        themeVariables: {
          fontFamily: getComputedStyle(document.body).fontFamily,
          textColor: tokenColor("--text-primary", "#111827", "#f3f4f6"),
          primaryTextColor: tokenColor("--text-primary", "#111827", "#f3f4f6"),
          lineColor: tokenColor("--text-secondary", "#4b5563", "#d1d5db"),
        },
      });
        const rendered = await mermaid.render(renderId, chart);
        const safeSvg = sanitizeMermaidSvg(rendered.svg);
        if (!cancelled) {
          if (safeSvg) setSvg(safeSvg);
          else setError(t("无法安全呈现 Mermaid 图表。"));
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : t("无法呈现 Mermaid 图表。"));
      });

    return () => {
      cancelled = true;
    };
  }, [chart, renderId, resolvedTheme, t]);

  if (error) {
    return (
      <div className="space-y-2">
        <div className="text-[var(--text-xs)] text-[var(--state-warning)] px-3 py-2 bg-[var(--surface-soft)] border border-[var(--border-subtle)] rounded-[var(--radius-sm,6px)]">
          {t("Mermaid 呈现失败，已显示源代码。")}
        </div>
        <PlainCodeBlock text={chart} />
      </div>
    );
  }

  if (!svg) {
    return <PlainCodeBlock text={chart} />;
  }

  return (
    <div
      className="md-mermaid"
      data-testid="md-mermaid"
      role="region"
      aria-label={t("Mermaid 图表，可上下和左右滚动")}
      tabIndex={0}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

// Hoisted component overrides: stable reference, no re-creation per render.
const useResolvedTheme = () => {
  return useAppStore((s) => s.resolvedTheme);
};

const parsePositiveInt = (value: string | null | undefined): number | undefined => {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const isLoopbackHttpUrl = (url: URL): boolean =>
  url.protocol === "http:" || url.protocol === "https:"
    ? /^(?:127\.0\.0\.1|localhost|\[::1\])$/i.test(url.hostname)
    : false;

const isLocalFrontendUrl = (url: URL): boolean =>
  isLoopbackHttpUrl(url)
  && /^(?:127\.0\.0\.1|localhost|\[::1\])$/i.test(window.location.hostname)
  && url.protocol === window.location.protocol
  && url.port === window.location.port;

const textFromReactNode = (children: React.ReactNode): string => {
  const pieces: string[] = [];
  const visit = (node: React.ReactNode): void => {
    Children.forEach(node, (child) => {
      if (typeof child === "string" || typeof child === "number") {
        pieces.push(String(child));
        return;
      }
      if (isValidElement<{ children?: React.ReactNode }>(child)) {
        visit(child.props.children);
      }
    });
  };
  visit(children);
  return pieces.join("").trim();
};

const normalizePathLexically = (value: string): string => {
  const normalized = normalizeWorkspacePath(value);
  const driveMatch = /^([A-Za-z]:)(?:\/(.*))?$/.exec(normalized);
  const prefix = driveMatch
    ? `${driveMatch[1]}/`
    : normalized.startsWith("//")
      ? "//"
      : normalized.startsWith("/")
        ? "/"
        : "";
  const body = driveMatch
    ? driveMatch[2] ?? ""
    : normalized.slice(prefix.length);
  const segments: string[] = [];
  for (const segment of body.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else if (!prefix) {
        segments.push(segment);
      }
      continue;
    }
    segments.push(segment);
  }
  return `${prefix}${segments.join("/")}`.replace(/\/+$/, "") || prefix;
};

const pathWithinWorkspace = (path: string, workspaceRoot: string): boolean => {
  const root = normalizePathLexically(workspaceRoot);
  const target = normalizePathLexically(path);
  return workspacePathWithin(target, root);
};

const absoluteWorkspacePath = (path: string, workspaceRoot: string): string | null => {
  const normalized = normalizeSlashes(path).replace(/^\.\/+/, "");
  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/")) {
    const absolute = normalizePathLexically(normalized);
    return pathWithinWorkspace(absolute, workspaceRoot) ? absolute : null;
  }
  if (!isWorkspaceRelativeEditorPath(normalized)) return null;
  const root = normalizePathLexically(workspaceRoot);
  return root ? `${root}/${normalized}` : null;
};

const workspaceRelativePath = (path: string, workspaceRoot: string): string | null => {
  const root = normalizePathLexically(workspaceRoot);
  const target = normalizePathLexically(path);
  if (!root || !pathWithinWorkspace(target, root)) return null;
  if (workspacePathsEqual(target, root)) return ".";
  return target.slice(root.length).replace(/^\/+/, "");
};

const isWorkspaceRawResourceUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url, window.location.href);
    return parsed.origin === new URL(apiBase()).origin
      && parsed.pathname === "/api/workspace/raw"
      && parsed.searchParams.has("path");
  } catch {
    return false;
  }
};

// Klk8.zj decodes the URI path after removing link decorations. A literal
// percent in an otherwise valid filename retains the original path.
const decodeMarkdownFilePath = (value: string): string => {
  try { return decodeURIComponent(value); } catch { return value; }
};

const workspacePathFromHref = (
  href: string,
  options: { allowLineTarget?: boolean; allowExternalDeliverable?: boolean; workspaceRoot?: string; documentDirectory?: string; decodedPath?: boolean } = {},
): string | null => {
  const trimmed = href.trim();
  if (!trimmed) return null;
  const workingDirectory = options.workspaceRoot ?? String(useAppStore.getState().workingDirectory || "");
  let candidate = "";
  let fromLocalFrontend = false;
  if (options.decodedPath) {
    candidate = trimmed;
  } else if (isWorkspaceRawResourceUrl(trimmed)) {
    candidate = new URL(trimmed, window.location.href).searchParams.get("path") || "";
  } else if (trimmed.startsWith("minicode-local-file:")) {
    try {
      candidate = decodeURIComponent(trimmed.slice("minicode-local-file:".length));
    } catch {
      return null;
    }
  } else if (trimmed.startsWith("file://")) {
    try {
      const parsed = new URL(trimmed);
      candidate = decodeMarkdownFilePath(parsed.pathname).replace(/^\/([A-Za-z]:\/)/, "$1");
    } catch {
      return null;
    }
  } else if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!isLocalFrontendUrl(parsed)) return null;
      const decodedPath = decodeMarkdownFilePath(parsed.pathname).replace(/^\/([A-Za-z]:\/)/, "$1");
      candidate = decodedPath;
      fromLocalFrontend = true;
    } catch {
      return null;
    }
  } else {
    candidate = decodeMarkdownFilePath(stripFileRefDecorations(trimmed, options.allowLineTarget));
    fromLocalFrontend = trimmed.startsWith("/") && !trimmed.startsWith("//");
    if (fromLocalFrontend) candidate = candidate.replace(/^\/([A-Za-z]:[\/\\])/, "$1");
  }

  candidate = normalizeSlashes(candidate).replace(/^\.\/+/, "");
  if (
    fromLocalFrontend
    && candidate.startsWith("/")
    && !/^\/[A-Za-z]:\//.test(candidate)
    && isWindowsLikeWorkspacePath(workingDirectory)
  ) {
    candidate = candidate.replace(/^\/+/, "");
  }
  const safetyPath = options.allowLineTarget
    ? parseEditorPathTarget(candidate)?.path ?? candidate
    : candidate;
  if (/^[A-Za-z]:\//.test(safetyPath) || safetyPath.startsWith("/")) {
    return pathWithinWorkspace(safetyPath, workingDirectory)
      || (options.allowExternalDeliverable && externalDeliverablePathPattern.test(safetyPath))
      ? candidate
      : null;
  }
  // A document rendered from inside the workspace resolves relative links,
  // parent segments included, against its own directory rather than the
  // browsing root; the workspace root still bounds the result.
  const documentDirectory = options.documentDirectory ? absoluteWorkspacePath(options.documentDirectory, workingDirectory) : null;
  if (documentDirectory && isDocumentRelativePath(safetyPath)) {
    const resolved = normalizePathLexically(`${documentDirectory}/${candidate}`);
    return pathWithinWorkspace(resolved, workingDirectory) ? `${resolved}${candidate.endsWith("/") ? "/" : ""}` : null;
  }
  if (!isWorkspaceRelativeEditorPath(safetyPath)) return null;
  return candidate;
};

/** End resources share one card block; prose and embedded images keep their links. */
export function projectStandaloneFileResources(content: string, paths: string[], workspaceRoot: string): {
  markdown: string;
  inlineFileKeys: Set<string>;
} {
  const inlineFileKeys = new Set<string>();
  if (!content || paths.length === 0) return { markdown: content, inlineFileKeys };
  const fileKeys = new Set(paths.map(path => workspaceFilePathComparisonKey(path, workspaceRoot)));
  const tree: MarkdownNode = fromMarkdown(content);
  const definitions = new Map((tree.children ?? []).filter(node => node.type === "definition")
    .map(node => [node.identifier, node.url]));
  const fileKey = (node: MarkdownNode): string | null => {
    const href = node.url ?? (node.identifier ? definitions.get(node.identifier) : undefined);
    if (!href || fileLocationLabelPattern.test(href)) return null;
    const path = workspacePathFromHref(href, { workspaceRoot, allowExternalDeliverable: true });
    if (!path) return null;
    const key = workspaceFilePathComparisonKey(path, workspaceRoot);
    return fileKeys.has(key) ? key : null;
  };
  const collectInlineFiles = (node: MarkdownNode): void => {
    if (["link", "linkReference", "image", "imageReference"].includes(node.type ?? "")) {
      const key = fileKey(node);
      if (key) inlineFileKeys.add(key);
    }
    node.children?.forEach(collectInlineFiles);
  };
  const removed: Array<[number, number]> = [];
  for (const node of tree.children ?? []) {
    const links = (node.children ?? []).filter(child => !(child.type === "text" && !child.value?.trim()) && child.type !== "break");
    if (node.type === "paragraph" && links.length > 0
      && links.every(link => (link.type === "link" || link.type === "linkReference") && fileKey(link))) {
      removed.push([node.position!.start.offset!, node.position!.end.offset!]);
    } else {
      collectInlineFiles(node);
    }
  }
  let markdown = content;
  for (const [start, end] of removed.reverse()) markdown = markdown.slice(0, start) + markdown.slice(end);
  return { markdown, inlineFileKeys };
}

const localImageWithinWorkspace = (url: string, workspaceRoot?: string, conversationId?: string, fileOwner?: WorkspaceFileOwner, documentDirectory?: string): { path: string; src: string } | null => {
  if (isWorkspaceRawResourceUrl(url)) {
    try {
      const path = workspacePathFromHref(url, { workspaceRoot, documentDirectory });
      return path ? { path, src: url } : null;
    } catch {
      return null;
    }
  }
  if (!isLocalImageUrl(url) && !(documentDirectory && isDocumentRelativePath(url))) return null;
  const workingDirectory = workspaceRoot ?? String(useAppStore.getState().workingDirectory || "");
  const candidate = workspacePathFromHref(url, { workspaceRoot, documentDirectory });
  if (!candidate) return null;
  const absolutePath = absoluteWorkspacePath(candidate, workingDirectory);
  if (!absolutePath) return null;
  const relativePath = workspaceRelativePath(absolutePath, workingDirectory);
  if (relativePath && fileOwner) {
    const absolute = workspaceFileAbsolutePath({ ...fileOwner, browserRoot: workingDirectory }, relativePath);
    const path = workspaceRequestPath(absolute, fileOwner.browserRoot);
    if (fileOwner.conversationId) {
      return { path: relativePath, src: getWebSocket()?.sessionId ? conversationBrowserRawUrl({
        conversationId: fileOwner.conversationId, executionCwd: fileOwner.executionCwd, environmentId: fileOwner.environmentId,
      }, path) : "" };
    }
    return { path: relativePath, src: workspaceRawResourceUrlWithToken(path, fileOwner.browserRoot, undefined, null) };
  }
  const owner = workspaceRequestOwner();
  return relativePath
    ? { path: relativePath, src: workspaceRawResourceUrlWithToken(relativePath, workingDirectory, undefined,
        owner ? { ...owner, conversation_id: conversationId || owner.conversation_id } : undefined) }
    : null;
};

const workspaceFileTargetFromHref = (href: string, workspaceRoot?: string, documentDirectory?: string): EditorTarget | null => {
  const reference = promptFileReference(href, "")?.reference;
  const candidate = workspacePathFromHref(href, { allowLineTarget: true, workspaceRoot, documentDirectory });
  const target = candidate ? parseEditorPathTarget(candidate) : null;
  if (target) return reference ? { ...reference, ...target,
    line: reference.line ?? target.line, column: reference.column ?? target.column } : target;
  if (!reference) return null;
  // Resolve only the decoded path through the existing workspace owner; keep
  // the native fragment and full range separate from that filesystem path.
  const path = workspacePathFromHref(reference.path, { workspaceRoot, documentDirectory, decodedPath: true });
  return path && isCodeFilePath(path) ? { ...reference, path } : null;
};

const workspaceGenericFileTargetFromHref = (href: string, workspaceRoot?: string, documentDirectory?: string): FileTarget | null => {
  const candidate = workspacePathFromHref(href, { allowExternalDeliverable: true, workspaceRoot, documentDirectory });
  if (!candidate || candidate.endsWith("/") || isCodeFilePath(candidate)) return null;
  return { path: candidate };
};

const actionFilePathFromHref = (href: string, workspaceRoot?: string, documentDirectory?: string): string | null => {
  const candidate = workspacePathFromHref(href, { workspaceRoot, documentDirectory });
  const match = candidate && /^(?:下载[\\/])?打开《([^《》]+)》$/u.exec(candidate);
  return match?.[1] ?? null;
};

const workspaceFolderTargetFromHref = (href: string, workspaceRoot?: string, documentDirectory?: string): FolderTarget | null => {
  const candidate = workspacePathFromHref(href, { workspaceRoot, documentDirectory });
  if (!candidate?.endsWith("/")) return null;
  return { path: candidate.replace(/[\\/]+$/, "") };
};

const editorTargetFromHref = (href: string, workspaceRoot?: string, documentDirectory?: string): EditorTarget | null => {
  if (href.startsWith("minicode-file-ref:")) {
    const params = new URLSearchParams(href.slice("minicode-file-ref:".length));
    const path = params.get("path")?.trim();
    if (!path) return null;
    const candidate = workspacePathFromHref(path, { allowLineTarget: true, workspaceRoot, documentDirectory, decodedPath: true });
    const target = candidate ? parseEditorPathTarget(candidate) : null;
    if (!target) return null;
    return {
      path: target.path,
      line: parsePositiveInt(params.get("line")),
      column: parsePositiveInt(params.get("column")),
    };
  }
  const workspaceTarget = workspaceFileTargetFromHref(href, workspaceRoot, documentDirectory);
  if (workspaceTarget) return workspaceTarget;
  if (href.startsWith("file://")) {
    return null;
  }
  if (/^[A-Za-z]:[/\\]|^\/[^/]/.test(href)) {
    return null;
  }
  return null;
};

const fileChipClassName = "md-file-chip";

type FileReferenceGesture = React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>;

// S1CS.Bh/ex → TxRk.q3 keeps the icon and label in the surrounding inline flow.
function InlineFileReference({ children, filename, extension, label, title, disabled = false, folder = false, onOpen }: {
  children: React.ReactNode;
  filename: string;
  extension: string;
  label: string;
  title: string;
  disabled?: boolean;
  folder?: boolean;
  onOpen: (event: FileReferenceGesture) => void;
}) {
  const spacePressed = useRef(false);
  const open = (event: FileReferenceGesture) => { if (!disabled) onOpen(event); };
  return <span role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined} aria-label={label} title={title}
    className={`${fileChipClassName} md-inline-file-link${folder ? " md-folder-chip" : ""}`}
    data-file-reference="" data-markdown-copy-text={label} data-presentation="link" data-ext={extension || "file"}
    data-kind={folder ? "folder" : undefined} data-disabled={disabled ? "" : undefined}
    data-inline-mention-interactive={disabled ? undefined : ""}
    onAuxClick={event => { if (event.button === 1) open(event); }}
    onClick={event => {
      if (event.detail > 0 && event.currentTarget.ownerDocument.getSelection()?.isCollapsed === false) { event.preventDefault(); return; }
      open(event);
    }}
    onKeyDown={event => {
      if (event.key === "Enter") { event.preventDefault(); open(event); return; }
      if (event.key === " ") { event.preventDefault(); if (!event.repeat && !disabled) spacePressed.current = true; }
    }}
    onKeyUp={event => {
      if (event.key !== " ") return;
      const pressed = spacePressed.current;
      spacePressed.current = false;
      event.preventDefault();
      if (pressed) open(event);
    }} onBlur={() => { spacePressed.current = false; }}>
    <span className="md-inline-file-mention" data-layout="inline-flow" data-underline-on-hover={disabled ? undefined : ""}>
      <span className={`md-inline-file-icon-container${folder ? " md-folder-chip-icon" : ""}`} aria-hidden="true">
        {userAttachmentFileIcon(filename, { size: 16, className: "md-file-link-icon" })}
      </span>
      <span className="md-file-chip-label">{children}</span>
    </span>
  </span>;
}

const fileExtensionFromPath = (value: string): string => {
  const clean = value.trim().replace(/[\\/]+$/, "");
  const base = clean.split(/[\\/]/).pop() ?? "";
  const match = /\.([^.:\s]+)(?::\d+(?::\d+|[-–—]\d+)?)?$/i.exec(base);
  return match?.[1]?.toLowerCase() ?? "";
};

const displayPathParts = (value: string): { directory: string; name: string } => {
  const normalized = normalizeSlashes(value).replace(/^\.\/+/g, "");
  const index = normalized.lastIndexOf("/");
  if (index < 0) return { directory: "", name: normalized };
  return {
    directory: normalized.slice(0, index + 1),
    name: normalized.slice(index + 1),
  };
};

const splitFileLabelMeta = (value: string): { fileName: string; meta: string; separator: string } => {
  const trimmed = value.trim();
  const lineLabel = /^(.+\.[^\s()]+)(\s+)(\(lines?\s+\d+(?::\d+|[-–—]\d+)?\))$/i.exec(trimmed);
  if (lineLabel) return { fileName: lineLabel[1], meta: lineLabel[3], separator: lineLabel[2] };
  const locationLabel = fileLocationLabelPattern.exec(trimmed);
  if (locationLabel) return { fileName: locationLabel[1], meta: locationLabel[2], separator: "" };
  return { fileName: value, meta: "", separator: "" };
};

const absoluteReferencePath = (path: string, workspaceRoot: string, conversationId?: string, fileOwner?: WorkspaceFileOwner): string =>
  workspaceFileAbsolutePath(fileOwner ? { ...fileOwner, browserRoot: workspaceRoot }
    : fileWorkspaceOwner(useAppStore.getState(), conversationId ?? null, workspaceRoot), path);

type MessageResourceScope = { workspaceRoot?: string; documentDirectory?: string; conversationId?: string; turnId?: string; sourceThreadId?: string; knownFilePaths?: string[]; fileOwner?: WorkspaceFileOwner; openFileLinksInSidePanel?: boolean };

const filePreviewScope = (workspaceRoot: string, conversationId: string | undefined, fileOwner: WorkspaceFileOwner | undefined) =>
  fileOwner ? { fileOwner, pathRoot: workspaceRoot } : { workspaceRoot, conversationId };

// Implicit file references need successful tool evidence. Explicit Markdown
// targets retain their exact meaning; ambiguous short names remain ordinary text.
function knownFileTarget<T extends FileTarget>(target: T | null, scope: MessageResourceScope, requireKnown = false): T | null {
  if (!target) return null;
  if (!scope.knownFilePaths?.length) return requireKnown ? null : target;
  const root = scope.workspaceRoot ?? useAppStore.getState().workingDirectory;
  const referenceKey = workspaceFilePathComparisonKey(target.path, root);
  const suffix = normalizeWorkspacePath(target.path);
  const suffixKey = isWindowsLikeWorkspacePath(root) ? suffix.toLowerCase() : suffix;
  const canMatchSuffix = isWorkspaceRelativeEditorPath(target.path);
  const matches = new Map<string, string>();
  for (const path of scope.knownFilePaths) {
    const candidate = normalizeWorkspacePath(path);
    const key = workspaceFilePathComparisonKey(candidate, root);
    if (key === referenceKey) return { ...target, path: candidate };
    if (canMatchSuffix && key.endsWith(`/${suffixKey}`)) matches.set(key, candidate);
  }
  if (matches.size > 1) return null;
  return matches.size === 1 ? { ...target, path: [...matches.values()][0] } : requireKnown ? null : target;
}

const FileReferenceChip = ({ target, children, workspaceRoot, conversationId, fileOwner, openFileLinksInSidePanel, tooltipText, presentation = "link" }: { target: EditorTarget; children: React.ReactNode; tooltipText?: string; presentation?: "link" | "code" } & MessageResourceScope) => {
  const { t } = useI18n();
  const activeWorkspace = useAppStore((s) => s.workingDirectory);
  const workingDirectory = workspaceRoot ?? activeWorkspace;
  const opensInPreview = openFileLinksInSidePanel || Boolean(fileOwner) || workspaceRoot !== undefined && !workspacePathsEqual(workspaceRoot, activeWorkspace);
  const label = textFromReactNode(children) || target.path;
  const { directory, name } = displayPathParts(label);
  const { fileName, meta, separator } = splitFileLabelMeta(name);
  const titlePath = absoluteReferencePath(target.path, workingDirectory, conversationId, fileOwner);
  const extension = fileExtensionFromPath(target.path) || fileExtensionFromPath(label);
  const openInEditor = () => {
    if (openFileLinksInSidePanel || fileOwner || workingDirectory && !workspacePathsEqual(workingDirectory, useAppStore.getState().workingDirectory)) {
      openWorkspaceFilePreview({ ...target, name: fileName, ...filePreviewScope(workingDirectory, conversationId, fileOwner) });
    } else {
      useAppStore.getState().openEditorFile(target.path, undefined, {
        line: target.line, column: target.column, endLine: target.endLine, endColumn: target.endColumn,
      });
    }
  };
  const openFile = (event: FileReferenceGesture) => {
    if (openFileLinksInSidePanel) {
      openWorkspaceFileLink({ ...target, name: fileName, ...filePreviewScope(workingDirectory, conversationId, fileOwner) }, event,
      openInEditor);
      return;
    }
    if (isDesktop()) void openPreferredFile(fileOwner ? titlePath : target.path, fileOwner?.executionCwd ?? workingDirectory,
      target.line, openInEditor, { column: target.column });
    else openInEditor();
  };
  const { onContextMenu, menu } = useContextMenu(() => [
    {
      label: t(opensInPreview ? "预览文件" : "在编辑器中打开"),
      onClick: openInEditor,
      disabled: workspaceRoot === "",
    },
    // OS shell actions have no meaning in browser mode; offering them there
    // produced a menu entry that did nothing at all.
    ...(isDesktop() && workspaceRoot !== "" ? [
      { label: t("使用默认应用打开"), onClick: () => { void openPath(titlePath); } },
      { label: t("在资源管理器中显示"), onClick: () => { void revealPath(titlePath); } },
    ] : []),
    { label: "", separator: true },
    { label: t("复制路径"), onClick: () => { void copyText(titlePath, t("路径")); } },
  ]);

  return (
    <span className="md-file-reference-wrap relative inline" onContextMenu={onContextMenu}>
      {presentation === "link" ? <InlineFileReference filename={target.path} extension={extension} label={label}
        title={tooltipText ?? titlePath} disabled={workspaceRoot === ""} onOpen={openFile}>
        {directory ? <span className="md-file-chip-directory">{directory}</span> : null}
        <span className="md-file-chip-name">{fileName}</span>
        {meta ? <>{separator}<span className="md-file-chip-meta">{meta}</span></> : null}
      </InlineFileReference> : <button
        type="button"
        onClick={openFile}
        onAuxClick={event => { if (event.button === 1) openFile(event); }}
        disabled={workspaceRoot === ""}
        title={tooltipText ?? titlePath}
        aria-label={label}
        className={`${fileChipClassName} md-file-code-reference`}
        data-presentation="code"
        data-ext={extension || "file"}
        data-file-reference=""
        data-markdown-copy-text={label}
      >
        {fileIcon(target.path, { size: 14, className: "md-file-link-icon" })}
        <span className="md-file-chip-label">
          {directory ? <span className="md-file-chip-directory">{directory}</span> : null}
          <span className="md-file-chip-name">{fileName}</span>
          {meta ? <span className="md-file-chip-meta">{meta}</span> : null}
        </span>
      </button>}
      {menu}
    </span>
  );
};

const GenericFileReferenceChip = ({ target, children, workspaceRoot, conversationId, fileOwner, openFileLinksInSidePanel, tooltipText, presentation = "link" }: { target: FileTarget; children: React.ReactNode; tooltipText?: string; presentation?: "link" | "code" } & MessageResourceScope) => {
  const { t } = useI18n();
  const workingDirectory = useAppStore((s) => workspaceRoot ?? s.workingDirectory);
  const label = textFromReactNode(children) || target.path;
  const { directory, name } = displayPathParts(label);
  const titlePath = absoluteReferencePath(target.path, workingDirectory, conversationId, fileOwner);
  const previewInsideWorkspace = pathWithinWorkspace(titlePath, workingDirectory || "");
  const extension = fileExtensionFromPath(target.path) || fileExtensionFromPath(label);
  const openFile = (event: FileReferenceGesture) => {
    const openInApp = () => {
      if (previewInsideWorkspace) openWorkspaceFilePreview({ ...target, name, ...filePreviewScope(workingDirectory, conversationId, fileOwner) });
      else void openPath(titlePath);
    };
    const openPreferred = () => { void openPreferredFile(titlePath, fileOwner?.executionCwd ?? workingDirectory, undefined, openInApp); };
    if (openFileLinksInSidePanel && previewInsideWorkspace) openWorkspaceFileLink({ ...target, name,
      ...filePreviewScope(workingDirectory, conversationId, fileOwner) }, event, openInApp);
    else if (isDesktop()) openPreferred();
    else openInApp();
  };
  const { onContextMenu, menu } = useContextMenu(() => [
    {
      label: t("在编辑器中打开（仅文本文件）"),
      disabled: true,
    },
    // OS shell actions have no meaning in browser mode; offering them there
    // produced a menu entry that did nothing at all.
    ...(isDesktop() && workspaceRoot !== "" ? [
      { label: t("使用默认应用打开"), onClick: () => { void openPath(titlePath); } },
      { label: t("在资源管理器中显示"), onClick: () => { void revealPath(titlePath); } },
    ] : []),
    { label: "", separator: true },
    { label: t("复制路径"), onClick: () => { void copyText(titlePath, t("路径")); } },
  ]);

  return (
    <span className="md-file-reference-wrap relative inline" onContextMenu={onContextMenu}>
      {presentation === "link" ? <InlineFileReference filename={target.path} extension={extension} label={label}
        title={tooltipText ?? t("打开 {path}", { path: titlePath })} disabled={workspaceRoot === ""} onOpen={openFile}>
        {directory ? <span className="md-file-chip-directory">{directory}</span> : null}
        <span className="md-file-chip-name">{name}</span>
      </InlineFileReference> : <button
        type="button"
        disabled={workspaceRoot === ""}
        onClick={openFile}
        onAuxClick={event => { if (event.button === 1) openFile(event); }}
        title={tooltipText ?? titlePath}
        aria-label={label}
        className={`${fileChipClassName} md-file-code-reference`}
        data-presentation="code"
        data-ext={extension || "file"}
      >
        {fileIcon(target.path, { size: 14, className: "md-file-link-icon" })}
        <span className="md-file-chip-label">
          {directory ? <span className="md-file-chip-directory">{directory}</span> : null}
          <span className="md-file-chip-name">{name}</span>
        </span>
      </button>}
      {menu}
    </span>
  );
};

const FolderReferenceChip = ({ target, children, workspaceRoot, tooltipText }: { target: FolderTarget; children: React.ReactNode; tooltipText?: string } & MessageResourceScope) => {
  const { t } = useI18n();
  const workingDirectory = useAppStore((s) => workspaceRoot ?? s.workingDirectory);
  const label = textFromReactNode(children) || target.path;
  const { name } = displayPathParts(label.replace(/[\\/]+$/, ""));
  const titlePath = absoluteReferencePath(target.path, workingDirectory);

  return (
    <InlineFileReference filename={`${target.path}/`} extension="folder" label={label} folder disabled={workspaceRoot === ""}
      title={tooltipText ?? t("在文件树中显示 {path}", { path: titlePath })}
      onOpen={() => useAppStore.getState().requestFileTreeReveal(workspaceRoot === undefined ? target.path : titlePath, "folder")}>
      <span className="md-file-chip-name">{name}</span>
    </InlineFileReference>
  );
};

export function renderPromptFileReference(link: { elementKey: string; href: string; label: string }, scope: MessageResourceScope) {
  const target = promptFileReference(link.href, link.label);
  if (target === null) return null;
  const { reference, label, tooltipText } = target;
  if (target.isDirectory) return <FolderReferenceChip key={link.elementKey} target={{ path: reference.path.replace(/[\\/]+$/, "") }}
    tooltipText={tooltipText} {...scope}>{label}</FolderReferenceChip>;
  if (isCodeFilePath(reference.path) || reference.line !== undefined || reference.column !== undefined
    || reference.endLine !== undefined || reference.endColumn !== undefined) {
    return <FileReferenceChip key={link.elementKey} target={reference} tooltipText={tooltipText} {...scope}>{label}</FileReferenceChip>;
  }
  return <GenericFileReferenceChip key={link.elementKey} target={reference} tooltipText={tooltipText} {...scope}>{label}</GenericFileReferenceChip>;
}

const MarkdownImage = ({ workspaceRoot, documentDirectory, conversationId, turnId: _turnId, sourceThreadId: _sourceThreadId, fileOwner, knownFilePaths: _knownFilePaths, openFileLinksInSidePanel: _openFileLinksInSidePanel, ...props }: React.ImgHTMLAttributes<HTMLImageElement> & MessageResourceScope) => {
  const { t } = useI18n();
  const [loadedRemoteUrl, setLoadedRemoteUrl] = useState<string | null>(null);
  const rawSrc = typeof props.src === "string" ? props.src : "";
  const alt = typeof props.alt === "string" ? props.alt : "image";
  const artifactId = artifactIdFromReference(rawSrc);
  const isConnected = useAppStore((s) => s.isConnected);
  const sessionId = getWebSocket()?.sessionId;
  const workspaceLocalImage = artifactId ? null : localImageWithinWorkspace(rawSrc, workspaceRoot, conversationId, fileOwner, documentDirectory);
  const blockedLocalImage = !artifactId && Boolean(rawSrc) && isLocalImageUrl(rawSrc) && !workspaceLocalImage;
  const src = artifactId ? artifactResourceUrl({ artifactId, conversationId, sessionId, source: "artifact", isConnected })
    : workspaceLocalImage?.src ?? rawSrc;
  const remoteSrc = !artifactId && !workspaceLocalImage && isPreviewableHttpUrl(src) ? src : "";
  const remoteImagePolicy = useAppStore((s) => s.remoteImagePolicy);
  const allowedRemoteImageDomains = useAppStore((s) => s.allowedRemoteImageDomains);
  const allowRemoteImageDomain = useAppStore((s) => s.allowRemoteImageDomain);
  let remoteHostname = "";
  if (remoteSrc) {
    try {
      remoteHostname = new URL(remoteSrc).hostname.toLowerCase();
    } catch {
      remoteHostname = "";
    }
  }
  const remoteDomainAllowed = Boolean(remoteHostname) && allowedRemoteImageDomains.includes(remoteHostname);
  const remoteImageAllowed = remoteImagePolicy === "allow" || remoteDomainAllowed || loadedRemoteUrl === remoteSrc;
  const previewable = Boolean(src) && (isPreviewableHttpUrl(src) || isInlineImageDataUrl(src) || Boolean(workspaceLocalImage));

  if (blockedLocalImage || !src) {
    return (
      <span
        role="img"
        aria-label={alt}
        className="my-2 inline-flex max-w-full items-center rounded-[var(--radius-sm,6px)] border border-[var(--border-subtle)] bg-[var(--surface-soft)] px-3 py-2 text-[var(--text-sm)] text-[var(--text-muted)]"
        title={artifactId ? undefined : t("本地图片位于当前工作区之外")}
      >
        {t(artifactId ? (conversationId ? "连接恢复后可预览图片。" : "图片未关联到会话，暂时无法预览。") : "本地图片不可用")}
      </span>
    );
  }

  if (remoteSrc && (remoteImagePolicy === "block" || !remoteImageAllowed)) {
    const hostname = remoteHostname || t("远程主机");
    return (
      <span
        className="my-2 inline-flex max-w-full flex-col items-start gap-2 rounded-[var(--radius-sm,6px)] border border-[var(--border-subtle)] bg-[var(--surface-soft)] px-3 py-2 text-[var(--text-sm)] text-[var(--text-muted)]"
        data-remote-image-placeholder={remoteSrc}
      >
        <span>{t("{alt} · 图片来自 {host}", { alt, host: hostname })}</span>
        {remoteImagePolicy === "block" ? (
          <span>{t("设置中已禁止加载远程图片。")}</span>
        ) : (
          <span className="inline-flex flex-wrap gap-2">
            <button type="button" className="btn-secondary" onClick={() => setLoadedRemoteUrl(remoteSrc)}>
              {t("加载图片")}
            </button>
            <button type="button" className="btn-ghost" onClick={() => allowRemoteImageDomain(hostname)}>
              {t("本任务允许 {host}", { host: hostname })}
            </button>
          </span>
        )}
      </span>
    );
  }

  const openPreview = () => {
    if (artifactId) {
      openArtifactPreview({ artifactId, conversationId, name: alt, kind: "image" });
      return;
    }
    if (workspaceLocalImage) {
      openWorkspaceFilePreview({
        path: workspaceLocalImage.path,
        name: alt,
        ...filePreviewScope(workspaceRoot ?? useAppStore.getState().workingDirectory, conversationId, fileOwner),
      });
      return;
    }
    if (isPreviewableHttpUrl(src)) {
      openWebInBrowser(src);
      return;
    }
    const mediaType = /^data:([^;,]+)/i.exec(src)?.[1] || "image/png";
    let hash = 0;
    for (let index = 0; index < src.length; index += 1) {
      hash = ((hash << 5) - hash + src.charCodeAt(index)) | 0;
    }
    openLocalFilePreview({
      id: `markdown-image-${Math.abs(hash)}`,
      name: alt,
      mediaType,
      url: src,
      conversationId,
    });
  };

  // Remote http(s) images open in the right preview panel; local/inline images
  // open in a lightbox. Distinguish the affordance so users don't expect a zoom
  // lightbox when clicking a remote image.
  const opensInPreviewPanel = isPreviewableHttpUrl(src);
  const previewTitle = t("在预览面板中打开");

  const image = (
    <img
      {...props}
      src={src}
      className={`md-content-image max-w-full max-h-[480px] rounded-[var(--radius-sm,6px)] border border-[var(--border-subtle)] my-2 block object-contain bg-[var(--surface-soft)]${previewable ? (opensInPreviewPanel ? " cursor-pointer" : " cursor-zoom-in") : ""}`}
      loading="lazy"
      title={previewable ? previewTitle : props.title}
      onClick={props.onClick}
    />
  );

  return previewable ? (
    <button
      type="button"
      aria-label={t("在预览中打开 {name}", { name: alt })}
      className="block max-w-full border-0 bg-transparent p-0 text-left"
      onClick={(event) => {
        if (!event.defaultPrevented) openPreview();
      }}
    >
      {image}
    </button>
  ) : image;
};

const MarkdownResourceContext = createContext<MessageResourceScope>({});

const MarkdownRenderContext = createContext<{
  resolvedTheme: ResolvedTheme;
  scopeId: string;
  headingId: ReturnType<typeof createMarkdownHeadingIdAssigner>;
  streamingTail: boolean;
  source: string;
  allowWideBlocks: boolean;
} | null>(null);

type MarkdownContainerPrefix = { quote: true } | { indentation: number };
const markdownContainerSource = (source: string, node?: MarkdownHtmlNode, prefixes: MarkdownContainerPrefix[] = []): string => {
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (start === undefined || end === undefined) return "";
  return source.slice(start, end).split("\n").map((raw, index) => {
    if (index === 0) return raw;
    let line = raw;
    for (const prefix of prefixes) line = "quote" in prefix ? line.replace(/^[\t ]*>[\t ]?/, "")
      : line.replace(new RegExp(`^[\\t ]{0,${prefix.indentation}}`), "");
    return line;
  }).join("\n").trim();
};

const normalizeMarkdownTables = () => (tree: MarkdownHtmlNode, file: { toString(): string }) => {
  const source = file.toString();
  const text = (node: MarkdownHtmlNode): string => node.type === "text" ? node.value ?? "" : node.children?.map(text).join("") ?? "";
  const visit = (node: MarkdownHtmlNode, prefixes: MarkdownContainerPrefix[]): void => {
    if (node.tagName === "blockquote") prefixes = [...prefixes, { quote: true }];
    if (node.tagName === "li" && node.position?.start.offset !== undefined) {
      const marker = /^(?:[-+*]|\d+[.)])[\t ]+/.exec(source.slice(node.position.start.offset));
      if (marker) prefixes = [...prefixes, { indentation: marker[0].length }];
    }
    if (node.tagName === "table") {
      node.data = { ...node.data, markdownTableSource: markdownContainerSource(source, node, prefixes) };
      const rows = node.children?.flatMap(group => group.children?.filter(row => row.tagName === "tr") ?? []) ?? [];
      const lengths: number[] = [];
      for (const row of rows) row.children?.filter(cell => cell.tagName === "th" || cell.tagName === "td").forEach((cell, column) => {
        lengths[column] = Math.max(lengths[column] ?? 0, text(cell).length);
      });
      for (const row of rows) row.children?.filter(cell => cell.tagName === "th" || cell.tagName === "td").forEach((cell, column) => {
        const length = lengths[column];
        cell.properties = { ...cell.properties, dataColSize: length <= 40 ? "sm" : length <= 100 ? "md" : length <= 160 ? "lg" : "xl" };
      });
    }
    node.children?.forEach(child => visit(child, prefixes));
  };
  visit(tree, []);
};

const scopeMarkdownFootnotes = ({ scopeId }: { scopeId: string }) => (tree: MarkdownHtmlNode) => {
  const scoped = (value: string): string => /^(?:user-content-fn(?:ref)?-|footnote-label$)/.test(value) ? `${scopeId}-${value}` : value;
  const visit = (node: MarkdownHtmlNode): void => {
    const props = node.properties;
    if (props) {
      if (typeof props.id === "string") {
        const id = props.id;
        props.id = scoped(id);
        if (node.tagName === "li" && id.startsWith("user-content-fn-")) props.tabIndex = -1;
      }
      if (typeof props.href === "string" && props.href.startsWith("#")) props.href = `#${scoped(props.href.slice(1))}`;
      for (const key of ["ariaDescribedBy", "ariaLabelledBy"]) {
        const value = props[key];
        if (Array.isArray(value)) props[key] = value.map(id => typeof id === "string" ? scoped(id) : id);
        else if (typeof value === "string") props[key] = value.split(/\s+/).map(scoped).join(" ");
      }
    }
    node.children?.forEach(visit);
  };
  visit(tree);
};

const useMarkdownTableLabels = () => {
  const { locale } = useI18n();
  return locale === "zh-CN"
    ? { preview: "表格预览", close: "关闭表格预览", scroll: "可横向滚动的表格", copy: "复制表格", expand: "展开表格", subject: "表格" }
    : { preview: "Table preview", close: "Close table preview", scroll: "Scrollable table", copy: "Copy table", expand: "Expand table", subject: "table" };
};

function MarkdownTablePreview({ children, triggerRef, onClose }: {
  children: React.ReactNode; triggerRef: React.RefObject<HTMLButtonElement>; onClose: () => void;
}) {
  const labels = useMarkdownTableLabels();
  const layout = useImageViewWindowLayout();
  const dialogRef = useFocusTrap(true, triggerRef);
  useEscapeKey(onClose, true, dialogRef);
  return createPortal(<div ref={dialogRef} role="dialog" aria-modal="true" aria-label={labels.preview}
    className="mc-image-view-dialog" tabIndex={-1} data-markdown-copy="exclude"
    data-windows-electron={layout.windowsElectron || undefined} style={{ "--codex-window-zoom": layout.windowZoom } as React.CSSProperties}>
    <div className="mc-image-view-dialog-frame" data-right-window-controls={layout.rightWindowControls || undefined}>
      <div className="mc-image-view-dialog-actions">
        <button type="button" className="mc-image-view-dialog-control" aria-label={labels.close}
          onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }}
          onClick={event => { event.stopPropagation(); onClose(); }}><ImageViewCloseIcon size={18} aria-hidden="true" /></button>
      </div>
      <div className="md-prose md-table-preview">
        <div className="md-table-scroller md-table-preview-scroller" role="region" aria-label={labels.scroll} tabIndex={0}>
          <div className="md-table-preview-content">
            {children}
            <div aria-hidden="true" className="md-table-preview-bottom" />
          </div>
          <div aria-hidden="true" className="md-table-preview-end" />
        </div>
      </div>
    </div>
  </div>, document.body);
}

function MarkdownTable({ node, ...props }: MarkdownElementProps<React.HTMLAttributes<HTMLTableElement>>) {
  const labels = useMarkdownTableLabels();
  const { source, allowWideBlocks } = useContext(MarkdownRenderContext)!;
  const raw = (node as MarkdownHtmlNode)?.data?.markdownTableSource ?? markdownContainerSource(source, node as MarkdownHtmlNode);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const measuredRef = useMeasuredMarkdownBlock<HTMLDivElement>();
  const [overflow, setOverflow] = useState(false);
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    const scroller = scrollerRef.current!;
    const table = tableRef.current!;
    const measure = () => setOverflow(scroller.scrollWidth > scroller.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(table);
    measure();
    return () => observer.disconnect();
  }, []);
  const copy = useCallback(async () => {
    const wrapper = tableRef.current?.parentElement;
    const content = wrapper && readMarkdownClipboard(wrapper);
    return Boolean(content && await copyContent({ ...content, "text/plain": raw }, labels.subject));
  }, [raw, labels.subject]);
  const scrollFromControl = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const scroller = scrollerRef.current;
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || (event.altKey && !mac)
      || !scroller || scroller.scrollWidth <= scroller.clientWidth || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    scroller.scrollBy({ left: (event.key === "ArrowLeft" ? -1 : 1) * (event.altKey ? scroller.clientWidth : 40) });
  };
  const table = <table {...props} dir="auto" className="md-table" />;
  return <div ref={measuredRef} className="md-table-wrap md-measured-block" data-markdown-table
    data-wide-block={allowWideBlocks ? "" : undefined} tabIndex={-1}>
    <div ref={scrollerRef} className={`md-table-scroller${overflow ? " md-horizontal-scroll-fade" : ""}`}
      data-horizontal-scroll aria-label={overflow ? labels.scroll : undefined} role={overflow ? "region" : undefined}
      tabIndex={overflow ? 0 : undefined}>
      <div className="md-table-content"><table {...props} ref={tableRef} dir="auto" className="md-table" /></div>
    </div>
    <div className="md-table-controls" data-markdown-copy="exclude" data-visible={preview || undefined}>
      <CopyButton text={raw} label={labels.copy} className="md-table-action" onCopy={copy} onKeyDown={scrollFromControl} />
      {(allowWideBlocks || overflow) && <Tip content={labels.expand} delayDuration={250}>
        <button ref={expandRef} type="button" className="md-table-action" aria-label={labels.expand}
          aria-haspopup="dialog" aria-expanded={preview} onClick={() => setPreview(true)}><VisualizationExpandIcon /></button>
      </Tip>}
    </div>
    {preview && <MarkdownTablePreview triggerRef={expandRef} onClose={() => setPreview(false)}>{table}</MarkdownTablePreview>}
  </div>;
}

// Component identities stay fixed while the tail becomes a committed block.
// Render context can change without replacing the reader's DOM or selection.

const heading = (level: 1 | 2 | 3 | 4 | 5 | 6) => ({ node, ...props }: MarkdownPositionedProps<React.HTMLAttributes<HTMLHeadingElement>>) => {
    const { headingId } = useContext(MarkdownRenderContext)!;
    const base = markdownHeadingSlug(textFromReactNode(props.children));
    const id = props.id?.endsWith("-footnote-label") ? props.id : headingId(base, node?.position?.start?.line);
    const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
    const className = `md-heading${props.className ? ` ${props.className}` : ""}`;
    return <Tag {...props} id={id} data-markdown-heading={base} tabIndex={-1} className={className} style={{ scrollMarginTop: 16, ...props.style }} />;
  };
const markdownComponents: MarkdownComponents = {
  code({ className, children, node }: MarkdownCodeProps) {
    const { resolvedTheme, streamingTail } = useContext(MarkdownRenderContext)!;
    const resourceScope = useContext(MarkdownResourceContext);
    const text = String(children).replace(/\n$/, "");
    const match = /language-([^\s]+)/.exec(className ?? "");
    const language = match?.[1]?.toLowerCase() ?? "";
    const nodePos = node?.position;
    const isBlock = nodePos && nodePos.end.line > nodePos.start.line;
    if (language === "mermaid") {
      return (
        <div className="code-block-wrapper relative" data-markdown-copy="code-block" data-markdown-copy-text={text}>
          <div className="code-block-header flex justify-between items-center px-3 py-1 bg-[var(--surface-active)]">
            <span className="text-[var(--text-xs)] text-[var(--text-muted)] font-[var(--font-mono)]">
              mermaid
            </span>
          </div>
          <CopyButton text={text} />
          {streamingTail ? <PlainCodeBlock text={text} /> : <MermaidBlock chart={text} resolvedTheme={resolvedTheme} />}
        </div>
      );
    }
    if (match || isBlock) {
      return (
        <CodeBlockFrame text={text} language={match?.[1]}>
          <CodeThemeHighlighter
            language={match?.[1] ?? "text"}
            resolvedTheme={resolvedTheme}
            isStreaming={streamingTail}
          >
            {text}
          </CodeThemeHighlighter>
        </CodeBlockFrame>
      );
    }
    const inlineEditorTarget = knownFileTarget(workspaceFileTargetFromHref(text, resourceScope.workspaceRoot, resourceScope.documentDirectory), resourceScope, true);
    if (inlineEditorTarget) {
      return <FileReferenceChip target={inlineEditorTarget} presentation="code" {...resourceScope}>{children}</FileReferenceChip>;
    }
    const inlineFileTarget = knownFileTarget(workspaceGenericFileTargetFromHref(text, resourceScope.workspaceRoot, resourceScope.documentDirectory), resourceScope, true);
    if (inlineFileTarget) {
      return <GenericFileReferenceChip target={inlineFileTarget} presentation="code" {...resourceScope}>{children}</GenericFileReferenceChip>;
    }
    return (
      <code className={`md-inline-code${className ? ` ${className}` : ""}`} data-markdown-copy="inline-code" dir="ltr">
        {children}
      </code>
    );
  },
  a: ({ node: _node, ...props }: MarkdownElementProps<React.AnchorHTMLAttributes<HTMLAnchorElement>>) => {
    const { scopeId } = useContext(MarkdownRenderContext)!;
    const resourceScope = useContext(MarkdownResourceContext);
    const href = typeof props.href === "string" ? props.href : "";
    if (href.startsWith("#")) {
      const fragment = decodeMarkdownFragment(href.slice(1));
      const footnote = fragment.startsWith(`${scopeId}-user-content-fn`);
      const targetId = footnote ? fragment : `${scopeId}-${markdownHeadingSlug(fragment)}`;
      return (
        <a
          {...props}
          href={`#${targetId}`}
          className="md-text-link"
          onClick={(event) => {
            event.preventDefault();
            if (footnote) {
              const element = document.getElementById(targetId);
              if (element && document.getElementById(scopeId)?.contains(element)) {
                element.scrollIntoView({ behavior: programmaticScrollBehavior(useAppStore.getState()), block: "start" });
                element.focus({ preventScroll: true });
              }
              return;
            }
            const slug = markdownHeadingSlug(decodeMarkdownFragment(href.slice(1)));
            const headings = [...(document.getElementById(scopeId)?.querySelectorAll<HTMLElement>("[data-markdown-heading]") ?? [])];
            const numbered = /^(.*)-(\d+)$/.exec(slug);
            const element = document.getElementById(targetId)
              ?? headings.find((heading) => heading.dataset.markdownHeading === slug)
              ?? (numbered ? headings.filter((heading) => heading.dataset.markdownHeading === numbered[1])[Number(numbered[2]) - 1] : undefined);
            element?.scrollIntoView({ behavior: programmaticScrollBehavior(useAppStore.getState()), block: "start" });
            element?.focus({ preventScroll: true });
          }}
        >
          {props.children}
        </a>
      );
    }
    const actionFilePath = actionFilePathFromHref(href, resourceScope.workspaceRoot, resourceScope.documentDirectory);
    const parsedEditorTarget = actionFilePath
      ? workspaceFileTargetFromHref(actionFilePath, resourceScope.workspaceRoot, resourceScope.documentDirectory)
      : editorTargetFromHref(href, resourceScope.workspaceRoot, resourceScope.documentDirectory);
    const editorTarget = href.startsWith("minicode-file-ref:") || actionFilePath
      ? knownFileTarget(parsedEditorTarget, resourceScope)
      : parsedEditorTarget;
    const fileTarget = editorTarget
      ? null
      : actionFilePath
        ? knownFileTarget(workspaceGenericFileTargetFromHref(actionFilePath, resourceScope.workspaceRoot, resourceScope.documentDirectory), resourceScope)
        : workspaceGenericFileTargetFromHref(href, resourceScope.workspaceRoot, resourceScope.documentDirectory);
    const folderTarget = editorTarget || fileTarget
      ? null
      : workspaceFolderTargetFromHref(href, resourceScope.workspaceRoot, resourceScope.documentDirectory);
    const opensInApp = isPreviewableHttpUrl(href);
    if (href.startsWith("minicode-file-ref:") && !editorTarget) {
      return <span className="font-[var(--font-mono)] text-[0.9em]">{props.children}</span>;
    }
    if (editorTarget) {
      return <FileReferenceChip target={editorTarget} {...resourceScope}>{props.children}</FileReferenceChip>;
    }
    if (fileTarget) {
      return <GenericFileReferenceChip target={fileTarget} {...resourceScope}>{props.children}</GenericFileReferenceChip>;
    }
    if (folderTarget) {
      return <FolderReferenceChip target={folderTarget} {...resourceScope}>{props.children}</FolderReferenceChip>;
    }
    if (opensInApp) {
      return <WebsiteLink {...props} href={href} conversationId={resourceScope.conversationId} />;
    }
    return (
      <a
        {...props}
        target="_blank"
        rel="noreferrer"
        className="md-text-link"
        onClick={(event) => {
          props.onClick?.(event);
          if (event.defaultPrevented) return;
          if (openWebTarget(href)) event.preventDefault();
        }}
      >
        {props.children}
      </a>
    );
  },

  pre: ({ children }) => <>{children}</>,
  input: ({ node: _node, checked, type, ...props }) => type === "checkbox" ? (
    <div className="md-task-checkbox-wrap" data-markdown-copy="contents">
      <button type="button" className="md-task-checkbox" role="checkbox"
        aria-label={props["aria-label"]} aria-checked={Boolean(checked)}
        data-state={checked ? "checked" : "unchecked"} disabled>
        {checked && <span className="md-task-checkbox-indicator" data-state="checked">
          <MarkdownTaskCheckmark size={12} aria-hidden="true" />
        </span>}
      </button>
    </div>
  ) : <input {...props} type={type} checked={checked} />,
  p: ({ node: _node, ...props }: MarkdownElementProps<React.HTMLAttributes<HTMLParagraphElement>>) => (
    <p {...props} className="md-paragraph" />
  ),
  ul: ({ className, node: _node, ...props }: MarkdownElementProps<React.HTMLAttributes<HTMLUListElement>>) => (
    <ul {...props} className={`md-list ${className?.includes("contains-task-list") ? "md-task-list" : "md-unordered-list"}${className ? ` ${className}` : ""}`} />
  ),
  ol: ({ className, node: _node, ...props }: MarkdownElementProps<React.HTMLAttributes<HTMLOListElement>>) => {
    const items = Children.toArray(props.children).filter(isValidElement);
    const allTasks = className?.includes("contains-task-list") && items.length > 0
      && items.every((item) => (item.props as { className?: string }).className?.includes("task-list-item"));
    return <ol {...props} className={`md-list ${allTasks ? "md-task-list" : "md-ordered-list"}${className ? ` ${className}` : ""}`} />;
  },
  li: ({ className, node: _node, ...props }: MarkdownElementProps<React.HTMLAttributes<HTMLLIElement>>) => (
    <li {...props} className={`md-list-item${className ? ` ${className}` : ""}`} />
  ),
  table: MarkdownTable,
  thead: ({ node: _node, ...props }) => <thead {...props} dir="auto" className="md-table-head" />,
  tbody: ({ node: _node, ...props }) => <tbody {...props} dir="auto" className="md-table-body" />,
  tr: ({ node: _node, ...props }) => <tr {...props} dir="auto" className="md-table-row" />,
  th: ({ node: _node, ...props }: MarkdownElementProps<React.ThHTMLAttributes<HTMLTableCellElement>>) => (
    <th {...props} dir="auto" align={props.style?.textAlign as "left" | "center" | "right" | undefined}
      className={`md-table-header-cell${Children.count(props.children) === 1 ? " md-table-single-child" : ""}`} />
  ),
  td: ({ node: _node, ...props }: MarkdownElementProps<React.TdHTMLAttributes<HTMLTableCellElement>>) => (
    <td {...props} dir="auto" align={props.style?.textAlign as "left" | "center" | "right" | undefined}
      className={`md-table-cell${/^\d+$/.test(textFromReactNode(props.children)) ? " md-table-numeric" : ""}${Children.count(props.children) === 1 ? " md-table-single-child" : ""}`} />
  ),
  blockquote: ({ node: _node, ...props }: MarkdownElementProps<React.BlockquoteHTMLAttributes<HTMLQuoteElement>>) => (
    <blockquote {...props} className="md-blockquote" />
  ),
  hr: () => <hr className="md-horizontal-rule" />,

  h1: heading(1),
  h2: heading(2),
  h3: heading(3),
  h4: heading(4),
  h5: heading(5),
  h6: heading(6),
  img: ({ node: _node, ...props }: MarkdownElementProps<React.ImgHTMLAttributes<HTMLImageElement>>) => {
    const resourceScope = useContext(MarkdownResourceContext);
    return <MarkdownImage {...props} workspaceRoot={resourceScope.workspaceRoot} documentDirectory={resourceScope.documentDirectory} conversationId={resourceScope.conversationId} fileOwner={resourceScope.fileOwner} />;
  },
  div: ({ node: _node, "data-minicode-visualization": id, ...props }: MarkdownElementProps<React.HTMLAttributes<HTMLDivElement>> & { "data-minicode-visualization"?: string }) =>
    id ? <OrdinaryVisualizationElement id={id} /> : <div {...props} />,
  span: ({ node: _node, "data-minicode-visualization": id, ...props }: MarkdownElementProps<React.HTMLAttributes<HTMLSpanElement>> & { "data-minicode-visualization"?: string }) =>
    id ? <OrdinaryVisualizationElement id={id} /> : <span {...props} />,
};

const remarkPlugins: MarkdownRemarkPlugins = [
  [remarkGfm, { singleTilde: false }],
  preserveTaskListLabels,
  remarkMath,
  normalizeFallbackStrongMarkers,
];

const rehypePlugins: MarkdownRehypePlugins = [
  normalizeTaskListStructure,
  normalizeMarkdownTables,
  [rehypeKatex, { strict: false, throwOnError: false }],
];

const markdownUrlTransform = (url: string, key: string, scope: MessageResourceScope) => {
  if (key === "src" && artifactIdFromReference(url)) return url;
  if (url.startsWith("minicode-file-ref:") || url.startsWith("minicode-local-file:") || isInlineImageDataUrl(url) || isExplicitLocalImageUrl(url)) return url;
  const fileTarget = workspaceFileTargetFromHref(url, scope.workspaceRoot, scope.documentDirectory);
  // A basename followed by :line is a file location, not a URL protocol.
  return fileTarget ? url : defaultUrlTransform(url);
};

const preserveWindowsMarkdownFileLinks = (content: string, codeRanges: { start: number; end: number }[]): string => content.replace(
  /(?<!!)\[([^\]\n]+)\]\(\s*([A-Za-z]:\\[^)\n]+)\s*\)/g,
  (match, label: string, path: string, offset: number) => {
    const destinationStart = offset + match.lastIndexOf(path);
    if (codeRanges.some((range) => destinationStart >= range.start && destinationStart < range.end)) return match;
    return `[${label}](minicode-local-file:${encodeURIComponent(path.trim())})`;
  },
);

// Use the Markdown parser's source ranges so every code fence/span keeps its
// literal contents, including tildes, nested backticks, and quoted code blocks.
const markdownCodeRanges = (value: string): { start: number; end: number }[] => {
  const tree = fromMarkdown(value);
  const ranges: { start: number; end: number }[] = [];
  const visit = (node: typeof tree | typeof tree.children[number]): void => {
    if (node.type === "code" || node.type === "inlineCode") {
      ranges.push({ start: node.position!.start.offset!, end: node.position!.end.offset! });
    } else if ("children" in node) {
      node.children.forEach(visit);
    }
  };
  visit(tree);
  return ranges;
};

// Code nodes come only from backtick or tilde fences and spans, or from lines
// indented by four spaces or a tab. Text without those markers has no code
// ranges to protect, so the streaming tail can skip the parser pre-pass.
const mayContainMarkdownCode = (value: string): boolean => /[`~]|(?:^|\n)[ \t]*(?: {4}|\t)/.test(value);

const normalizeMarkdownSource = (value: string): string => {
  if (!/[\\$]/.test(value)) return value;
  let codeRanges = mayContainMarkdownCode(value) ? markdownCodeRanges(value) : [];
  // Rewrite the destination as a whole so code-formatted link labels remain
  // valid, while Windows links shown inside literal code stay untouched.
  const linked = preserveWindowsMarkdownFileLinks(value, codeRanges);
  if (linked !== value) codeRanges = mayContainMarkdownCode(linked) ? markdownCodeRanges(linked) : [];
  let output = "";
  let cursor = 0;
  for (const { start, end } of codeRanges) {
    output += normalizeLatexDelimiters(linked.slice(cursor, start)) + linked.slice(start, end);
    cursor = end;
  }
  return output + normalizeLatexDelimiters(linked.slice(cursor));
};

/**
 * Find the split point for incremental rendering during streaming.
 * Returns the index after the last complete block boundary.
 * Content before this point is "stable" and can be memoized.
 *
 * Find the last closed block boundary so everything before it is final and
 * only the tail re-parses per delta. We check multiple boundary types:
 * - Closed backtick or tilde code fences
 * - Double-newline paragraph breaks
 * - Completed list items (line starting with dash, bullet, or 1. followed by \n)
 * - Heading boundaries (# ...\n)
 */
interface FenceScanResult {
  unclosedStart: number;
  lastClosedEnd: number;
}

/** Scan block fences without treating inline backticks or tildes as fences. */
function scanFences(content: string): FenceScanResult {
  let open: { marker: "`" | "~"; length: number; start: number } | null = null;
  let lastClosedEnd = -1;
  let lineStart = 0;

  while (lineStart <= content.length) {
    const newline = content.indexOf("\n", lineStart);
    const lineEnd = newline >= 0 ? newline : content.length;
    const rawLine = content.slice(lineStart, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const completeLineEnd = newline >= 0 ? newline + 1 : content.length;

    if (open) {
      const close = /^ {0,3}(`+|~+)[\t ]*$/.exec(line);
      if (
        close
        && close[1][0] === open.marker
        && close[1].length >= open.length
      ) {
        open = null;
        lastClosedEnd = completeLineEnd;
      }
    } else {
      const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (opening) {
        open = {
          marker: opening[1][0] as "`" | "~",
          length: opening[1].length,
          start: lineStart,
        };
      }
    }

    if (newline < 0) break;
    lineStart = newline + 1;
  }

  return {
    unclosedStart: open?.start ?? -1,
    lastClosedEnd,
  };
}

export function findStableSplitPoint(content: string): number {
  const fenceScan = scanFences(content);
  const openFenceStart = fenceScan.unclosedStart;
  // Paragraph/list boundaries inside a still-open code fence are not stable
  // Markdown boundaries.  Restrict every candidate below to the content that
  // precedes the opening fence; the entire growing code block then stays in
  // the cheap PlainCodeBlock tail until its closing fence arrives.
  const stableCandidate = openFenceStart >= 0
    ? content.slice(0, openFenceStart)
    : content;
  let bestSplit = -1;

  // A validated closing fence is stable with or without a final newline. If
  // another fence remains open, only retain closes before that opening.
  if (
    fenceScan.lastClosedEnd >= 0
    && fenceScan.lastClosedEnd <= stableCandidate.length
  ) {
    bestSplit = Math.max(bestSplit, fenceScan.lastClosedEnd);
  }

  // Double-newline paragraph break
  const paraBreak = stableCandidate.lastIndexOf("\n\n");
  if (paraBreak >= 0) bestSplit = Math.max(bestSplit, paraBreak + 2);

  // Heading boundary: line starting with # followed by newline
  const headingEnd = stableCandidate.lastIndexOf("\n# ");
  if (headingEnd >= 0) {
    const headingNewline = stableCandidate.indexOf("\n", headingEnd + 3);
    if (headingNewline >= 0) bestSplit = Math.max(bestSplit, headingNewline + 1);
  }

  // Completed list item: - text\n or * text\n or 1. text\n
  const listPattern = /(?:^|\n)(?:[-*]|\d+\.)\s+.+\n/g;
  let lastListMatch: RegExpExecArray | null = null;
  let match: RegExpExecArray | null;
  while ((match = listPattern.exec(stableCandidate)) !== null) {
    lastListMatch = match;
  }
  if (lastListMatch) {
    bestSplit = Math.max(bestSplit, lastListMatch.index + lastListMatch[0].length);
  }

  // Don't split if the stable part is too small (< 100 chars)
  return bestSplit > 100 ? bestSplit : 0;
}

/** Memoized renderer for the stable (completed) portion of streaming content. */
const StableMarkdown = memo(({ content, components, plugins, visualizationReferences }: {
  content: string; components: MarkdownComponents; plugins: MarkdownRemarkPlugins;
  visualizationReferences?: PreparedVisualizationMarkdown["references"];
}) => {
  const resources = useContext(MarkdownResourceContext);
  const { scopeId } = useContext(MarkdownRenderContext)!;
  const scopedRehypePlugins = useMemo<MarkdownRehypePlugins>(() => [...rehypePlugins, [scopeMarkdownFootnotes, { scopeId }]], [scopeId]);
  const urlTransform = useCallback((url: string, key: string) => key === "src" && visualizationReferences?.has(url)
    ? url : markdownUrlTransform(url, key, resources), [resources, visualizationReferences]);
  return (
    <ReactMarkdown remarkPlugins={plugins} rehypePlugins={scopedRehypePlugins} components={components} urlTransform={urlTransform}>
      {content}
    </ReactMarkdown>
  );
});
StableMarkdown.displayName = "StableMarkdown";

export const MarkdownRenderer = memo(StreamingMarkdownView);

const MarkdownPiece = memo(({ part, scopeId, resolved, plugins, openFence = -1, streamingTail = false,
  renderInlineVisualizations, allowVisualizationInteractions = false, allowWideBlocks = false }: {
  part: MarkdownPart; scopeId: string; resolved: ResolvedTheme; plugins: MarkdownRemarkPlugins; openFence?: number; streamingTail?: boolean;
  renderInlineVisualizations?: OrdinaryVisualizationRenderer; allowVisualizationInteractions?: boolean; allowWideBlocks?: boolean;
}) => {
  const resources = useContext(MarkdownResourceContext);
  const headingId = useMemo(() => createMarkdownHeadingIdAssigner(`${scopeId}-p${part.start}`), [scopeId, part.start]);
  const fence = useMemo(() => {
    if (!part.fence) return undefined;
    if (openFence !== 0) {
      const tree = fromMarkdown(part.content);
      const node = tree.children[0];
      if (tree.children.length !== 1 || node?.type !== "code" || node.lang?.toLowerCase() === "mermaid") return undefined;
      return { text: node.value, language: node.lang?.match(/^\S+/)?.[0] };
    }
    const newline = part.content.indexOf("\n");
    const openingLine = newline < 0 ? part.content : part.content.slice(0, newline);
    const language = /^ {0,3}(?:`{3,}|~{3,})(.*)/.exec(openingLine)?.[1].trim();
    const text = newline < 0 ? "" : part.content.slice(newline + 1).replace(/\n$/, "");
    return { text, language };
  }, [part, openFence]);
  const visualization = useMemo(() => prepareOrdinaryVisualizationMarkdown(
    fence ? part.content : normalizeMarkdownSource(part.content), {
      original: part.content, enabled: Boolean(renderInlineVisualizations) && !fence,
      isStreaming: streamingTail, partStart: part.start,
    }), [part.content, part.start, fence, renderInlineVisualizations, streamingTail]);
  const renderContext = useMemo(() => ({ resolvedTheme: resolved, scopeId, headingId, streamingTail,
    source: visualization.content, allowWideBlocks }), [resolved, scopeId, headingId, streamingTail, visualization.content, allowWideBlocks]);
  const piecePlugins = useMemo<MarkdownRemarkPlugins>(() => visualization.references.size
    ? [...plugins, [remarkOrdinaryVisualizations, visualization.references]] : plugins,
  [plugins, visualization.references]);
  headingId.reset();
  if (fence) {
    return <CodeBlockFrame text={fence.text} language={fence.language}>
      <CodeThemeHighlighter language={fence.language ?? "text"}
        resolvedTheme={resolved} isStreaming={streamingTail || openFence === 0}>{fence.text}</CodeThemeHighlighter>
    </CodeBlockFrame>;
  }
  return <MarkdownRenderContext.Provider value={renderContext}>
    <OrdinaryVisualizationScope references={visualization.references} renderer={renderInlineVisualizations}
      owner={{ displayThreadId: resources.conversationId, turnId: resources.turnId, sourceThreadId: resources.sourceThreadId }}
      isStreaming={streamingTail} allowInteractions={allowVisualizationInteractions}>
      <StableMarkdown content={visualization.content} components={markdownComponents} plugins={piecePlugins}
        visualizationReferences={visualization.references} />
    </OrdinaryVisualizationScope>
  </MarkdownRenderContext.Provider>;
});

function StreamingMarkdownView({ content, isStreaming, citations, workspaceRoot, documentDirectory, conversationId, turnId, sourceThreadId,
  renderInlineVisualizations, allowVisualizationInteractions, knownFilePaths, fileOwner, openFileLinksInSidePanel, allowWideBlocks = false }: Props) {
  content = withoutCodeCommentDirectives(content);
  const resolved = useResolvedTheme();
  const rawId = useId();
  const scopeId = useMemo(() => `md-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`, [rawId]);
  const partition = useRef(new StreamingMarkdownPartition());
  const initiallySettled = useRef(!isStreaming);
  const view = useMemo(() => initiallySettled.current
    ? { parts: [], tail: { start: 0, content }, openFence: -1, wholeDocument: true }
    : partition.current.push(content), [content]);
  // Large semantic blocks remain whole; defer their parsing so input and
  // process updates can paint first. Settlement always consumes exact text.
  const deferredTail = useDeferredValue(view.tail);
  const tail = isStreaming && view.tail.content.length > 8192 ? deferredTail : view.tail;
  const pathsKey = JSON.stringify(knownFilePaths);
  const resources = useMemo(() => ({ workspaceRoot, documentDirectory, conversationId, turnId, sourceThreadId, fileOwner, openFileLinksInSidePanel,
    knownFilePaths: pathsKey ? JSON.parse(pathsKey) : undefined }), [workspaceRoot, documentDirectory, conversationId, turnId, sourceThreadId, fileOwner, openFileLinksInSidePanel, pathsKey]);
  const boundCitationIndexes = useMemo(() => new Set(
    (citations ?? []).flatMap((citation, index) => citation.source || citation.url ? [index + 1] : []),
  ), [citations]);
  const plugins = useMemo<MarkdownRemarkPlugins>(() => {
    const fileRefs: MarkdownRemarkPlugins[number] = [linkifyBareFileReferences, resources];
    return boundCitationIndexes.size
      ? [...remarkPlugins, fileRefs, [removeCitationMarkers, boundCitationIndexes]]
      : [...remarkPlugins, fileRefs];
  }, [boundCitationIndexes, resources]);
  // Completed blocks and the mutable tail share one keyed child list. Moving
  // a finished block under another component remounted its measured DOM.
  const committed = useMemo(() => view.wholeDocument ? [] : view.parts.map(part =>
    <MarkdownPiece key={part.start} part={part} scopeId={scopeId} resolved={resolved} plugins={plugins}
      renderInlineVisualizations={renderInlineVisualizations} allowVisualizationInteractions={allowVisualizationInteractions} allowWideBlocks={allowWideBlocks} />),
  [view.wholeDocument, view.parts, view.parts.length, scopeId, resolved, plugins, renderInlineVisualizations, allowVisualizationInteractions, allowWideBlocks]);
  return <MarkdownResourceContext.Provider value={resources}><div id={scopeId} className="md-body">
    {[...committed, tail.content.trim() && <MarkdownPiece key={tail.start} part={tail} openFence={isStreaming ? view.openFence : -1}
      streamingTail={Boolean(isStreaming)} scopeId={scopeId} resolved={resolved} plugins={plugins}
      renderInlineVisualizations={renderInlineVisualizations} allowVisualizationInteractions={allowVisualizationInteractions} allowWideBlocks={allowWideBlocks} />]}
  </div></MarkdownResourceContext.Provider>;
}

MarkdownRenderer.displayName = "MarkdownRenderer";
