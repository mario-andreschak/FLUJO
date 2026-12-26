// A run whose FLUJO was closed, crashed or lost its power, or whose chat was deleted and is back. It goes on by itself
// from what it had saved.
// Where nobody knows whether something it began has happened, it asks the person first
// (docs/architecture/goes-on-by-itself.md).
import path from 'node:path';
import type OpenAI from 'openai';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { shadowRepoService } from '@/backend/services/snapshot/ShadowRepoService';
import type { CutOffCall } from '@/shared/types/chatPage';
import type { RecoveryClassification } from '@/shared/types/execution/events';
import { isHelperAtWork } from '@/backend/services/subflowTasks';
import { requireFunctionToolCalls } from '@/shared/types/openai';
import { StorageKey, type Settings } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { loadItem } from '@/utils/storage/backend';
import { loadConversationFile, loadConversationFileMetadata } from './conversationFiles';
import { saveBetweenRuns } from './conversationChange';
import { recoverMessagesFromLog, repairDanglingToolCalls } from './conversationLog';
import { lendExecutionAuthority } from './executionAuthority';
import { loadConversationState } from './loadConversationState';
import { pushStepNotice, tellPerson } from './flujoControlMessage';
import { deriveLastErrorFromLastResponse } from './normalizeError';
import { addHelperInput, askWhetherItHappened, hasAllAnswers, isWaitingForPerson, parkWaitingChat, pausedUntil } from './pendingInputs';
import { persistConversationState } from './persistConversationState';
import { commitRecoveryTransition, markCallsCutOff, setRecoveryTransition } from './recoveryCheckpoint';
import { isAtWorkElsewhere, isFromTrash, isOwnerAlive, markFromTrash, markOwnRun, recoveryOwnerId } from './runOwner';
import { shownMessages } from './shownMessages';
import { FINAL_RESPONSE_ACTION, TOOL_CALL_ACTION, type SharedState, type SubflowInvocationLane } from './types';
import { isLedElsewhere } from './whenToAskAgain';

const log = createLogger('backend/execution/flow/interruptedRun');

const LOST_CALL_RESULT = 'This call was cut off before it ended, so it has no result. Make the same call again if you still need it.';
const GO_ON_TEXT = 'Go on where you stopped. Do not begin again with what is already done above.';
const WHY_CUT_OFF = {
  restarted: 'FLUJO was closed while you worked and is open again.',
  brought_back: 'This chat was deleted while you worked, and the person brought it back.',
};

/** The saved run is one that another FLUJO process worked on, or still does. While a chat waits for a person, a call can run that was allowed. */
export function isInterruptedRun(
  state: Pick<SharedState, 'status' | 'recovery' | 'pendingInputs' | 'pendingToolCalls'>,
): boolean {
  const isAtWork = state.status === 'running' || hasAllAnswers(state) || pausedUntil(state) !== undefined
    || (state.status === 'awaiting_tool_approval' && Boolean(state.recovery?.startedTools?.length));
  return isAtWork && !!state.recovery?.ownerId && state.recovery.ownerId !== recoveryOwnerId();
}

/**
 * Settles a run that another FLUJO left behind, and returns the chat as it is then. Only one process does that, and it
 * takes a chat together with the helpers that chat waits for. While another one still works on it, or when the chat was
 * deleted meanwhile, there is nothing to settle: undefined.
 */
export async function takeOverInterruptedRun(storageKey: StorageKey, state: SharedState): Promise<SharedState | undefined> {
  if (!isInterruptedRun(state)) return state;
  if (state.parentRunId && await isExpected(state)) {
    const parent = await loadConversationState(state.parentRunId);
    if (parent && isInterruptedRun(parent)) return undefined;
  }
  return takeOver(storageKey, state);
}

/**
 * What the chat knows of the work of an agent with memory whose FLUJO is gone. `new`: it had not begun, so nothing has
 * happened. `open`: the chat goes on from there, and asks the person where nobody knows what has happened.
 */
export async function workLeftInChat({ id, conversationId }: { id: string; conversationId?: string }): Promise<'new' | 'open' | undefined> {
  const { personaAttribution, recovery, status } = conversationId ? await loadConversationFileMetadata<SharedState>(conversationId) ?? {} : {};
  if (personaAttribution?.activityId !== id || !recovery) return 'new';
  return isUnderWay(status) && recovery.ownerId && !await isOwnerAlive(recovery) ? 'open' : undefined;
}

