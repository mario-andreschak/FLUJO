// A run whose FLUJO was closed, crashed or lost its power, or whose chat was deleted and is back. It goes on by itself
// from what it had saved (docs/architecture/goes-on-by-itself.md).
import type OpenAI from 'openai';
import { askOfConversation, isAskersTool, type KeptAsk } from '@/app/v1/responses/waitingResponses';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import type { RecoveryClassification, RecoveryRecord } from '@/shared/types/execution/events';
import { isHelperAtWork } from '@/backend/services/subflowTasks';
import { requireFunctionToolCalls } from '@/shared/types/openai';
import { StorageKey, type Settings } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { loadItem } from '@/utils/storage/backend';
import { loadConversationFile, loadConversationFileMetadata } from './conversationFiles';
import { saveBetweenRuns } from './conversationChange';
import { recoverMessagesFromLog, repairDanglingToolCalls, withLoggedMessages } from './conversationLog';
import { settleCutOffCalls } from './cutOffCalls';
import { lendExecutionAuthority } from './executionAuthority';
import { loadConversationState, mayRepairSavedState } from './loadConversationState';
import { pushStepNotice, tellPerson } from './flujoControlMessage';
import { waitsForLinkedCall } from './handlers/handedBackToolCalls';
import { deriveLastErrorFromLastResponse } from './normalizeError';
import {
  addHelperInput, hasAllAnswers, hasResult, isWaitingForPerson, parkWaitingChat, pausedUntil, waitsForHelper,
} from './pendingInputs';
import { persistConversationState } from './persistConversationState';
import { commitRecoveryTransition, markCallsCutOff, setRecoveryTransition } from './recoveryCheckpoint';
import { isAtWorkElsewhere, isFromTrash, isOwnerAlive, markFromTrash, markOwnRun, recoveryOwnerId } from './runOwner';
import { shownMessages } from './shownMessages';
import { FINAL_RESPONSE_ACTION, TOOL_CALL_ACTION, type SharedState, type SubflowInvocationLane } from './types';
import { isBoundElsewhere } from './whenToAskAgain';

const log = createLogger('backend/execution/flow/interruptedRun');

const LOOK_AGAIN_MS = 1_000;
const AGAIN_AND_AGAIN = { times: 3, withinMs: 60 * 60_000 };
const AGAIN_AND_AGAIN_TEXT = 'FLUJO ended three times while this chat worked on the same step, so it does not go on by itself.';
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
 * deleted meanwhile, there is nothing to settle: undefined. The chat of a meeting hears from its meeting how it goes on.
 */
export async function takeOverInterruptedRun(storageKey: StorageKey, state: SharedState): Promise<SharedState | undefined> {
  if (!isInterruptedRun(state)) return state;
  return await isLeftToItsMeeting(state) ? undefined : takeOverWithItsChat(storageKey, state);
}

/** A meeting that was cut off goes on or ends by itself a little later (`healMeetings`). */
async function isLeftToItsMeeting({ conversationId, meetingRoom }: SharedState): Promise<boolean> {
  if (!meetingRoom) return false;
  const { getMeeting } = await import('@/backend/services/meetings/store');
  return (await getMeeting(conversationId!))?.status === 'running';
}

/**
 * A chat that waits for a person has no run, and still has helpers that belong to it. One of them can have its answer
 * while the chat was not told any more. Then it goes on with that, as far as it knows everything now.
 */
export async function takeOverWaitingChat(storageKey: StorageKey, state: SharedState): Promise<SharedState | undefined> {
  if (isInterruptedRun(state) || !isOurs(state)) return takeOverWithItsChat(storageKey, state);
  if (state.status !== 'awaiting_tool_approval') return state;
  await withWorkspaceRuntimeLock(`run-${state.conversationId}`, () => settleWaiting(storageKey, state));
  return state;
}

const isOurs = ({ recovery }: SavedChat): boolean => recovery?.ownerId === recoveryOwnerId();
/** Something of it runs. A chat whose answers have all come only waits for its turn. */
const isRunning = ({ status, recovery }: SavedChat): boolean => status === 'running' || Boolean(recovery?.startedTools?.length);

