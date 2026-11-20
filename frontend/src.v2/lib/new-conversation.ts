import type { AppStore, ConversationDraftOptions } from "../stores/types";
import { projectExecutionRoot, projectOwnsConversation } from "./project-registry";

export const currentNewConversationOptions = (state: AppStore): ConversationDraftOptions => {
  const draft = state.activeConversationDraftId ? state.conversationDrafts[state.activeConversationDraftId] : undefined;
  const conversation = state.conversations.find(item => item.id === state.conversationId);
  const project = conversation && state.recentWorkspaces.find(item => projectOwnsConversation(item, conversation));
  const workspaceRoot = draft ? draft.bindWorkspace ? draft.workspaceRoot : ""
    : conversation ? project ? projectExecutionRoot(project) : conversation.worktreePath || conversation.workspaceRoot || ""
      : state.workingDirectory;
  return { appMode: "cowork", bindWorkspace: Boolean(workspaceRoot), workspaceRoot };
};
