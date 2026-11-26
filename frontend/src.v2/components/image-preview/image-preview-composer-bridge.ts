import { getWebSocket } from "../../hooks/useWebSocket";
import { saveBlobFile } from "../../lib/save-blob";
import { pushToast } from "../../overlays/ToastContainer";
import { fetchArtifactOriginal, fetchAttachmentOriginal, uploadAttachment } from "../../protocol/api";
import { useAppStore } from "../../stores";
import type { MessageAttachmentRef } from "../../stores/types";
import { conversationWorkspacePath } from "../../stores/shared-helpers";
import { uploadComposerFiles } from "../../composer/uploads";
import { sendChatMessage } from "../../chat/sendChatMessage";
import { openLocalFilePreview, openArtifactPreview, openWorkspaceFilePreview } from "../../chat/openAttachmentPreview";
import type { ImagePreviewItem } from "./image-preview-state";

export interface ImageCommentEntry {
  id: string;
  x: number;
  y: number;
  text: string;
}

export function formatImageCommentsPrompt(comments: ImageCommentEntry[], extraPrompt = ""): string {
  if (comments.length === 0) return extraPrompt.trim();
  const clampPercent = (value: number) => `${(100 * Math.min(Math.max(value, 0), 1)).toFixed(1)}%`;
  const lines = comments.map(
    (comment, index) => `${index + 1}. (x: ${clampPercent(comment.x)}, y: ${clampPercent(comment.y)}) ${comment.text.trim()}`,
  );
  const trimmedExtra = extraPrompt.trim();
  if (trimmedExtra) {
    lines.push("", trimmedExtra);
  }
  return lines.join("\n");
}

