import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import { copyFolderOfChat, placeInFolder, withFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { Person } from '@/shared/types/accounts';
import type { ChatSetup } from '@/shared/types/chatPage';
import { MEMORY_UPKEEP_ROLE } from '@/shared/types/enduringAgent';
import type { MeetingPlan } from '@/shared/types/meeting';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { savedLevel } from '../approvalSetting';
import { saveConversationFile } from '../conversationFiles';
import { persistConversationSummary } from '../conversationSummaryStore';
import type { SharedState } from '../types';
import { prepareSetup } from './prepareSetup';
import { MAIN_ROLE, memoryAgentOf } from './setupOfChat';
import { ChatSetupError } from './types';

export function emptyChat(conversationId: string, title: string): SharedState {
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

/** The meeting itself begins when its first message is delivered. */
const newRoom = (plan: MeetingPlan): NonNullable<SharedState['meetingRoom']> => {
  if (plan.participants.some(({ personaId, behaviorSlotKey }) => personaId && behaviorSlotKey === MEMORY_UPKEEP_ROLE)) {
    throw new ChatSetupError('Unknown ability of this agent.', 400);
  }
  return {
    heardUpTo: -1, plan, ...(plan.participants.some(({ personaId }) => personaId) ? { withMemory: true } : {}),
  };
};

async function saveNewChat(conversationId: string, chat: SharedState): Promise<void> {
  await saveConversationFile(conversationId, chat);
  await persistConversationSummary(conversationId, chat);
}

/** Makes the chat its first message belongs to. Without a folder in its setup it works in none. */
export async function createChat(conversationId: string, setup: ChatSetup, firstText: string, { author, begunBy }: Pick<SharedState, 'author' | 'begunBy'> = {}): Promise<void> {
  const firstWordsTitle = buildConversationTitle(firstText);
  const empty = emptyChat(conversationId, firstWordsTitle);
  const chat: SharedState = { ...empty, firstWordsTitle, ...(author ? { author } : {}), ...(begunBy ? { begunBy } : {}), ...setup.meeting
    ? { source: 'meeting', meetingRoom: newRoom(setup.meeting), ...savedLevel(setup.level, {}) }
    : { source: 'chat', ...(setup.isTry ? { isTry: true } : {}), ...await prepareSetup(conversationId, empty, setup, { followsAgent: setup.isTry }) } };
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
  await copyFolderOfChat(parent, conversationId);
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
