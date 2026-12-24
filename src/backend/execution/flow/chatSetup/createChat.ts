import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import { placeInFolder, withFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatSetup } from '@/shared/types/chatPage';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { saveConversationFile } from '../conversationFiles';
import { persistConversationSummary } from '../conversationSummaryStore';
import type { SharedState } from '../types';
import { prepareSetup } from './prepareSetup';
import { MAIN_ROLE, writeSetupFields } from './setupOfChat';

const emptyChat = (chat: string, title: string): SharedState => {
  const now = Date.now();
  return {
    conversationId: chat,
    title,
    flowId: '',
    trackingInfo: { executionId: `exec-${chat}-${now}`, startTime: now, nodeExecutionTracker: [] },
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
};

async function saveNewChat(chat: string, state: SharedState): Promise<void> {
  await saveConversationFile(chat, state);
  await persistConversationSummary(chat, state);
}

/** Makes the chat its first message belongs to. */
export async function createChat(chat: string, setup: ChatSetup, firstText: string): Promise<void> {
  const firstWordsTitle = buildConversationTitle(firstText);
  const state: SharedState = { ...emptyChat(chat, firstWordsTitle), firstWordsTitle, source: 'chat' };
  writeSetupFields(state, await prepareSetup(chat, state, setup));
  const save = () => saveNewChat(chat, state);
  await (setup.folder ? withFolderOfChat(chat, await placeInFolder(setup.folder.path), save) : save());
}

/**
 * Makes a chat beside the one of an agent with memory. Work that the agent hands out belongs there: it gets the AI and
 * the apps of the agent, and none of its memories.
 */
export async function createChatBeside(of: SharedState, chat: string, title: string): Promise<void> {
  const parent = of.conversationId!;
  const { revision: { flowSnapshot } } = await resolveEffectiveBehaviorRevision(
    of.personaAttribution?.personaId ?? of.personaTargetId!, of.personaBehaviorSlotKey ?? MAIN_ROLE);
  await saveNewChat(chat, {
    ...emptyChat(chat, title),
    flowId: flowSnapshot.id,
    flowSnapshot,
    source: 'subflow',
    parentRunId: parent,
    parentConversationId: parent,
    rootConversationId: of.rootConversationId ?? parent,
    ...(of.requireApproval ? { requireApproval: of.requireApproval } : {}),
  });
}
