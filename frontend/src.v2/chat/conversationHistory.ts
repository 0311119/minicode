import { ApiError, apiBase, authHeaders, errorMessageFromResponseText, fetchWithTimeout } from "../protocol/api";
import type { ConversationRecordPayload } from "../protocol/conversation-types";
import type { ChatMessage, ContentBlock, ConversationHistoryPage } from "../stores/types";
import { hydrateMessages, normalizeContentBlocks } from "./transcriptHydration";

export interface ConversationHistoryOwner {
  id: string;
  sessionId: string;
  messages: ChatMessage[];
  historyPage?: ConversationHistoryPage;
  messageCount?: number;
}

async function readHistory(url: URL, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const response = await fetchWithTimeout(url, { headers: authHeaders(), signal });
  if (!response.ok) throw new ApiError(response.status, errorMessageFromResponseText(await response.text(), response.statusText));
  const data = await response.json();
  signal?.throwIfAborted();
  return data;
}

/** Read the captured owner's complete history without changing its live reader. */
export async function loadCompleteConversationMessages(
  owner: ConversationHistoryOwner,
  options?: { signal?: AbortSignal },
): Promise<ChatMessage[]> {
  const { id, sessionId, messageCount } = owner;
  const signal = options?.signal;
  signal?.throwIfAborted();
  const historyPage = owner.historyPage;
  let messages = [...owner.messages];
  let before = historyPage?.hasMore ? historyPage.beforeMessageId : "";
  const readPage = async (cursor: string) => {
    const url = new URL(`${apiBase()}/api/conversations/${encodeURIComponent(id)}/messages`);
    url.searchParams.set("session_id", sessionId);
    url.searchParams.set("before_message_id", cursor);
    url.searchParams.set("limit", "200");
    return await readHistory(url, signal) as Required<Pick<ConversationRecordPayload, "transcript" | "transcript_page">>;
  };
  if (!historyPage && (messageCount ?? 0) > messages.length) {
    const page = await readPage("");
    messages = hydrateMessages(page.transcript);
    before = page.transcript_page.has_more ? page.transcript_page.before_message_id : "";
  }
  while (before) {
    const page = await readPage(before);
    messages = [...hydrateMessages(page.transcript), ...messages];
    before = page.transcript_page.has_more ? page.transcript_page.before_message_id : "";
  }
  const complete = await Promise.all(messages.map(async message => {
    let page = message.toolPage;
    if (!page?.remaining) return message;
    const blocks = new Map<number, ContentBlock>();
    const unpositioned: ContentBlock[] = [];
    for (const block of message.blocks ?? []) {
      if (block.transcriptIndex === undefined) unpositioned.push(block);
      else blocks.set(block.transcriptIndex, block);
    }
    while (page.remaining) {
      const url = new URL(`${apiBase()}/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(message.id)}/tools`);
      url.searchParams.set("session_id", sessionId);
      url.searchParams.set("before", String(page.before));
      if (page.revision) url.searchParams.set("revision", page.revision);
      const earlier: { blocks: unknown[]; tool_page: typeof page } = await readHistory(url, signal);
      for (const block of normalizeContentBlocks(earlier.blocks) ?? []) blocks.set(block.transcriptIndex!, block);
      page = earlier.tool_page;
    }
    return { ...message, blocks: [...blocks].sort(([left], [right]) => left - right).map(([, block]) => block).concat(unpositioned), toolPage: page };
  }));
  signal?.throwIfAborted();
  return complete;
}
