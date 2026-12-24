import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { getPersonaDeletionTombstone } from '@/backend/services/enduringAgents/store';
import { isSameFolder, placeInFolder, withFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { forgetPromptsOfAgent, forgetWorkOfAgent } from '../agentWork';
import { saveApprovalSetting } from '../approvalSetting';
import { hasRegisteredRun } from '../cancellationCoordinator';
import { changeAndSave, changeAtRest } from '../conversationChange';
import { withConversationExecutionLock } from '../conversationExecutionLock';
import { warmConversationSequence } from '../conversationLog';
import { getConversationStates } from '../conversationStateRegistry';
import { executionEventBus } from '../engine/ExecutionEventBus';
import { loadConversationState, mayRepairSavedState } from '../loadConversationState';
import { persistConversationState } from '../persistConversationState';
import type { FlowRunResult } from '../runFlowContract';
import type { SharedState } from '../types';
import { orNone } from './options';
import { newestCopy, prepareSetup, type PrepareOptions } from './prepareSetup';
import { asNextAnswerFinds, memoryAgentOf, savedAgentInstead, setupFieldsOf, setupOfChat, writeSetupFields } from './setupOfChat';
import { ChatSetupError, memoryAgentIsDeleted, type NextSetup, type SetupFields } from './types';

interface ChangeOptions extends PrepareOptions {
  /** Whether the chat asks counts for an answer that goes on, too. */
  asksAtOnce?: boolean;
}

const log = createLogger('backend/execution/flow/chatSetup/changeSetup');
const LOOK_AGAIN_MS = 20;

/** The state of the answer that is written now. A crash leaves one that looks the same, but no run works with it. */
function answerInProgress(conversationId: string): SharedState | undefined {
  const chat = getConversationStates().get(conversationId);
  return chat?.status === 'running' && hasRegisteredRun(conversationId) && (!chat.personaAttribution || chat.executionAuthority)
    ? chat : undefined;
}

const waitsForPerson = ({ status }: SharedState): boolean => status === 'awaiting_tool_approval' || status === 'paused_debug';

function putInPlace(chat: SharedState, fields: SetupFields): void {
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
}

const withItsFolder = (conversationId: string, { folder }: NextSetup, change: () => Promise<void>): Promise<void> =>
  folder === undefined ? change() : withFolderOfChat(conversationId, folder, change);

/** The caller holds the lock of the chat. */
async function installAtRest(conversationId: string, chat: SharedState, next: NextSetup, before = () => {}): Promise<SharedState> {
  const wasRepaired = mayRepairSavedState(chat);
  await withItsFolder(conversationId, next, () => changeAtRest(conversationId, chat, () => {
    before();
    putInPlace(chat, next.fields);
  }));
  if (wasRepaired || !mayRepairSavedState(chat)) return chat;
  // What a crash left of an agent with memory is only repaired by itself. It is gone now, so loading repairs it.
  getConversationStates().delete(conversationId);
  return await loadConversationState(conversationId, { throwOnReadError: true }) ?? chat;
}

function leaveForNextAnswer(chat: SharedState, next: NextSetup, asksAtOnce: boolean): void {
  chat.nextSetup = next;
  if (asksAtOnce) chat.requireApproval = next.fields.requireApproval;
}

async function keepAtRest(conversationId: string, next: NextSetup, asksAtOnce: boolean): Promise<SharedState> {
  const chat = await loadConversationState(conversationId, { throwOnReadError: true });
  if (!chat) throw new ChatSetupError('Conversation not found', 404);
  // Deleting an agent with memory leaves its mark first and then waits for this lock, so it finds what is saved here.
  const { personaTargetId } = next.fields;
  if (personaTargetId && personaTargetId !== memoryAgentOf(chat) && await getPersonaDeletionTombstone(personaTargetId)) {
    throw memoryAgentIsDeleted();
  }
  if (!waitsForPerson(chat)) return installAtRest(conversationId, chat, next);
  await changeAtRest(conversationId, chat, () => leaveForNextAnswer(chat, next, asksAtOnce));
  return chat;
}

/**
 * An answer that goes on keeps what it started with, so the change is put into its own state and saved with it.
 * Without one the change is made at once. A run that is only just starting holds the lock before it shows itself.
 */
async function keep(conversationId: string, next: NextSetup, asksAtOnce = false): Promise<SharedState> {
  const intoTheRun = async (chat: SharedState): Promise<SharedState> => {
    const save = () => changeAndSave(chat, () => leaveForNextAnswer(chat, next, asksAtOnce),
      () => persistConversationState(`conversations/${conversationId}` as StorageKey, chat));
    await (asksAtOnce ? saveApprovalSetting(conversationId, save) : save());
    return chat;
  };
  const answering = answerInProgress(conversationId);
  if (answering) return intoTheRun(answering);
  let isTaken = false;
  const atRest = withConversationExecutionLock(conversationId, async () => {
    if (isTaken) return undefined;
    isTaken = true;
    return keepAtRest(conversationId, next, asksAtOnce);
  });
  while (!isTaken) {
    await Promise.race([atRest, new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS))]);
    const started = isTaken ? undefined : answerInProgress(conversationId);
    if (!started) continue;
    isTaken = true;
    atRest.catch(() => undefined);
    return intoTheRun(started);
  }
  return (await atRest)!;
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