async function takeOver(storageKey: StorageKey, state: SharedState): Promise<SharedState | undefined> {
  const id = state.conversationId;
  if (!id || !isInterruptedRun(state)) return state;
  return withWorkspaceRuntimeLock(`run-${id}`, async () => {
    const saved = await loadConversationFileMetadata<SharedState>(id);
    if (!saved || await isAtWorkElsewhere(saved.recovery)) return undefined;
    const current = !saved.recovery || saved.recovery.ownerId === state.recovery!.ownerId ? state : await loadConversationFile(id, state);
    lendExecutionAuthority(current, state.executionAuthority);
    if (isInterruptedRun(current)) await settle(storageKey, current);
    return current;
  });
}

/** The setting of the person. */
export async function goesOnAfterRestart(): Promise<boolean> {
  try {
    return (await loadItem<Settings | undefined>(StorageKey.SPEECH_SETTINGS, undefined))?.goOnAfterRestart !== false;
  } catch (error) {
    log.warn('Could not read whether work goes on after a restart; it does', { error });
    return true;
  }
}

/** A helper goes on with the chat that waits for it. */
export async function mayGoOn(state: SharedState): Promise<boolean> {
  const isBroughtBack = isFromTrash(state.recovery);
  if (!isBroughtBack && !await goesOnAfterRestart()) return false;
  if (hasAllAnswers(state)) return true;
  return (isBroughtBack || Boolean(state.recovery?.owner)) && !isLedElsewhere(state) && isExpected(state);
}

type SavedChat = Omit<SharedState, 'messages'>;

async function waitsFor({ helperCalls = {}, subflowInvocations = {}, launchedTaskIds = [] }: SavedChat, helperId: string): Promise<boolean> {
  return Object.values(helperCalls).includes(helperId)
    || Object.values(subflowInvocations).some(({ lanes }) =>
      lanes.some((lane) => lane.conversationId === helperId && (lane.status === 'running' || lane.status === 'waiting')))
    || isHelperAtWork(launchedTaskIds, helperId);
}

async function isExpected({ conversationId, parentRunId }: SharedState): Promise<boolean> {
  if (!parentRunId) return true;
  const parent = await loadConversationFileMetadata<SharedState>(parentRunId);
  return parent !== undefined && isUnderWay(parent.status) && waitsFor(parent, conversationId!);
}

/** The chat it helped knows nothing of it and asks another helper. */
async function isForgotten({ conversationId, parentRunId, resultFor }: SharedState): Promise<boolean> {
  const parent = parentRunId && !resultFor ? await loadConversationFileMetadata<SharedState>(parentRunId) : undefined;
  return parent !== undefined && !await waitsFor(parent, conversationId!);
}

const isUnderWay = (status: SharedState['status']): boolean => status === 'running' || status === 'awaiting_tool_approval';

async function settle(storageKey: StorageKey, state: SharedState): Promise<void> {
  const { owner, ownerId } = state.recovery!;
  await recoverMessagesFromLog(state);
  // The log can name a FLUJO that was killed while it took the run over.
  state.recovery!.owner ??= owner;
  if (isFromTrash({ ownerId })) markFromTrash(state.recovery!);
  if (endAsLogged(state)) {
    await persistConversationState(storageKey, state);
    return;
  }
  const waited = state.status === 'awaiting_tool_approval' || isWaitingForPerson(state);
  bringWordsBack(state);
  if (!await mayGoOn(state) && !isWaitingForPerson(state) && !state.pendingToolCalls?.length) {
    await commitRecoveryTransition(storageKey, state, ...await endInterrupted(state));
    return;
  }
  await keepForGoingOn(state);
  await bringHelpersAlong(state);
  parkWaitingChat(state);
  const isBroughtBack = isFromTrash(state.recovery);
  const lost = repairDanglingToolCalls(state, (isBroughtBack || state.recovery!.owner) && LOST_CALL_RESULT);
  if (!state.debugPendingAction && (!waited || lost.length > 0)) state.wasClosed = isBroughtBack ? 'deleted' : true;
  markOwnRun(state.recovery!);
  await commitRecoveryTransition(storageKey, state, isWaitingForPerson(state) ? 'paused' : 'running');
  log.info('Took over a run that was cut off', { conversationId: state.conversationId, asks: state.pendingInputs?.length ?? 0 });
}

/** What the AI was writing when the chat was deleted stands in the chat again. */
function bringWordsBack(state: SharedState): void {
  const words = state.cutOffMessage;
  state.cutOffMessage = undefined;
  if (words && !state.messages.some(({ id }) => id === words.id)) state.messages.push(words);
}