export function suggestedImageFilename(item: Pick<ImagePreviewItem, "downloadFilename" | "alt" | "title" | "src">): string {
  const raw = (item.downloadFilename || item.title || item.alt || "image").trim();
  if (/\.(?:png|jpe?g|webp|gif|bmp|svg|ico|tiff?|avif)$/i.test(raw)) return raw;
  const extMatch = item.src && !item.src.startsWith("data:")
    ? item.src.split(/[?#]/, 1)[0].match(/\.([a-z0-9]{2,5})$/i)?.[1]
    : undefined;
  return `${raw || "image"}.${extMatch || "png"}`;
}

export type ImageDownloadOutcome = "saved" | "cancelled" | "failed";

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const trimmed = dataUrl.trim();
  const match = /^data:([^;,]+)?((?:;[^;,=]+=[^;,]*)*)(;base64)?,(.*)$/is.exec(trimmed);
  if (!match) return null;
  const mimeType = (match[1] || "application/octet-stream").trim();
  const isBase64 = Boolean(match[3]);
  const rawPayload = match[4] ?? "";
  try {
    if (isBase64) {
      const normalized = rawPayload.replace(/\s+/g, "");
      const binary = atob(normalized);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      return new Blob([bytes], { type: mimeType });
    }
    const decoded = decodeURIComponent(rawPayload);
    return new Blob([new TextEncoder().encode(decoded)], { type: mimeType });
  } catch {
    return null;
  }
}

export async function fetchPreviewImageBlob(src: string): Promise<Blob | null> {
  const trimmed = src.trim();
  if (!trimmed) return null;
  try {
    const response = await fetch(trimmed);
    if (response.ok) return await response.blob();
    return null;
  } catch (error) {
    if (/^data:/i.test(trimmed)) {
      const parsed = dataUrlToBlob(trimmed);
      if (parsed) return parsed;
    }
    throw error;
  }
}

function extractArtifactIdFromItem(item: Pick<ImagePreviewItem, "artifactId" | "src">): string {
  const explicit = item.artifactId?.trim();
  if (explicit) return explicit;
  if (!item.src) return "";
  try {
    const parsed = new URL(item.src, "http://localhost");
    return parsed.searchParams.get("artifact_id")?.trim() || "";
  } catch {
    return "";
  }
}

export async function fetchPreviewImageBlobForItem(
  item: ImagePreviewItem,
  context?: { sessionId?: string; conversationId?: string },
): Promise<Blob | null> {
  if (item.src) {
    try {
      const direct = await fetchPreviewImageBlob(item.src);
      if (direct) return direct;
    } catch {
      // Fall through to authenticated owner/session/artifact refresh when available.
    }
  }
  const artifactId = extractArtifactIdFromItem(item);
  const sessionId = (context?.sessionId ?? getWebSocket()?.sessionId ?? "").trim();
  const conversationId = (
    context?.conversationId
    ?? item.conversationId
    ?? useAppStore.getState().conversationId
    ?? ""
  ).trim();
  if (!sessionId || !conversationId || !artifactId) return null;
  try {
    return item.source === "artifact"
      ? await fetchArtifactOriginal(sessionId, conversationId, artifactId)
      : await fetchAttachmentOriginal(sessionId, conversationId, artifactId);
  } catch {
    return null;
  }
}

export async function downloadImageItem(item: ImagePreviewItem): Promise<ImageDownloadOutcome> {
  if (item.onDownload) {
    try {
      const customResult = await item.onDownload();
      return (customResult as unknown) === false ? "cancelled" : "saved";
    } catch (error) {
      console.warn("Failed to download image", error);
      pushToast("无法下载图片", "error", 3200);
      return "failed";
    }
  }
  try {
    const blob = await fetchPreviewImageBlobForItem(item);
    if (!blob) {
      pushToast("无法下载图片", "error", 3200);
      return "failed";
    }
    const saved = await saveBlobFile(blob, suggestedImageFilename(item));
    return saved ? "saved" : "cancelled";
  } catch (error) {
    console.warn("Failed to download image", error);
    pushToast("无法下载图片", "error", 3200);
    return "failed";
  }
}

export function openPreviewItemInSidePanel(item: ImagePreviewItem): boolean {
  const state = useAppStore.getState();
  const conversationId = item.conversationId ?? state.conversationId ?? undefined;
  if (item.filePath) {
    const ok = openWorkspaceFilePreview({
      path: item.filePath,
      name: item.title || item.alt,
      conversationId,
      workspaceRoot: item.workspaceRoot,
      isPreview: true,
    });
    if (ok) {
      if (!useAppStore.getState().rightPanelOpen) state.toggleRightPanel();
      return true;
    }
  }
  if (item.artifactId && item.source === "artifact" && conversationId) {
    const ok = openArtifactPreview({
      artifactId: item.artifactId,
      name: item.title || item.alt,
      summary: item.alt,
      mediaType: item.mediaType || "image/png",
      kind: "image",
      conversationId,
    });
    if (ok) {
      if (!useAppStore.getState().rightPanelOpen) state.toggleRightPanel();
      return true;
    }
  }
  if (item.src) {
    const ok = openLocalFilePreview({
      id: item.artifactId || item.attachmentId || item.id,
      name: suggestedImageFilename(item),
      mediaType: item.mediaType || "image/png",
      kind: "image",
      url: item.src,
      conversationId,
    });
    if (ok) {
      if (!useAppStore.getState().rightPanelOpen) state.toggleRightPanel();
      return true;
    }
  }
  return false;
}

export function attachAnnotatedPngToComposer(
  blob: Blob,
  item: Pick<ImagePreviewItem, "downloadFilename" | "alt" | "title" | "src" | "conversationId">,
  promptText = "",
): boolean {
  const base = suggestedImageFilename(item).replace(/\.[^.]+$/, "") || "image";
  const filename = `${base}-markup.png`;
  const file = new File([blob], filename, { type: "image/png" });
  const state = useAppStore.getState();
  const targetSideChat = item.conversationId && state.sideChats[item.conversationId]
    ? item.conversationId
    : undefined;
  uploadComposerFiles([file], targetSideChat);
  if (promptText.trim()) {
    const existing = state.draft.trim();
    const combined = existing ? `${existing}\n\n${promptText.trim()}` : promptText.trim();
    state.setDraft(combined);
  }
  pushToast("标注图片已添加到输入框。", "success", 2400);
  return true;
}

export async function submitImageCommentsToConversation(
  item: ImagePreviewItem,
  comments: ImageCommentEntry[],
): Promise<{ ok: boolean; sentImmediately: boolean }> {
  if (comments.length === 0) return { ok: false, sentImmediately: false };
  const prompt = formatImageCommentsPrompt(comments);
  const state = useAppStore.getState();
  const ws = getWebSocket();
  const sessionId = ws?.sessionId?.trim() || "";
  const conversationId = item.conversationId || state.conversationId || "";
  const workspaceRoot = conversationWorkspacePath(
    state.conversations.find((itemConv) => itemConv.id === conversationId),
  ) || item.workspaceRoot || state.workingDirectory;

  const requiresSourceImage = Boolean(item.src?.trim() || item.artifactId?.trim() || item.attachmentId?.trim());
  const sourceBlob = requiresSourceImage
    ? await fetchPreviewImageBlobForItem(item, { sessionId, conversationId })
    : null;
  const resolvedMime = sourceBlob?.type || (item.mediaType?.startsWith("image/") ? item.mediaType : "");
  const validImageBlob = sourceBlob && resolvedMime.startsWith("image/") ? sourceBlob : null;
  if (requiresSourceImage && !validImageBlob) {
    pushToast("无法获取原图，评论未发送，请重试。", "error", 3600);
    return { ok: false, sentImmediately: false };
  }

  const fallbackToComposer = () => {
    if (validImageBlob) {
      const file = new File([validImageBlob], suggestedImageFilename(item), { type: resolvedMime || validImageBlob.type });
      uploadComposerFiles([file]);
    }
    const latest = useAppStore.getState();
    const existing = latest.draft.trim();
    latest.setDraft(existing ? `${existing}\n\n${prompt}` : prompt);
    pushToast("评论已填入输入框。", "info", 2400);
    return { ok: true, sentImmediately: false };
  };

  if (!ws || !sessionId || !state.isConnected || !conversationId) {
    return fallbackToComposer();
  }

  try {
    const transportAttachments: Record<string, unknown>[] = [];
    const attachmentRefs: MessageAttachmentRef[] = [];
    if (validImageBlob) {
      const filename = suggestedImageFilename(item);
      const file = new File([validImageBlob], filename, { type: resolvedMime || validImageBlob.type });
      const uploaded = await uploadAttachment(sessionId, conversationId, file, { workspaceRoot });
      const record = uploaded.attachment ?? {};
      const artifactId = String(record.artifact_id || "").trim();
      transportAttachments.push(record);
      attachmentRefs.push({
        id: item.attachmentId || item.id,
        name: filename,
        kind: "image",
        mediaType: resolvedMime || validImageBlob.type,
        sizeBytes: file.size,
        artifactId: artifactId || undefined,
      });
    }
    const ok = await sendChatMessage({
      transport: ws,
      displayContent: prompt,
      backendContent: prompt,
      attachments: transportAttachments,
      attachmentRefs,
      conversationId,
      allowWhileStreaming: true,
      busyBehavior: "queue",
      awaitAdmission: true,
    });
    if (!ok) {
      pushToast("发送图片评论失败。", "error", 3200);
      return { ok: false, sentImmediately: false };
    }
    return { ok: true, sentImmediately: true };
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "发送图片评论失败。", "error", 3200);
    return { ok: false, sentImmediately: false };
  }
}
