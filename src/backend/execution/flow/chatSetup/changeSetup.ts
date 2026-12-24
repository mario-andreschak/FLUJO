import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { getPersonaDeletionTombstone } from '@/backend/services/enduringAgents/store';
import { assertChatCanWorkIn, isSameFolder, setFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { workspaceCacheKey } from '@/utils/workspace';
import { forgetPromptsOfAgent, forgetWorkOfAgent } from '../agentWork';
import { isConversationExecutionLocked, withConversationExecutionLock } from '../conversationExecutionLock';
import { getConversationStates } from '../conversationStateRegistry';
import { executionEventBus } from '../engine/ExecutionEventBus';
import { loadConversationState } from '../loadConversationState';
import { persistConversationAtRest, persistConversationState } from '../persistConversationState';
import type { SharedState } from '../types';
import { newestCopy, prepareSetup, type PrepareOptions } from './prepareSetup';
import { asNextAnswerFinds, memoryAgentOf, setupOfChat, writeSetupFields } from './setupOfChat';
import { ChatSetupError, memoryAgentIsDeleted, type NextSetup } from './types';

const LOOK_AGAIN_MS = 20;

const isAnswering = (conversationId: string, chat: SharedState | undefined): chat is SharedState =>
  chat?.status === 'running' && isConversationExecutionLocked(conversationId);

const waitsForPerson = ({ status }: SharedState): boolean => status === 'awaiting_tool_approval' || status === 'paused_debug';

async function install(conversationId: string, chat: SharedState, { fields, folder }: NextSetup): Promise<void> {
  const { flowId, flowSnapshot } = chat;
  const memory = memoryAgentOf(chat);
  const stays = memory !== undefined && fields.personaTargetId === memory;
  if (!stays && !chat.memoryAgents) {
    if (chat.personaAttribution || chat.personaArchived) chat.memoryAgents = [memory ?? ''];
    else if (fields.personaTargetId && !memory && chat.messages.length > 0) chat.memoryAgents = [null];
  }
  writeSetupFields(chat, stays && chat.personaAttribution ? { ...fields, flowId, flowSnapshot } : fields);
  delete chat.nextSetup;
  if (!stays && (memory !== undefined || chat.flowId !== flowId)) {
    forgetWorkOfAgent(chat);
    delete chat.executionAuthority;
    chat.behaviorRules = [];
    chat.savedBehaviorRules = [];
  } else if (chat.flowSnapshot !== flowSnapshot) forgetPromptsOfAgent(chat);
  if (chat.flowSnapshot !== flowSnapshot || chat.flowId !== flowId) {
    chat.statisticsFlowName = undefined;
    chat.statisticsFlowRevisionId = undefined;
  }
  if (folder !== undefined) await setFolderOfChat(conversationId, folder);
}

async function keepAtRest(conversationId: string, next: NextSetup): Promise<void> {
  const chat = await loadConversationState(conversationId, { throwOnReadError: true });
  if (!chat) throw new ChatSetupError('Conversation not found', 404);
  // Deleting an agent with memory leaves its mark first and then waits for this lock, so it finds what is saved here.
  const { personaTargetId } = next.fields;
  if (personaTargetId && personaTargetId !== memoryAgentOf(chat) && await getPersonaDeletionTombstone(personaTargetId)) {
    throw memoryAgentIsDeleted();
  }
  if (waitsForPerson(chat)) chat.nextSetup = next;
  else await install(conversationId, chat, next);
  await persistConversationAtRest(conversationId, chat);
}

/**
 * An answer that goes on keeps what it started with, so the change is put into its own state and saved with it.
 * Without one the change is made at once. A run that is only just starting holds the lock before it shows itself.
 */
async function keep(conversationId: string, next: NextSetup): Promise<void> {
  const intoTheRun = async (): Promise<boolean> => {
    const chat = getConversationStates().get(conversationId);
    if (!isAnswering(conversationId, chat)) return false;
    chat.nextSetup = next;
    await persistConversationState(`conversations/${conversationId}` as StorageKey, chat);
    return true;
  };
  if (await intoTheRun()) return;
  let isTaken = false;
  const atRest = withConversationExecutionLock(conversationId, async () => {
    if (isTaken) return;
    isTaken = true;
    await keepAtRest(conversationId, next);
  });
  const done = atRest.then(() => true);
  while (!isTaken) {
    if (isAnswering(conversationId, getConversationStates().get(conversationId))) {
      isTaken = true;
      atRest.catch(() => undefined);
      if (await intoTheRun()) return;
      return keep(conversationId, next);
    }
    await Promise.race([done, new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS))]);
  }
  await atRest;
}

