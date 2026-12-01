import React from "react";
import { createRoot } from "react-dom/client";
import { Composer } from "@queue-product/composer/Composer";
import { ToastContainer } from "@queue-product/overlays/ToastContainer";
import { useAppStore, waitComposerDraftRecovery } from "@queue-product/stores";
import { composerDraftOf, composerWorkspaceKey, emptyComposerDraft, flushComposerDrafts } from "@queue-product/stores/composer-drafts";
import { emptyConversationWorkbenchState } from "@queue-product/stores/ui-slice";
import { parseComposerMarkdown, richDocumentState } from "@queue-product/composer/rich-composer-document";
import { registerWebSocketSender, resolveClientCommandResult } from "@queue-product/protocol/ws-outbox";
import { applyUserMessageQueueUpdate } from "@queue-product/chat/sessionEvents";
import { getDiffCommentScope, readDiffCommentState, setDiffComments } from "@queue-product/lib/diff-comment-storage";
import type { ChatMessage, ComposerQuote } from "@queue-product/stores/types";
import type { ClientCommand, CommandResultEvent } from "@queue-product/protocol/events";
import type { DiffComment } from "@queue-product/lib/diff-comments";
import "@queue-product/styles/tokens.css";
import "@queue-product/reset.css";
import "@queue-product/styles/components.css";
import "@queue-product/styles/shared-controls.css";
import "@queue-product/styles/animations.css";
import "@queue-product/styles/utilities.css";
import "@queue-product/styles/z-index.css";
import "@queue-product/composer/composer.css";
import "@queue-product/styles/ui-polish.css";

const scenarios = ["Q4", "Q5", "Q6-same", "Q6-other"];
const scenario = new URL(location.href).searchParams.get("scenario")!;
if (!scenarios.includes(scenario)) throw new Error("Unreviewed scenario: " + scenario);
const A = "queue-remaining-a", B = "queue-remaining-b";
const rootA = "/queue-remaining-fixture/a", rootB = "/queue-remaining-fixture/b";
const hiddenRoot = "/queue-remaining-fixture/hidden", hiddenKey = composerWorkspaceKey(hiddenRoot);
const commands: ClientCommand[] = [], frames: unknown[] = [], boundaryErrors: string[] = [], fixtureOperations: unknown[] = [];
const results: Array<{ clientCommandId: string; command: string; resolved: boolean; kind: string; frame: unknown }> = [];
let held: ClientCommand[] = [], holdAdd = false, teardownMode = false, stateRevision = 0;
let originalIdentity: ChatMessage | undefined, wrapperIdentity: unknown;
let checkpoint: ReturnType<typeof composerDraftOf> | undefined, checkpointOwner: string | null | undefined;
const copy = <T,>(value: T): T => structuredClone(value);
const boundaryError = (message: string): never => { boundaryErrors.push(message); throw new Error(message); };
const operation = (name: string, data: unknown = null) => fixtureOperations.push({ name, data: copy(data), at: performance.now() });
const comment = (text: string, path = "fixture.ts"): DiffComment => ({
  type: "comment", position: { path, side: "right", line: 1, start_line: 1 }, content: [{ content_type: "text", text }],
});
const backupComments = [comment("BACKUP_UNSENT_COMMENT")];
const otherComments = [comment("B_PROTECTED_COMMENT", "b.ts")];
const fileDraft = (text: string, name: string, owner: string | undefined, workspaceRoot: string, uploading = false) => {
  const richDraft = richDocumentState(parseComposerMarkdown(text));
  const localFile = new File([name + " protected bytes"], name + ".txt", { type: "text/plain", lastModified: 17 });
  return { ...emptyComposerDraft(), draft: richDraft.markdown, richDraft,
    attachments: [{ id: name, name: localFile.name, type: localFile.type, size: localFile.size, localFile,
      status: uploading ? "uploading" as const : "ready" as const,
      ...(uploading ? {} : { artifactId: name + "-artifact" }), conversationId: owner, workspaceRoot }],
    quotedMessage: { id: name + "-quote", role: "assistant" as const, content: name + " protected quote" } };
};
const backup = fileDraft("**BACKUP_UNSENT_DRAFT**", "backup-file", A, rootA, scenario === "Q5");
const otherDraft = fileDraft("**B_PROTECTED_DRAFT**", "b-file", B, rootB);
const hiddenDraft = fileDraft("**HIDDEN_PROTECTED_DRAFT**", "hidden-file", undefined, hiddenRoot);
const target: ChatMessage = { id: "queue-user-target", role: "user", content: "ORIGINAL_QUEUED_MESSAGE",
  backendContent: "ORIGINAL_SERIALIZED_QUEUE_MESSAGE", artifacts: [], timestamp: 2,
  queueState: "queued", queueMessageId: "queue-answer-target", queuePosition: 2,
  attachmentRefs: [], contextRefs: [], quotedMessage: null };