/** The run had come to its end, and only the last save of the chat is missing. */
function endAsLogged(state: SharedState): boolean {
  const { classification, failure } = state.recovery!;
  if (state.status !== 'running' || classification === 'running' || classification === 'paused') return false;
  if (classification === 'completed' || classification === 'capped') {
    state.status = classification;
    const answer = state.messages.at(-1);
    if (answer?.role === 'assistant' && typeof answer.content === 'string') state.lastResponse = answer.content;
    return true;
  }
  state.status = 'error';
  state.isCancelled = classification === 'cancelled';
  state.lastResponse = { success: false, error: failure?.message ?? 'The run ended with an error.', ...(failure ? { errorDetails: failure } : {}) };
  state.lastError = state.isCancelled ? undefined : deriveLastErrorFromLastResponse(state.lastResponse);
  return true;
}

const NAMED_FILES = 50;

/** What is different in the folders of the step since it began. A folder whose saved state is gone says nothing. */
async function changesSince(folders: Record<string, string> = {}): Promise<Pick<CutOffCall, 'files' | 'fileCount'>> {
  const changed = await Promise.all(Object.entries(folders).map(([root, state]) => shadowRepoService.compare(root, state).then(
    ({ changed: files }) => files.map((file) => path.join(root, file.path)),
    (error: unknown) => {
      log.warn('Could not see what a call that was cut off had changed', { root, error });
      return [];
    },
  )));
  const files = changed.flat();
  return files.length > 0 ? { files: files.slice(0, NAMED_FILES), fileCount: files.length } : {};
}

async function keepForGoingOn(state: SharedState): Promise<void> {
  const recovery = state.recovery!;
  const last = state.messages.at(-1);
  state.pendingInputs ??= [];
  const action = recovery.currentCheckpoint?.phase === 'node:after' ? recovery.currentCheckpoint.action : undefined;
  const isAnswer = last?.role === 'assistant' && !last.tool_calls?.length;
  const next = action && action !== TOOL_CALL_ACTION && (action !== FINAL_RESPONSE_ACTION || isAnswer) ? action : undefined;
  if (!next) recovery.currentCheckpoint = recovery.lastSafeCheckpoint;
  state.currentNodeId = recovery.currentCheckpoint?.nodeId ?? state.currentNodeId;
  if (next) {
    state.debugPendingAction = { action: next, nodeId: state.currentNodeId, phase: 'after-model' };
    state.wasClosed = undefined;
  }
  const waits = new Set([...state.pendingInputs.map(({ toolCallId }) => toolCallId), ...Object.keys(state.helperCalls ?? {})]);
  const began = new Map(recovery.startedTools?.map((tool) => [tool.toolCallId, tool]));
  const open = openCalls(state).filter(({ id }) => !waits.has(id));
  const goOn = new Set(recovery.startedTools?.flatMap(({ toolCallId, goesOn }) => goesOn && !waits.has(toolCallId) ? [toolCallId] : []));
  const unknown = [...open, ...toolCalls(state).filter(({ id }) => goOn.has(id))].filter(({ id }) => began.has(id));
  const changes = unknown.length > 0 ? await changesSince(recovery.folders) : {};
  for (const call of unknown) {
    const { startedAt = recovery.updatedAt, output } = began.get(call.id)!;
    askWhetherItHappened(state, call, { startedAt, ...(output ? { output } : {}), ...changes });
  }
  const cutOff = state.pendingInputs.flatMap((input) => input.kind === 'approval' && input.cutOff && !input.helper ? [input.toolCall] : []);
  if (cutOff.length > 0) markCallsCutOff(state, cutOff);
  const { staticHold: hold } = state;
  if (hold && !waits.has(hold.toolCallId)) {
    if (!open.some(({ id }) => id === hold.toolCallId)) hold.decision ??= 'ended';
    else if (!began.has(hold.toolCallId)) hold.decision ??= 'approved';
  }
  recovery.startedTools = undefined;
}

