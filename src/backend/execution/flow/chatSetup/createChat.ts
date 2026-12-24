import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import { placeInFolder, withFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatSetup } from '@/shared/types/chatPage';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { saveConversationFile } from '../conversationFiles';
import { persistConversationSummary } from '../conversationSummaryStore';
import type { SharedState } from '../types';
import { prepareSetup } from './prepareSetup';
import { MAIN_ROLE, memoryAgentOf } from './setupOfChat';

function emptyChat(conversationId: string, title: string): SharedState {
  const now = Date.now();
  return {
    conversationId,
    title,
    flowId: '',
    trackingInfo: { executionId: `exec-${conversationId}-${now}`, startTime: now, nodeExecutionTracker: [] },
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

async function saveNewChat(conversationId: string, chat: SharedState): Promise<void> {
  await saveConversationFile(conversationId, chat);
  await persistConversationSummary(conversationId, chat);
}

/** Makes the chat its first message belongs to. Without a folder in its setup it works in none. */
export async function createChat(conversationId: string, setup: ChatSetup, firstText: string): Promise<void> {
  const firstWordsTitle = buildConversationTitle(firstText);
  const empty = emptyChat(conversationId, firstWordsTitle);
  const chat: SharedState = { ...empty, firstWordsTitle, source: 'chat', ...await prepareSetup(conversationId, empty, setup) };
  const folder = setup.folder ? await placeInFolder(setup.folder.path) : null;
  await withFolderOfChat(conversationId, folder, () => saveNewChat(conversationId, chat));
}

/**
 * Makes a chat beside the one of an agent with memory. Work that the agent hands out belongs there: it gets the AI and
 * the apps of the agent, and none of its memories.
 */
export async function createChatBeside(of: SharedState, conversationId: string, title: string): Promise<void> {
  const parent = of.conversationId!;
  const { revision: { flowSnapshot } } = await resolveEffectiveBehaviorRevision(
    memoryAgentOf(of)!, of.personaBehaviorSlotKey ?? MAIN_ROLE);
  await saveNewChat(conversationId, {
    ...emptyChat(conversationId, title),
    flowId: flowSnapshot.id,
    flowSnapshot,
    source: 'subflow',
    parentRunId: parent,
    parentConversationId: parent,
    rootConversationId: of.rootConversationId ?? parent,
    ...(of.requireApproval ? { requireApproval: of.requireApproval } : {}),
  });
}