let queue: ChatMessage[] = [
  { id: "queue-user-before", role: "user", content: "BEFORE_SENTINEL", artifacts: [], timestamp: 1,
    queueState: "queued", queueMessageId: "queue-answer-before", queuePosition: 1 },
  target,
  { id: "queue-user-after", role: "user", content: "AFTER_SENTINEL", artifacts: [], timestamp: 3,
    queueState: "queued", queueMessageId: "queue-answer-after", queuePosition: 3 },
];

function queueCommands() { return commands.filter(command => command.type.startsWith("user_message.queue.")); }
function publishQueue() {
  for (const [index, message] of queue.entries()) {
    const frame = { type: "user_message.queue.updated", status: "queued", conversation_id: A,
      message_id: message.queueMessageId!, user_message_id: message.id, position: index + 1,
      input: { content: message.backendContent ?? message.content, display_content: message.content,
        attachments: [], context_refs: message.contextRefs ?? [], quoted_message: message.quotedMessage ?? null } };
    frames.push(copy(frame)); applyUserMessageQueueUpdate(frame as any);
  }
}
function result(command: ClientCommand, data: Record<string, unknown>, kind = "acceptance", level = "success", message = "") {
  const id = String(command.client_command_id || "");
  if (!id || results.some(record => record.clientCommandId === id)) boundaryError("Missing or duplicate queue result identity");
  const frame = { type: "command.result", command: command.type, client_command_id: id,
    level, message, data: { conversation_id: A, ...data } } as CommandResultEvent;
  const resolved = resolveClientCommandResult(frame);
  results.push({ clientCommandId: id, command: command.type, kind, resolved, frame: copy(frame) });
  frames.push({ frame: copy(frame), resolved, kind });
  if (!resolved) boundaryError("Queue result did not settle its owning public waiter: " + command.type);
}
function execute(command: ClientCommand) {
  if (teardownMode) { result(command, { queued: false }, "teardown", "error", "OWNED_AUDIT_TEARDOWN_REJECTION"); return; }
  if (command.type === "user_message.queue.cancel") {
    if (!queue.some(message => message.queueMessageId === command.message_id)) boundaryError("Fixture cancel target absent");
    queue = queue.filter(message => message.queueMessageId !== command.message_id);
    const frame = { type: "user_message.queue.updated", status: "cancelled", conversation_id: A,
      message_id: command.message_id, user_message_id: command.user_message_id };
    frames.push(copy(frame)); applyUserMessageQueueUpdate(frame as any); result(command, { cancelled: true });
  } else if (command.type === "user_message.queue.add") {
    if (queue.some(message => message.queueMessageId === command.message_id)) boundaryError("Duplicate fixture queue message");
    queue.push({ ...target, id: command.user_message_id, queueMessageId: command.message_id,
      content: command.display_content ?? command.content, backendContent: command.content,
      contextRefs: command.context_refs, quotedMessage: command.quoted_message });
    publishQueue(); result(command, { queued: true, message_id: command.message_id,
      assistant_message_id: command.message_id, user_message_id: command.user_message_id });
  } else if (command.type === "user_message.queue.reorder") {
    if (JSON.stringify([...command.message_ids].sort()) !== JSON.stringify(queue.map(message => message.queueMessageId).sort())) {
      boundaryError("Fixture reorder changed queue membership");
    }
    queue = command.message_ids.map(id => queue.find(message => message.queueMessageId === id)!);
    publishQueue(); result(command, { reordered: true });
  } else boundaryError("Unexpected fixture executable command: " + command.type);
}
registerWebSocketSender(command => {
  commands.push(copy(command));
  const initializationBudgets: Record<string, number> = { "session.usage.inspect": 3, "commands.list": 1, "skills.list": 1 };
  if (command.type in initializationBudgets) {
    if (command.client_command_id) boundaryError("Unexpected awaited initialization command");
    if (commands.filter(item => item.type === command.type).length > initializationBudgets[command.type]) boundaryError("Initialization command budget exceeded");
    return true;
  }
  const expected = ["user_message.queue.cancel", "user_message.queue.add", "user_message.queue.reorder"];
  const owned = queueCommands();
  if (owned.length > 3 || command.type !== expected[owned.length - 1]) boundaryError("Forbidden queue command or command order: " + command.type);
  if (!("conversation_id" in command) || command.conversation_id !== A) boundaryError("Queue command owner changed");
  if (!command.client_command_id || commands.filter(item => item.client_command_id === command.client_command_id).length !== 1) boundaryError("Missing or repeated queue client command ID");
  if (command.type === "user_message.queue.cancel" || command.type === "user_message.queue.add") {
    if (command.message_id !== target.queueMessageId || command.user_message_id !== target.id) boundaryError("Original queue identities changed");
  }
  if (command.type === "user_message.queue.add") {
    if (command.content !== target.backendContent || command.display_content !== target.content
      || JSON.stringify(command.attachments) !== "[]" || JSON.stringify(command.context_refs) !== "[]" || command.quoted_message !== null) {
      boundaryError("Restore payload changed the original queue message");
    }
    if (!holdAdd) boundaryError("Restore add escaped its declared hold");
    held.push(command); if (held.length !== 1) boundaryError("More than one held restore add");
  } else queueMicrotask(() => execute(command));
  return true;
});

