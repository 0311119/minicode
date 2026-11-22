import { getWebSocket } from "../../hooks/useWebSocket";
import { saveBlobFile } from "../../lib/save-blob";
import { pushToast } from "../../overlays/ToastContainer";
import { uploadAttachment } from "../../protocol/api";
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

export async function fetchPreviewImageBlob(src: string): Promise<Blob | null> {
  if (!src) return null;
  const response = await fetch(src);
  if (!response.ok) return null;
  return await response.blob();
}

export async function downloadImageItem(item: ImagePreviewItem): Promise<boolean> {
  if (item.onDownload) {
    await item.onDownload();
    return true;
  }
  try {
    const blob = await fetchPreviewImageBlob(item.src);
    if (!blob) return false;
    return await saveBlobFile(blob, suggestedImageFilename(item));
  } catch (error) {
    console.warn("Failed to download image", error);
    return false;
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

  const fallbackToComposer = async () => {
    try {
      const blob = await fetchPreviewImageBlob(item.src);
      if (blob && blob.type.startsWith("image/")) {
        const file = new File([blob], suggestedImageFilename(item), { type: blob.type });
        uploadComposerFiles([file]);
      }
    } catch {
      // Keep prompt even if source image cannot be fetched.
    }
    const latest = useAppStore.getState();
    const existing = latest.draft.trim();
    latest.setDraft(existing ? `${existing}\n\n${prompt}` : prompt);
    pushToast("评论已填入输入框。", "info", 2400);
    return { ok: true, sentImmediately: false };
  };

  if (!ws || !sessionId || !state.isConnected || !conversationId) {
    return await fallbackToComposer();
  }

  try {
    const transportAttachments: Record<string, unknown>[] = [];
    const attachmentRefs: MessageAttachmentRef[] = [];
    const blob = await fetchPreviewImageBlob(item.src);
    if (blob && blob.type.startsWith("image/")) {
      const filename = suggestedImageFilename(item);
      const file = new File([blob], filename, { type: blob.type });
      const uploaded = await uploadAttachment(sessionId, conversationId, file, { workspaceRoot });
      const record = uploaded.attachment ?? {};
      const artifactId = String(record.artifact_id || "").trim();
      transportAttachments.push(record);
      attachmentRefs.push({
        id: item.attachmentId || item.id,
        name: filename,
        kind: "image",
        mediaType: blob.type,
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
      return await fallbackToComposer();
    }
    return { ok: true, sentImmediately: true };
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "发送图片评论失败。", "error", 3200);
    return await fallbackToComposer();
  }
}