/** Each helper it waited for goes on with it, from where that one stopped. What a helper asks is asked here too. */
async function bringHelpersAlong(state: SharedState): Promise<void> {
  const open = new Set(openCalls(state).map(({ id }) => id));
  const lanes = Object.values(state.subflowInvocations ?? {}).flatMap((invocation) => invocation.lanes)
    .filter(({ status, conversationId }) => conversationId && (status === 'running' || status === 'waiting'));
  const helpers: Array<{ id: string; toolCallId?: string; lane?: SubflowInvocationLane }> = [
    ...Object.entries(state.helperCalls ?? {}).flatMap(([toolCallId, id]) => open.has(toolCallId) ? [{ id, toolCallId }] : []),
    ...lanes.map((lane) => ({ id: lane.conversationId, lane })),
  ];
  for (const { id, toolCallId, lane } of helpers) {
    const saved = await loadConversationFile<SharedState | undefined>(id, undefined);
    if (saved) lendExecutionAuthority(saved, state.executionAuthority);
    const helper = saved && await takeOver(`conversations/${id}` as StorageKey, saved);
    if (!helper) continue;
    if (lane) lane.status = 'waiting';
    for (const input of helper.pendingInputs ?? []) addHelperInput(state, input, id, toolCallId);
  }
}

function toolCalls(state: SharedState): OpenAI.ChatCompletionMessageFunctionToolCall[] {
  return state.messages.flatMap((message) => message.role === 'assistant' ? requireFunctionToolCalls(message.tool_calls) : []);
}

function openCalls(state: SharedState): OpenAI.ChatCompletionMessageFunctionToolCall[] {
  const answered = new Set(state.messages.flatMap((message) => message.role === 'tool' ? [message.tool_call_id] : []));
  return toolCalls(state).filter((call) => !answered.has(call.id));
}

/** The run does not go on by itself. The person sees where it stopped and decides, unless it is the run of a forgotten helper. */
async function endInterrupted(state: SharedState): Promise<[RecoveryClassification, Parameters<typeof setRecoveryTransition>[2]?]> {
  state.status = 'error';
  state.isCancelled = await isForgotten(state);
  state.lastResponse = { success: false, error: 'Execution was interrupted before it reached a terminal boundary.' };
  if (state.isCancelled) return ['cancelled'];
  return ['interrupted', {
    failure: { category: 'unclean_process_interruption', message: 'The process that owned this run is no longer active.', retryable: false },
    manualActionRequired: true,
  }];
}

async function endLeftBehind(chat: SharedState): Promise<void> {
  chat.pendingInputs = undefined;
  chat.pendingToolCalls = undefined;
  setRecoveryTransition(chat, ...await endInterrupted(chat));
}

/** An agent with memory no longer works in this chat. */
export async function holdLeftBehindChat(conversationId: string): Promise<void> {
  await saveBetweenRuns(conversationId, async (chat) => {
    if (chat.status !== 'running' && !isInterruptedRun(chat)) return false;
    await recoverMessagesFromLog(chat);
    await endLeftBehind(chat);
    return true;
  });
}

/** Keeps a chat as it stands, before what works in it is stopped because the chat is deleted. */
export async function keepForUndo(conversationId: string, state: SharedState): Promise<void> {
  state.cutOffMessage = state.openMessage?.content ? { ...state.openMessage } : undefined;
  await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
}

/**
 * A chat comes out of the trash. One that worked, or waited for an answer or its AI, goes on from there (returns true).
 * One that had ended brings its result to nobody any more.
 */
export function goesOnFromTrash(chat: SharedState): boolean {
  if (!isUnderWay(chat.status) || !chat.recovery) return false;
  markFromTrash(chat.recovery);
  return true;
}

/**
 * A chat that comes from a backup works again when the person says so, and brings no result to anybody by
 * itself. What it asks the person stays.
 */
export async function bringToRest(chat: SharedState): Promise<void> {
  if (chat.status === 'running' || hasAllAnswers(chat) || pausedUntil(chat) !== undefined) {
    await recoverMessagesFromLog(chat);
    if (!chat.recovery || !endAsLogged(chat)) await endLeftBehind(chat);
  }
  if (!isWaitingForPerson(chat)) chat.resultFor = undefined;
}

/**
 * One line in the talk says that it goes on after a break. The AI hears of it only where it had spoken last and has
 * nothing to answer. True when the talk has a new message. Call it where a message may stand.
 */
export function tellAboutRestart(state: SharedState): boolean {
  if (!state.wasClosed) return false;
  const why = state.wasClosed === 'deleted' ? 'brought_back' : 'restarted';
  state.wasClosed = undefined;
  if (shownMessages(state).at(-1)?.flujoNotice === why) return false;
  const text = `${WHY_CUT_OFF[why]} ${GO_ON_TEXT}`;
  if (state.messages.at(-1)?.role !== 'assistant') {
    tellPerson(state, why, text);
    return false;
  }
  pushStepNotice(state, why, text);
  return true;
}