/** The change is made by now, so nobody hears it failed because the pages could not be told. */
async function tellPages(conversationId: string): Promise<void> {
  try {
    await warmConversationSequence(conversationId);
    executionEventBus.emit(conversationId, { type: 'setup:changed' });
  } catch (error) {
    log.warn('Could not tell the open pages that the setup of a chat changed', { conversationId, error });
  }
}

/**
 * Changes who and what answers in a chat, whatever kind it was before. It counts from the next answer; one that goes
 * on keeps what it started with.
 */
export function changeSetupOfChat(
  conversationId: string,
  change: (now: ChatSetup) => ChatSetup,
  { asksAtOnce, ...options }: ChangeOptions = {},
): Promise<SharedState> {
  return oneByOne(conversationId, async () => {
    const chat = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!chat || chat.ephemeral) throw new ChatSetupError('Conversation not found', 404);
    if (isExecutionProtectedState(chat)) throw new ChatSetupError('This conversation is managed by its owner.', 409, 'protected');
    const now = await setupOfChat(conversationId, chat);
    const wanted = change(now);
    const staysInFolder = isSameFolder(now.folder, wanted.folder);
    const folder = staysInFolder ? chat.nextSetup?.folder : wanted.folder ? await placeInFolder(wanted.folder.path) : null;
    const changed = await keep(conversationId, {
      fields: await prepareSetup(conversationId, asNextAnswerFinds(chat), wanted, options),
      ...(folder === undefined ? {} : { folder }),
    }, asksAtOnce);
    await tellPages(conversationId);
    return changed;
  });
}

/** The folder was picked in another way just now, so one that still waited for the next answer does not count any more. */
export function forgetNextFolder(conversationId: string): Promise<void> {
  return oneByOne(conversationId, async () => {
    const { nextSetup } = await loadConversationState(conversationId) ?? {};
    if (nextSetup?.folder !== undefined) await keep(conversationId, { fields: nextSetup.fields });
  });
}

/** An answer starts: what was changed since the last one counts now. `memory` is the agent with memory that gives it. */
export async function takeNextSetup(conversationId: string, chat: SharedState, memory: string | undefined): Promise<void> {
  const next = chat.nextSetup;
  if (next && next.fields.personaTargetId === memory) {
    await withItsFolder(conversationId, next, async () => putInPlace(chat, next.fields));
  } else if (memory && memory !== memoryAgentOf(chat) && (chat.flowId || memoryAgentOf(chat)) && !chat.personaArchived) {
    // It was busy when it was asked, and somebody else was chosen meanwhile. That one answers again afterwards.
    const chosen = next ?? { fields: setupFieldsOf(chat) };
    putInPlace(chat, { flowId: '', personaTargetId: memory, requireApproval: chat.requireApproval });
    chat.nextSetup = chosen;
  }
  if (!chat.chosen?.newest && !await savedAgentInstead(chat)) return;
  const copy = await newestCopy(chat);
  const { newest: _taken, ...chosen } = chat.chosen ?? {};
  chat.chosen = orNone(chosen);
  if (!copy || copy === chat.flowSnapshot) return;
  chat.flowSnapshot = copy;
  forgetPromptsOfAgent(chat);
}

/**
 * An answer has ended: what was changed meanwhile is in place from now on. The caller still gets the state as the answer
 * left it. When this fails, the next message does it.
 */
export async function afterAnswer(result: FlowRunResult): Promise<FlowRunResult> {
  const { conversationId, sharedState: chat } = result;
  if (!chat.nextSetup || chat.ephemeral || chat.status === 'running' || waitsForPerson(chat)) return result;
  const sharedState = Object.defineProperties({}, Object.getOwnPropertyDescriptors(chat)) as SharedState;
  try {
    await installAtRest(conversationId, chat, chat.nextSetup);
  } catch (error) {
    log.warn('The changed setup is put in place with the next message', { conversationId, error });
  }
  return { ...result, sharedState };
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
 * everybody else, so a change to or from one waits for the answer that goes on. What that answer asked the person is
 * over, as with every new message. All other changes are taken when the next answer starts.
 */
export async function chatForNextMessage(conversationId: string, loaded: SharedState | undefined): Promise<SharedState | undefined> {
  let chat = loaded;
  const staysOnItsWay = (next: SharedState) => next.nextSetup?.fields.personaTargetId === memoryAgentOf(next);
  while (chat?.nextSetup && answerInProgress(conversationId) && !staysOnItsWay(chat)) {
    const { endWaitsForNewMessage } = await import('@/backend/services/pendingInputs/openMatters');
    await endWaitsForNewMessage(conversationId);
    await withConversationExecutionLock(conversationId, async () => undefined);
    chat = await loadConversationState(conversationId);
  }
  if (!chat?.nextSetup || answerInProgress(conversationId)) return chat;
  if (waitsForPerson(chat)) {
    if (staysOnItsWay(chat)) return chat;
    await endWaitingAnswer(conversationId, chat);
  }
  return withConversationExecutionLock(conversationId, async () => {
    const latest = await loadConversationState(conversationId);
    if (!latest?.nextSetup) return latest;
    return installAtRest(conversationId, latest, latest.nextSetup, () => { if (waitsForPerson(latest)) latest.status = 'completed'; });
  });
}