const host = globalThis as typeof globalThis & { __flujoSetupChanges?: Map<string, Promise<unknown>> };
const changes = host.__flujoSetupChanges ??= new Map();

/** Changes of one chat come one after the other, so each builds on the one before. */
async function oneByOne<T>(conversationId: string, change: () => Promise<T>): Promise<T> {
  const key = workspaceCacheKey('chat-setup', conversationId);
  const mine = (changes.get(key) ?? Promise.resolve()).then(change, change);
  changes.set(key, mine);
  try {
    return await mine;
  } finally {
    if (changes.get(key) === mine) changes.delete(key);
  }
}

/**
 * Changes who and what answers in a chat, whatever kind it was before. It counts from the next answer; one that goes
 * on keeps what it started with.
 */
export function changeSetupOfChat(
  conversationId: string,
  change: (now: ChatSetup) => ChatSetup,
  options?: PrepareOptions,
): Promise<SharedState> {
  return oneByOne(conversationId, async () => {
    const chat = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!chat || chat.ephemeral) throw new ChatSetupError('Conversation not found', 404);
    if (isExecutionProtectedState(chat)) throw new ChatSetupError('This conversation is managed by its owner.', 409, 'protected');
    const now = await setupOfChat(conversationId, chat);
    const wanted = change(now);
    const staysInFolder = isSameFolder(now.folder, wanted.folder);
    if (!staysInFolder && wanted.folder) await assertChatCanWorkIn(wanted.folder.path);
    const folder = staysInFolder ? chat.nextSetup?.folder : wanted.folder ?? null;
    await keep(conversationId, {
      fields: await prepareSetup(conversationId, asNextAnswerFinds(chat), wanted, options),
      ...(folder === undefined ? {} : { folder }),
    });
    executionEventBus.emit(conversationId, { type: 'setup:changed' });
    return getConversationStates().get(conversationId) ?? chat;
  });
}

/** An answer starts: what was changed since the last one counts now. `memory` is the agent with memory that gives it. */
export async function takeNextSetup(conversationId: string, chat: SharedState, memory: string | undefined): Promise<void> {
  if (chat.nextSetup && chat.nextSetup.fields.personaTargetId === memory) await install(conversationId, chat, chat.nextSetup);
  if (!chat.chosen?.newest) return;
  const copy = await newestCopy(chat);
  const { newest: _taken, ...chosen } = chat.chosen;
  if (Object.keys(chosen).length > 0) chat.chosen = chosen;
  else delete chat.chosen;
  if (!copy || copy === chat.flowSnapshot) return;
  chat.flowSnapshot = copy;
  forgetPromptsOfAgent(chat);
}

async function endWaitingAnswer(conversationId: string, chat: SharedState): Promise<void> {
  if (chat.personaAttribution) {
    const { cancelPersonaFlowDispatch } = await import('@/backend/services/enduringAgents');
    const { personaId, activityId, behaviorRevisionId } = chat.personaAttribution;
    if (activityId && behaviorRevisionId) {
      await cancelPersonaFlowDispatch({
        personaId, activityId, behaviorRevisionId, conversationId, reason: 'Somebody else answers from the next message on.',
      }, { waitForCompletion: true });
    }
    return;
  }
  const { stopConversationRun } = await import('../stopConversationRun');
  await stopConversationRun(conversationId, chat, `setup-${conversationId}`);
}

/**
 * Before a message is given to whoever answers next. An agent with memory gets its messages in another way than
 * everybody else, so a change to or from one waits for the answer that goes on and ends one that waits for the
 * person, as every new message does. All other changes are taken when the next answer starts.
 */
export async function chatForNextMessage(conversationId: string, loaded: SharedState | undefined): Promise<SharedState | undefined> {
  let chat = loaded;
  const staysOnItsWay = (next: SharedState) => next.nextSetup?.fields.personaTargetId === memoryAgentOf(next);
  while (chat?.nextSetup && isAnswering(conversationId, chat) && !staysOnItsWay(chat)) {
    await withConversationExecutionLock(conversationId, async () => undefined);
    chat = await loadConversationState(conversationId);
  }
  if (!chat?.nextSetup || isAnswering(conversationId, chat)) return chat;
  if (waitsForPerson(chat)) {
    if (staysOnItsWay(chat)) return chat;
    await endWaitingAnswer(conversationId, chat);
  }
  return withConversationExecutionLock(conversationId, async () => {
    const latest = await loadConversationState(conversationId);
    if (!latest?.nextSetup) return latest;
    if (waitsForPerson(latest)) latest.status = 'completed';
    await install(conversationId, latest, latest.nextSetup);
    await persistConversationAtRest(conversationId, latest);
    return latest;
  });
}
