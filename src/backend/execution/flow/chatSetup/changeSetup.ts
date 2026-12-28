import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { getPersonaDeletionTombstone } from '@/backend/services/enduringAgents/store';
import { isSameFolder, placeInFolder, withFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { forgetPromptsOfAgent, forgetWorkOfAgent } from '../agentWork';
import { approvalLevelOf, saveApprovalSetting, savedLevel } from '../approvalSetting';
import { changeAndSave, changeAtRest } from '../conversationChange';
import { outsideConversationExecutionLock, withConversationExecutionLock } from '../conversationExecutionLock';
import { getConversationStates } from '../conversationStateRegistry';
import { loadConversationState, mayRepairSavedState } from '../loadConversationState';
import { pausedUntil, saveChats } from '../pendingInputs';
import { persistConversationState } from '../persistConversationState';
import { setRecoveryTransition } from '../recoveryCheckpoint';
import type { FlowRunResult } from '../runFlowContract';
import { answerInProgress } from '../runsHere';
import { releaseWaitingSubflows } from '../subflowHumanWait';
import type { SharedState } from '../types';
import { rememberChangeOf } from './lastChoices';
import { orNone } from './options';
import { newestCopy, prepareSetup, refreshChosenAppTools, type PrepareOptions } from './prepareSetup';
import { changeSetupOfRoom } from './setupOfRoom';
import { asNextAnswerFinds, followsSavedAgent, hasNobody, memoryAgentOf, savedAgentInstead, setupFieldsOf, setupOfChat, writeSetupFields } from './setupOfChat';
import { tellSetup } from './tellSetup';
import { ChatSetupError, memoryAgentIsDeleted, type NextSetup, type SetupFields } from './types';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

const log = createLogger('backend/execution/flow/chatSetup/changeSetup');
const LOOK_AGAIN_MS = 20;
const OTHER_GOES_ON = 'Somebody else goes on with this chat, so this was ended without a result. Start it again if you still need it.';
const GO_ON_FOR_OTHER = 'The AI that answered here before cannot take more work now. Go on where it stopped.';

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

/** Only when the chat asks also counts for the answer that goes on: "Ask first" is for the tool it would use next. */
function leaveForNextAnswer(chat: SharedState, next: NextSetup): void {
  chat.nextSetup = next;
  Object.assign(chat, savedLevel(approvalLevelOf(next.fields), chat));
}

async function keepAtRest(conversationId: string, next: NextSetup): Promise<SharedState> {
  const chat = await loadConversationState(conversationId, { throwOnReadError: true });
  if (!chat) throw new ChatSetupError('Conversation not found', 404, 'chat-gone');
  // Deleting an agent with memory leaves its mark first and then waits for this lock, so it finds what is saved here.
  const { personaTargetId } = next.fields;
  if (personaTargetId && personaTargetId !== memoryAgentOf(chat) && await getPersonaDeletionTombstone(personaTargetId)) {
    throw memoryAgentIsDeleted();
  }
  if (!waitsForPerson(chat)) return installAtRest(conversationId, chat, next);
  await changeAtRest(conversationId, chat, () => leaveForNextAnswer(chat, next));
  return chat;
}

/**
 * An answer that goes on keeps what it started with, so the change is put into its own state and saved with it.
 * Without one the change is made at once. A run that is only just starting holds the lock before it shows itself.
 */
async function keep(conversationId: string, next: NextSetup): Promise<SharedState> {
  const intoTheRun = async (chat: SharedState): Promise<SharedState> => {
    const save = () => changeAndSave(chat, () => leaveForNextAnswer(chat, next),
      () => persistConversationState(`conversations/${conversationId}` as StorageKey, chat));
    await (approvalLevelOf(chat) === approvalLevelOf(next.fields) ? save() : saveApprovalSetting(conversationId, save));
    return chat;
  };
  const answering = answerInProgress(conversationId);
  if (answering) return intoTheRun(answering);
  let isTaken = false;
  const atRest = withConversationExecutionLock(conversationId, async () => {
    if (isTaken) return undefined;
    isTaken = true;
    return keepAtRest(conversationId, next);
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
const oneByOne = <T>(conversationId: string, change: () => Promise<T>): Promise<T> =>
  oneAfterTheOther(changes, workspaceCacheKey('chat-setup', conversationId), change);

/**
 * Changes who and what answers in a chat, whatever kind it was before. It counts from the next answer; one that goes
 * on keeps what it started with.
 */
export function changeSetupOfChat(
  conversationId: string,
  change: (now: ChatSetup) => ChatSetup,
  { byPerson = false, ...options }: PrepareOptions & {
    /** The person at work chose this, so their next new chat may begin like that. */
    byPerson?: boolean;
  } = {},
): Promise<SharedState> {
  return oneByOne(conversationId, async () => {
    const chat = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!chat || chat.ephemeral) throw new ChatSetupError('Conversation not found', 404, 'chat-gone');
    if (isExecutionProtectedState(chat)) throw new ChatSetupError('This conversation is managed by its owner.', 409, 'protected');
    const now = await setupOfChat(conversationId, chat);
    const wanted = change(now);
    if (chat.meetingRoom) {
      const room = await changeSetupOfRoom(conversationId, chat, now, wanted);
      await tellSetup(conversationId);
      return room;
    }
    const staysInFolder = isSameFolder(now.folder, wanted.folder);
    const folder = staysInFolder ? chat.nextSetup?.folder : wanted.folder ? await placeInFolder(wanted.folder.path) : null;
    const changed = await keep(conversationId, {
      fields: await prepareSetup(conversationId, asNextAnswerFinds(chat), wanted, options),
      ...(folder === undefined ? {} : { folder }),
    });
    if (byPerson) {
      await rememberChangeOf(chat, now, wanted).catch(error => log.warn('The next new chat begins without this choice', error));
    }
    await goOnAsChanged(conversationId);
    await tellSetup(conversationId);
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

/**
 * An answer starts: what was changed since the last one counts now. `memory` is the agent with memory that gives it.
 * An answer that goes on after a pause keeps the agent it began with.
 */
export async function takeNextSetup(
  conversationId: string, chat: SharedState, memory: string | undefined, goesOnAfterPause: boolean,
): Promise<void> {
  if (goesOnAfterPause) {
    if (!chat.flowSnapshot) await takeNewestCopy(conversationId, chat);
    return;
  }
  const next = chat.nextSetup;
  if (next && next.fields.personaTargetId === memory) {
    await withItsFolder(conversationId, next, async () => putInPlace(chat, next.fields));
  } else if (memory && memory !== memoryAgentOf(chat) && (chat.flowId || memoryAgentOf(chat)) && !chat.personaArchived) {
    // It was busy when it was asked, and somebody else was chosen meanwhile. That one answers again afterwards.
    const chosen = next ?? { fields: setupFieldsOf(chat) };
    putInPlace(chat, { flowId: '', personaTargetId: memory, requireApproval: chat.requireApproval });
    chat.nextSetup = chosen;
  }
  await takeNewestCopy(conversationId, chat);
  if (!memory) {
    const refreshed = await refreshChosenAppTools(chat).catch(() => undefined);
    if (refreshed) {
      forgetPromptsOfAgent(chat);
      chat.flowSnapshot = refreshed;
    }
  }
}

/** Gives a chat that works with the newest version of its agent a copy of that, which stays while this answer is given. */
async function takeNewestCopy(conversationId: string, chat: SharedState): Promise<void> {
  const follows = followsSavedAgent(chat);
  if (!follows && !chat.chosen?.newest && !await savedAgentInstead(chat)) return;
  let copy: Flow | undefined;
  try {
    copy = await newestCopy(chat);
  } catch (error) {
    log.warn('The newest version of the agent cannot be read now, so this answer comes from the one the chat has', { conversationId, error });
    return;
  }
  const { newest: _taken, ...chosen } = chat.chosen ?? {};
  chat.chosen = orNone(follows && copy ? { ...chosen, newest: 'always' as const } : chosen);
  if (!copy || copy === chat.flowSnapshot) return;
  if (chat.flowSnapshot) forgetPromptsOfAgent(chat);
  chat.flowSnapshot = copy;
}

/**
 * An answer has ended: what was changed meanwhile is in place from now on. The caller still gets the state as the answer
 * left it. When this fails, the next message does it.
 */
export async function afterAnswer(result: FlowRunResult): Promise<FlowRunResult> {
  const { conversationId, sharedState: chat } = result;
  if (chat.nextSetup && !chat.parentRunId && pausedUntil(chat) !== undefined) {
    void outsideConversationExecutionLock(bindToCurrentWorkspace(() => goOnAsChanged(conversationId)));
    return result;
  }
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
  await stopConversationRun(conversationId, chat, `setup-${conversationId}`, 'new-message');
}

/** A chat that stands still until its AI takes work again goes on at once with what was chosen for the next answer. */
async function goOnAsChanged(conversationId: string): Promise<void> {
  const memoryOfNext = ({ nextSetup }: SharedState) => nextSetup?.fields.personaTargetId;
  const isWanted = (chat: SharedState | undefined): chat is SharedState & { nextSetup: NextSetup } =>
    chat?.nextSetup !== undefined && (memoryOfNext(chat) === undefined || memoryOfNext(chat) !== memoryAgentOf(chat));
  const paused = await loadConversationState(conversationId);
  if (!isWanted(paused) || pausedUntil(paused) === undefined) return;
  try {
    const { continueAnsweredChat, loadWaitingParents, rootOf } = await import('@/backend/services/pendingInputs/continueChat');
    const { dropWaitingChildSteps } = await import('@/backend/services/humanTasks/dropHumanTask');
    if (paused.personaAttribution) await endWaitingAnswer(conversationId, paused);
    await withConversationExecutionLock(conversationId, async () => {
      const chat = await loadConversationState(conversationId);
      if (!isWanted(chat)) return;
      const memory = memoryOfNext(chat);
      const parents = await loadWaitingParents(chat);
      let helpers: ReturnType<typeof releaseWaitingSubflows> = [];
      const changed = await installAtRest(conversationId, chat, chat.nextSetup, () => {
        helpers = releaseWaitingSubflows(chat, OTHER_GOES_ON, OTHER_GOES_ON);
        chat.isCancelled = false;
        delete chat.answer;
        chat.status = memory ? 'completed' : 'awaiting_tool_approval';
        chat.pendingInputs = memory ? undefined : [];
        if (memory) setRecoveryTransition(chat, 'completed');
      });
      dropWaitingChildSteps(helpers, OTHER_GOES_ON);
      await saveChats(parents);
      if (!memory) return continueAnsweredChat(rootOf(changed, parents));
      const { writeToAgent } = await import('../chatMessages');
      await writeToAgent(conversationId, {
        id: `${conversationId}-${memory}-${Date.now()}`, content: GO_ON_FOR_OTHER,
        agentMessage: { senderConversationId: conversationId, senderName: chat.title ?? '', recipientConversationId: conversationId, kind: 'completion' },
      });
    });
  } catch (error) {
    log.warn('A chat could not go on with its new AI yet; it goes on when its pause is over', { conversationId, error });
  }
}

/**
 * Before a message is given to whoever answers next. An agent with memory gets its messages in another way than
 * everybody else, so a change to or from one waits for the answer that goes on. What that answer asked the person is
 * over, as with every new message. All other changes are taken when the next answer starts. A chat without anybody gets
 * who usually answers.
 */
export async function chatForNextMessage(conversationId: string, loaded: SharedState | undefined): Promise<SharedState | undefined> {
  let chat = loaded && !loaded.nextSetup && hasNobody(loaded) ? await changeSetupOfChat(conversationId, now => now) : loaded;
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