await waitComposerDraftRecovery();
useAppStore.setState({ ...emptyComposerDraft(), ...backup, conversationId: A, workingDirectory: rootA,
  activeConversationDraftId: null, conversationDrafts: {}, homeConversationDraftIds: {},
  conversationWorkbenchStates: { [B]: { ...emptyConversationWorkbenchState(), ...otherDraft } },
  workspaceComposerDrafts: { [hiddenKey]: hiddenDraft }, retainedComposerInputs: {},
  composerDraftsReady: true, composerPlainTextMode: false, sendShortcut: "enter", agentMode: "build",
  isStreaming: scenario !== "Q5", isConnected: true, serverReady: true,
  messages: [{ id: "queue-active-answer", role: "assistant", content: "owned fixture working", artifacts: [], timestamp: 0,
    isStreaming: scenario !== "Q5", turnId: "queue-active-turn" }, ...queue],
  conversationMessages: { [B]: [] }, conversationStreaming: { [A]: scenario !== "Q5", [B]: false },
  conversationHydration: {}, conversationRecallTruncations: {}, conversationAgentStates: {},
  pendingConversationSwitchId: null, pendingConversationCreateId: null, pendingApproval: null, approvalQueue: [],
  pendingDiffReview: null, diffReviewQueue: [], pendingAskUser: null, askUserQueue: [],
  runtimeSession: null, runtimeCapabilities: null, currentModel: "queue-fixture", currentProvider: "custom",
  availableModels: [], availableSkills: [], slashCommands: [], modelSelectionMode: "model",
  settingsOpen: false, modelsOpen: false, projectsOpen: false, skillsMarketplaceOpen: false,
  editorTabs: [], activeTabPath: null, activeEditorPath: null, sideChats: {},
  conversations: [{ id: A, title: "Owned queue A", updatedAt: "2026-12-01", workspaceRoot: rootA },
    { id: B, title: "Owned queue B", updatedAt: "2026-12-01", workspaceRoot: rootB }] });
setDiffComments(getDiffCommentScope(A, rootA), backupComments);
setDiffComments(getDiffCommentScope(B, rootB), otherComments);
const unsubscribeRevision = useAppStore.subscribe(() => { stateRevision += 1; });
const renderRoot = createRoot(document.getElementById("root")!);
renderRoot.render(<main style={{ padding: 24, width: 850 }}><h1>Owned queue remaining fixture</h1><Composer minimal /><ToastContainer /></main>);