/**
 * A chat and the helpers it waits for go on in one FLUJO. Were they apart, the chat could not go on with its helper and
 * would ask another one, which does the same work again. So a helper is taken over only from the chat that waits for it,
 * also when that one waits for a person and had no run to go on with.
 */
async function takeOverWithItsChat(storageKey: StorageKey, state: SharedState): Promise<SharedState | undefined> {
  const { conversationId, parentRunId } = state;
  const isAwaited = parentRunId !== undefined && await isExpected(state);
  const chat = isAwaited ? await loadConversationState(parentRunId) : undefined;
  if (!chat) return takeOver(storageKey, state);
  if (isInterruptedRun(chat)) return undefined;
  const isItsHelper = waitsForHelper(chat, conversationId!);
  if (isItsHelper && chat.recovery?.ownerId && !isOurs(chat)) {
    if (!mayRepairSavedState(chat) || await isAtWorkElsewhere(state.recovery)) return undefined;
    if (!await takeOverWithItsChat(`conversations/${parentRunId}` as StorageKey, chat)) return undefined;
  }
  return takeOver(storageKey, state, isItsHelper);
}

/** A helper that another FLUJO works on: its chat waits for the end of that, however it came to be there. */
export async function untilNoOtherFlujoWorksOn(conversationId: string, isStopped: () => boolean): Promise<void> {
  for (;;) {
    const saved = await loadConversationFileMetadata<SharedState>(conversationId);
    if (!saved || !isRunning(saved) || !await isAtWorkElsewhere(saved.recovery) || isStopped()) return;
    await new Promise((lookAgain) => setTimeout(lookAgain, LOOK_AGAIN_MS));
  }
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

const recoveryOf = async (id: string | undefined) => id ? (await loadConversationFileMetadata<SharedState>(id))?.recovery : undefined;

/** `isHelperOfOurs`: the chat that waits for it is here, so another FLUJO keeps it only while it works on it. */
async function takeOver(storageKey: StorageKey, state: SharedState, isHelperOfOurs = false): Promise<SharedState | undefined> {
  const id = state.conversationId;
  const isWaiting = state.status === 'awaiting_tool_approval' && !isInterruptedRun(state);
  if (!id || !state.recovery?.ownerId || isOurs(state) || !(isInterruptedRun(state) || isWaiting)) return state;
  const { ownerId } = state.recovery;
  return withWorkspaceRuntimeLock(`run-${id}`, async () => {
    const saved = await loadConversationFileMetadata<SharedState>(id);
    if (!saved) return undefined;
    const isKept = isHelperOfOurs ? isRunning(saved) || await isAtWorkElsewhere(await recoveryOf(state.parentRunId)) : !isWaiting || isInterruptedRun(saved) || saved.recovery?.ownerId !== ownerId;
    if (isKept && await isAtWorkElsewhere(saved.recovery)) return undefined;
    const current = !saved.recovery || saved.recovery.ownerId === ownerId ? state : await loadConversationFile(id, state);
    lendExecutionAuthority(current, state.executionAuthority);
    if (isInterruptedRun(current)) await settle(storageKey, current);
    else if (current.status === 'awaiting_tool_approval' && !isOurs(current)) await settleWaiting(storageKey, current);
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

/** The request of a linked machine that this chat, or the chat it helps, works on. That machine asks later what became of it. */
async function askOf({ conversationId, parentRunId, modelCaller }: SavedChat): Promise<KeptAsk | undefined> {
  if (modelCaller !== 'outside-app') return undefined;
  const parent = parentRunId ? await loadConversationFileMetadata<SharedState>(parentRunId) : undefined;
  return parent ? askOf(parent) : askOfConversation(conversationId!);
}

/** The log can name a FLUJO that was killed while it took the run over. */
function keepOwner(state: SharedState, before: RecoveryRecord | undefined): void {
  if (state.recovery) state.recovery.owner ??= before?.owner;
}

/** Whether a saved chat may go on from what its log says after the last save. */
export async function savedMayGoOn(saved: SharedState): Promise<boolean> {
  const state = await withLoggedMessages(saved);
  keepOwner(state, saved.recovery);
  return mayGoOn(state);
}

/** A helper goes on with the chat that waits for it. */
async function mayGoOn(state: SharedState): Promise<boolean> {
  if (isCutOffAgainAndAgain(state)) return false;
  const isBroughtBack = isFromTrash(state.recovery);
  if (!isBroughtBack && !await goesOnAfterRestart()) return false;
  if (hasAllAnswers(state)) return true;
  if (!(isBroughtBack || state.recovery?.owner) || isBoundElsewhere(state)) return false;
  return (state.modelCaller !== 'outside-app' || await askOf(state) !== undefined) && isExpected(state);
}

type SavedChat = Omit<SharedState, 'messages'>;

async function waitsFor(
  { helperCalls = {}, subflowInvocations = {}, launchedTaskIds = [] }: SavedChat,
  helperId: string,
  originId?: string,
): Promise<boolean> {
  return Object.values(helperCalls).includes(helperId)
    || Object.values(subflowInvocations).some(({ lanes }) =>
      lanes.some((lane) => lane.conversationId === helperId && (lane.status === 'running' || lane.status === 'waiting')))
    || isHelperAtWork(launchedTaskIds, helperId, originId);
}

async function isExpected({ conversationId, parentRunId }: SharedState): Promise<boolean> {
  if (!parentRunId) return true;
  const parent = await loadConversationFileMetadata<SharedState>(parentRunId);
  return parent !== undefined && isUnderWay(parent.status) && waitsFor(parent, conversationId!);
}

/** The chat it helped knows nothing of it and asks another helper. */
async function isForgotten({ conversationId, parentRunId, resultFor }: SharedState): Promise<boolean> {
  const parent = parentRunId && !resultFor ? await loadConversationFileMetadata<SharedState>(parentRunId) : undefined;
  return parent !== undefined && !await waitsFor(parent, conversationId!, parentRunId);
}

/** It was started by a call that no longer waits for it, so its question is asked for nobody: the call is made again, with another helper. */
async function asksForNobody({ conversationId, parentRunId, subflowLane, recovery }: SharedState): Promise<boolean> {
  if (!parentRunId || !(subflowLane ?? recovery?.lane)?.toolCallId) return false;
  const parent = await loadConversationFileMetadata<SharedState>(parentRunId);
  return !parent || !await waitsFor(parent, conversationId!);
}

/** What the AI says before its step is done does not count: it says that again each time. */
const lastDone = ({ messages }: SharedState): string | undefined =>
  messages.findLast(({ role, flujoNotice }) => (role === 'tool' || role === 'user') && !flujoNotice)?.id;

/** False for a run that only waited: for its turn, a person, the plan of its AI, or for what somebody else does for it. */
function hadWorked(state: SharedState): boolean {
  const { startedTools = [], cutOffs } = state.recovery!;
  if (isOurs(state) || isFromTrash(state.recovery) || cutOffs?.isHeld) return false;
  const waits = new Set([
    ...(state.pendingInputs ?? []).map(({ toolCallId }) => toolCallId), ...(state.pendingToolCalls ?? []).map(({ id }) => id),
    ...Object.keys(state.helperCalls ?? {}), ...Object.keys(state.linkedCalls ?? {}),
    ...startedTools.flatMap(({ toolCallId, byCaller }) => byCaller ? [toolCallId] : []),
  ]);
  if (state.status !== 'running' || isWaitingForPerson(state)) return startedTools.some(({ toolCallId, goesOn }) => !goesOn && !waits.has(toolCallId));
  const open = openCalls(state);
  if (open.length > 0) return open.some(({ id }) => !waits.has(id));
  const waitsForHelpersBehind = Boolean(state.launchedTaskIds?.length) && afterDoneStep(state) === FINAL_RESPONSE_ACTION;
  return helperLanes(state).length === 0 && !waitsForHelpersBehind;
}

/** The times FLUJO ended in the last hour while this run worked and got no further, with this one. */
function cutOffsHere(state: SharedState): number[] {
  const { cutOffs } = state.recovery!;
  const now = Date.now();
  const before = cutOffs?.after === lastDone(state) ? cutOffs?.at.filter((at) => at > now - AGAIN_AND_AGAIN.withinMs) ?? [] : [];
  return hadWorked(state) ? [...before, now] : before;
}

/** The run itself can be what ends FLUJO. */
const isCutOffAgainAndAgain = (state: SharedState): boolean =>
  Boolean(state.recovery) && hadWorked(state) && cutOffsHere(state).length >= AGAIN_AND_AGAIN.times;

const isUnderWay = (status: SharedState['status']): boolean => status === 'running' || status === 'awaiting_tool_approval';

async function settle(storageKey: StorageKey, state: SharedState): Promise<void> {
  const before = state.recovery!;
  await recoverMessagesFromLog(state);
  keepOwner(state, before);
  if (isFromTrash(before)) markFromTrash(state.recovery!);
  if (endAsLogged(state)) {
    await persistConversationState(storageKey, state);
    return;
  }
  const waited = state.status === 'awaiting_tool_approval' || isWaitingForPerson(state);
  bringWordsBack(state);
  if (await asksForNobody(state)) {
    await endLeftBehind(state);
    await persistConversationState(storageKey, state);
    return;
  }
  if (!await mayGoOn(state) && !isWaitingForPerson(state) && !state.pendingToolCalls?.length) {
    await commitRecoveryTransition(storageKey, state, ...await endInterrupted(state));
    return;
  }
  const cutOffs = cutOffsHere(state);
  const isTold = await keepForGoingOn(state);
  await bringHelpersAlong(state);
  parkWaitingChat(state);
  const isBroughtBack = isFromTrash(state.recovery);
  const lost = repairDanglingToolCalls(state, (isBroughtBack || state.recovery!.owner) && LOST_CALL_RESULT);
  if (!state.debugPendingAction && (!waited || isTold || lost.length > 0)) state.wasClosed = isBroughtBack ? 'deleted' : true;
  state.recovery!.cutOffs = { at: cutOffs, after: lastDone(state), isHeld: true };
  markOwnRun(state.recovery!);
  await commitRecoveryTransition(storageKey, state, isWaitingForPerson(state) ? 'paused' : 'running');
  log.info('Took over a run that was cut off', { conversationId: state.conversationId, asks: state.pendingInputs?.length ?? 0 });
}

async function settleWaiting(storageKey: StorageKey, state: SharedState): Promise<void> {
  await recoverMessagesFromLog(state);
  await bringHelpersAlong(state);
  markOwnRun(state.recovery!);
  await commitRecoveryTransition(storageKey, state, isWaitingForPerson(state) ? 'paused' : 'running');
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

/** What came next, when its last step was done and nothing had begun after it. */
function afterDoneStep({ recovery, messages }: SharedState): string | undefined {
  const { phase, action } = recovery?.currentCheckpoint ?? {};
  const last = messages.at(-1);
  const isAnswer = last?.role === 'assistant' && !last.tool_calls?.length;
  return phase === 'node:after' && action !== TOOL_CALL_ACTION && (action !== FINAL_RESPONSE_ACTION || isAnswer) ? action : undefined;
}

/** True when the AI has to look what became of a call. */
async function keepForGoingOn(state: SharedState): Promise<boolean> {
  const recovery = state.recovery!;
  state.pendingInputs ??= [];
  const next = afterDoneStep(state);
  if (!next) recovery.currentCheckpoint = recovery.lastSafeCheckpoint;
  state.currentNodeId = recovery.currentCheckpoint?.nodeId ?? state.currentNodeId;
  if (next) {
    state.debugPendingAction = { action: next, nodeId: state.currentNodeId, phase: 'after-model' };
    state.wasClosed = undefined;
  }
  const ask = await askOf(state);
  state.callsElsewhere = openCalls(state).flatMap(({ id, function: call }) =>
    state.linkedCalls?.[id] || waitsForLinkedCall(state, call) || (ask && isAskersTool(call.name, ask, state.toolNameMap)) ? [id] : []);
  const waits = new Set([
    ...state.pendingInputs.map(({ toolCallId }) => toolCallId), ...Object.keys(state.helperCalls ?? {}), ...(state.callsElsewhere ?? []),
  ]);
  const began = new Map(recovery.startedTools?.map((tool) => [tool.toolCallId, tool]));
  const open = openCalls(state).filter(({ id }) => !waits.has(id));
  const goOn = new Set(recovery.startedTools?.flatMap(({ toolCallId, goesOn }) => goesOn && !waits.has(toolCallId) && !state.linkedCalls?.[toolCallId] ? [toolCallId] : []));
  const unknown = [...open, ...toolCalls(state).filter(({ id }) => goOn.has(id))].filter(({ id }) => began.has(id));
  const isTold = await settleCutOffCalls(state, unknown, began);
  const cutOff = state.pendingInputs.flatMap((input) => input.kind === 'approval' && input.cutOff && !input.helper ? [input.toolCall] : []);
  if (cutOff.length > 0) markCallsCutOff(state, cutOff);
  const { staticHold: hold } = state;
  if (hold && !waits.has(hold.toolCallId)) {
    if (hasResult(state, hold.toolCallId) || !open.some(({ id }) => id === hold.toolCallId)) hold.decision ??= 'ended';
    else if (!began.has(hold.toolCallId)) hold.decision ??= 'approved';
  }
  recovery.startedTools = undefined;
  return isTold;
}

const helperLanes = ({ subflowInvocations = {} }: SharedState): SubflowInvocationLane[] => Object.values(subflowInvocations)
  .flatMap(({ lanes }) => lanes).filter(({ status, conversationId }) => conversationId && (status === 'running' || status === 'waiting'));

/** Each helper it waited for goes on with it, from where that one stopped. It asks what they ask, and nothing they have an answer to. */
async function bringHelpersAlong(state: SharedState): Promise<void> {
  const open = new Set(openCalls(state).map(({ id }) => id));
  const helpers: Array<{ id: string; toolCallId?: string; lane?: SubflowInvocationLane }> = [
    ...Object.entries(state.helperCalls ?? {}).flatMap(([toolCallId, id]) => open.has(toolCallId) ? [{ id, toolCallId }] : []),
    ...helperLanes(state).map((lane) => ({ id: lane.conversationId, lane })),
  ];
  for (const { id, toolCallId, lane } of helpers) {
    const saved = await loadConversationFile<SharedState | undefined>(id, undefined);
    if (saved) lendExecutionAuthority(saved, state.executionAuthority);
    const helper = saved && await takeOver(`conversations/${id}` as StorageKey, saved, true);
    if (!helper) continue;
    if (lane) lane.status = 'waiting';
    state.pendingInputs = state.pendingInputs?.filter((input) => input.helper?.conversationId !== id || helper.pendingInputs?.some((open) => open.id === input.id));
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

async function waitsForProgram(state: SharedState): Promise<boolean> {
  const byCaller = new Set(state.recovery?.startedTools?.flatMap((tool) => tool.byCaller ? [tool.toolCallId] : []));
  const open = openCalls(state);
  return open.length > 0 && open.every(({ id }) => byCaller.has(id)) && await askOf(state) === undefined;
}

/** The run does not go on by itself. The person sees where it stopped and decides, unless it is the run of a forgotten helper. */
async function endInterrupted(state: SharedState): Promise<[RecoveryClassification, Parameters<typeof setRecoveryTransition>[2]?]> {
  const isAgain = isCutOffAgainAndAgain(state);
  if (state.recovery) state.recovery.cutOffs = undefined;
  state.status = 'error';
  state.isCancelled = await isForgotten(state);
  state.lastResponse = { success: false, error: isAgain ? AGAIN_AND_AGAIN_TEXT : 'Execution was interrupted before it reached a terminal boundary.' };
  if (state.isCancelled) return ['cancelled'];
  if (await waitsForProgram(state)) state.recovery!.waitsForProgram = true;
  return ['interrupted', {
    failure: isAgain
      ? { category: 'interrupted_again_and_again', message: AGAIN_AND_AGAIN_TEXT, retryable: false }
      : { category: 'unclean_process_interruption', message: 'The process that owned this run is no longer active.', retryable: false },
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