// Waiting is intentionally synchronous. Blob byte reads occur only after a
// coherent state/UI/command/comment snapshot has already been detached.
const fileIds = new WeakMap<File, string>();
let fileSequence = 0;
function captureState() {
  const capturedFiles = new Map<string, File>();
  const projectDraft = (raw: any): any => {
    if (!raw) return null;
    const draft = composerDraftOf(raw);
    return { ...copy({ ...draft, attachments: [], queuedEdit: undefined, retainedInputEdit: undefined }),
      attachments: draft.attachments.map(attachment => {
        const { localFile, ...metadata } = attachment;
        if (!localFile) return { ...copy(metadata), localFile: null };
        let fileKey = fileIds.get(localFile);
        if (!fileKey) { fileKey = "owned-file-" + (++fileSequence); fileIds.set(localFile, fileKey); }
        capturedFiles.set(fileKey, localFile);
        return { ...copy(metadata), localFile: { fileKey, name: localFile.name, type: localFile.type,
          size: localFile.size, lastModified: localFile.lastModified } };
      }),
      queuedEdit: draft.queuedEdit ? { ...copy({ ...draft.queuedEdit, backup: undefined }), backup: projectDraft(draft.queuedEdit.backup) } : null,
      retainedInputEdit: draft.retainedInputEdit ? { ...copy({ ...draft.retainedInputEdit, backup: undefined }), backup: projectDraft(draft.retainedInputEdit.backup) } : null };
  };
  const state = useAppStore.getState(), live = composerDraftOf(state);
  const ownerA = state.conversationId === A ? live : state.conversationWorkbenchStates[A];
  const ownerB = state.conversationId === B ? live : state.conversationWorkbenchStates[B];
  const stateCopy = { scenario, capturedAt: { performanceMs: performance.now(), iso: new Date().toISOString(), stateRevision },
    owner: state.conversationId, workspaceRoot: state.workingDirectory, isStreaming: state.isStreaming,
    pendingConversationSwitchId: state.pendingConversationSwitchId, live: projectDraft(live), ownerA: projectDraft(ownerA),
    cachedA: projectDraft(state.conversationWorkbenchStates[A]), ownerB: projectDraft(ownerB),
    cachedB: projectDraft(state.conversationWorkbenchStates[B]), hidden: projectDraft(state.workspaceComposerDrafts[hiddenKey]),
    checkpoint: projectDraft(checkpoint), commentsA: copy(readDiffCommentState(getDiffCommentScope(A, rootA))),
    commentsB: copy(readDiffCommentState(getDiffCommentScope(B, rootB))), messagesA: copy(state.getVisibleMessages(A)),
    messagesB: copy(state.getVisibleMessages(B)), queue: copy(queue), commands: copy(commands), frames: copy(frames),
    results: copy(results), fixtureOperations: copy(fixtureOperations), boundaryErrors: [...boundaryErrors], held: held.length,
    unresolvedKnownQueueCommands: queueCommands().filter(command => !results.some(item => item.clientCommandId === command.client_command_id && item.resolved))
      .map(command => ({ clientCommandId: command.client_command_id, command: command.type })),
    identities: { originalStable: Boolean(originalIdentity && ownerA?.queuedEdit?.original === originalIdentity),
      wrapperChanged: Boolean(wrapperIdentity && ownerA?.queuedEdit && ownerA.queuedEdit !== wrapperIdentity),
      checkpointOwnerMatches: Boolean(checkpoint && checkpointOwner === state.conversationId),
      checkpointRichStable: Boolean(checkpoint && live.richDraft === checkpoint.richDraft),
      checkpointAttachmentsStable: Boolean(checkpoint && live.attachments === checkpoint.attachments),
      checkpointQuoteStable: Boolean(checkpoint && live.quotedMessage === checkpoint.quotedMessage),
      hiddenStable: state.workspaceComposerDrafts[hiddenKey] === hiddenDraft,
      otherFileStable: ownerB?.attachments[0]?.localFile === otherDraft.attachments[0].localFile,
      backupFileStable: Boolean(ownerA?.queuedEdit?.backup.attachments[0]?.localFile === backup.attachments[0].localFile
        || ownerA?.attachments[0]?.localFile === backup.attachments[0].localFile) },
    ui: { editor: document.querySelector('[data-composer-input][contenteditable="true"]')?.textContent,
      selection: { text: getSelection()?.toString(), anchor: getSelection()?.anchorOffset, focus: getSelection()?.focusOffset },
      buttons: [...document.querySelectorAll("button")].map(button => ({ label: button.getAttribute("aria-label"),
        text: button.textContent, disabled: button.disabled, busy: button.getAttribute("aria-busy") })),
      toasts: [...document.querySelectorAll('[role="alert"], .toast')].map(element => element.textContent),
      inputEvents: copy((window as any).auditInputEvents ?? []) } };
  return { state: stateCopy, files: capturedFiles };
}
async function snapshot() {
  const captured = captureState();
  const fileEvidence = new Map(await Promise.all([...captured.files].map(async ([key, file]) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [key, { bytes: [...bytes], text: new TextDecoder().decode(bytes),
      sha256: [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("") }] as const;
  })));
  const hydrate = (value: any) => {
    if (!value || typeof value !== "object") return;
    if (typeof value.fileKey === "string") Object.assign(value, fileEvidence.get(value.fileKey));
    else for (const nested of Object.values(value)) hydrate(nested);
  };
  hydrate(captured.state);
  return { ...captured.state, serializedAt: new Date().toISOString() };
}
(window as any).auditQueue = {
  ready: true, owners: { A, B }, roots: { A: rootA, B: rootB },
  peek() { return captureState().state; }, snapshot,
  holdRestoreAdd() {
    if (held.length || holdAdd || queueCommands().length !== 1) boundaryError("Unexpected restore hold request");
    holdAdd = true; operation("hold-restore-add");
  },
  releaseRestoreAdd() {
    if (!holdAdd || held.length !== 1) boundaryError("Release requires exactly one owned held add");
    holdAdd = false; operation("release-restore-add"); execute(held.shift()!);
  },
  captureOriginal() {
    const edit = useAppStore.getState().queuedEdit;
    if (!edit || edit.completed) boundaryError("No active original edit to capture");
    originalIdentity = edit.original; wrapperIdentity = edit; operation("capture-original-identities");
  },
  captureCheckpoint() {
    checkpoint = composerDraftOf(useAppStore.getState()); checkpointOwner = useAppStore.getState().conversationId;
    operation("capture-successor-checkpoint", checkpointOwner);
  },
  switchToB() {
    if (scenario !== "Q4" || held.length !== 1) boundaryError("Undeclared navigation fixture");
    operation("public-applyConversationSwitched", B); useAppStore.getState().applyConversationSwitched({ conversationId: B });
  },
  completeBackupUpload() {
    if (scenario !== "Q5" || held.length !== 1) boundaryError("Undeclared upload-result fixture");
    const patch = { status: "ready" as const, artifactId: "COMPLETED_BACKUP_ARTIFACT", docId: "COMPLETED_BACKUP_DOC",
      attachment: { artifact_id: "COMPLETED_BACKUP_ARTIFACT", doc_id: "COMPLETED_BACKUP_DOC", name: "backup-file.txt", media_type: "text/plain" } };
    operation("public-updateAttachment-upload-complete", patch); useAppStore.getState().updateAttachment("backup-file", patch);
  },
  addSameScopeCommentAndQuote() {
    if (scenario !== "Q6-same" || held.length !== 1) boundaryError("Undeclared same-scope comment fixture");
    operation("public-setDiffComments-and-setQuotedMessage", A);
    setDiffComments(getDiffCommentScope(A, rootA), comments => [...comments, comment("NEW_A_COMMENT", "a-new.ts")]);
    useAppStore.getState().setQuotedMessage({ id: "new-a-quote", role: "assistant", content: "NEW_A_QUOTE" } as ComposerQuote);
  },
  addOtherScopeComment() {
    if (scenario !== "Q6-other" || held.length !== 1) boundaryError("Undeclared other-scope comment fixture");
    operation("public-setDiffComments-other-owner", B);
    setDiffComments(getDiffCommentScope(B, rootB), comments => [...comments, comment("NEW_B_COMMENT", "b-new.ts")]);
  },
  async closeFixture() {
    // A rejection here is recorded as teardown, never semantic acceptance.
    teardownMode = true; holdAdd = false;
    for (const command of held.splice(0)) execute(command);
    await Promise.resolve(); await Promise.resolve();
    renderRoot.unmount(); unsubscribeRevision(); await flushComposerDrafts(); registerWebSocketSender(null);
    const evidence = captureState().state;
    return { held: held.length, unresolvedKnownQueueCommands: evidence.unresolvedKnownQueueCommands,
      boundaryErrors: [...boundaryErrors], teardownResults: results.filter(item => item.kind === "teardown") };
  },
};
