// What a chat asks a person and waits for: questions, forms and approvals. Each one is saved with the
// chat the moment it is asked and ends only with an answer, a stop, a deletion or a new message
// (docs/architecture/human-input-waiting.md). A pause waits for an AI in the same way until its time comes.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type OpenAI from 'openai';
import { refusalText } from '@/shared/utils/refusalText';
import type { AskedCall, HeldToolCall, ToolDecision } from '@/shared/types/approval';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { CutOffCall } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { innerCall, toolAndAppOf, type StepFacts } from '@/shared/utils/stepLineOf';
import type { NodeRef } from '@/shared/types/execution/events';
import type { QuestionSpec } from '@/backend/services/questionRegistry';
import { createLogger } from '@/utils/logger';
import { addToolResult } from './conversationMessages';
import { getConversationStates } from './conversationStateRegistry';
import { pushStepNotice } from './flujoControlMessage';
import { resultsInChat } from './grownChat';
import { persistConversationAtRest, persistConversationState } from './persistConversationState';
import { offeredFunctionCallName } from './handlers/toolNamespace';
import { markOwnRun } from './runOwner';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/pendingInputs');

export type PendingInputAsker =
  | { kind: 'model' }
  | { kind: 'helper'; conversationId: string }
  | { kind: 'persona'; personaId: string }
  | { kind: 'meeting'; meetingId: string; participantId: string }
  | { kind: 'automation' };

interface PendingInputBase {
  id: string;
  /** The open tool call of this chat that gets the answer. A Subflow step that waits for its helper has none. */
  toolCallId?: string;
  runId?: string;
  node?: NodeRef;
  askedAt: number;
  askedBy: PendingInputAsker;
  text: string;
  /** On a chat that waits for a helper: its helper, and the chat that asked. The answer goes there. */
  helper?: { conversationId: string; askedIn: string };
}

export interface PendingQuestionInput extends PendingInputBase {
  kind: 'question';
  questions: QuestionSpec[];
}

export interface PendingFormInput extends PendingInputBase {
  kind: 'form';
  mode: 'form' | 'url';
  requestedSchema?: Record<string, unknown>;
  url?: string;
  serverName?: string;
}

export interface CallOnMachine {
  machineId: string;
  toolCallId: string;
}

export interface PendingApprovalInput extends PendingInputBase {
  kind: 'approval';
  /** The call a person decides on. A tool that calls other tools asks for each of them, so its id can differ from `toolCallId`. */
  toolCall: HeldToolCall;
  /** The call of an agent on a linked machine. That machine asks for the same approval. */
  standsFor?: CallOnMachine;
  /** This call was cut off while it ran. Only the person can find out whether it happened. */
  cutOff?: CutOffCall;
}

/** The AI takes no work before this time. Nobody has to answer: the chat goes on by itself then. */
export interface PendingPause extends PendingInputBase {
  kind: 'pause';
  resumesAt: number;
}

export type PendingInput = PendingQuestionInput | PendingFormInput | PendingApprovalInput | PendingPause;

type Unstamped<Input> = Input extends PendingInput ? Omit<Input, 'askedAt' | 'askedBy' | 'runId' | 'helper'> : never;
/** What the asking code knows; the chat, the time and who asks are added here. */
export type AskedInput = Unstamped<PendingInput>;

export interface PendingInputAnswer {
  inputId: string;
  kind: PendingInput['kind'];
  toolCallId?: string;
  action: 'answer' | 'decline' | 'accept' | 'cancel' | 'approve' | 'reject' | 'happened';
  value?: unknown;
  /** What the open tool call gets when the program that asked is gone. */
  toolResult: string;
  /** The tool got the answer and went on with it, so its call has a result of its own. */
  toolGoesOn?: true;
  /** With this answer the tool did not do its work. */
  toolFailed?: true;
  answeredAt: number;
  /** The linked machine the answer came from. */
  answeredOn?: string;
}

export type PendingInputResolution = Pick<PendingInputAnswer, 'action' | 'value' | 'toolResult' | 'toolGoesOn' | 'toolFailed' | 'answeredOn'>;

export function isWaitingForPerson(state: Pick<SharedState, 'pendingInputs'> | undefined): boolean {
  return Boolean(state?.pendingInputs?.length);
}

/** The chat stands still until an AI takes work again, and nobody is asked anything. Returns when it goes on. */
export function pausedUntil(state: Pick<SharedState, 'status' | 'pendingInputs' | 'pendingToolCalls'>): number | undefined {
  const waits = state.pendingInputs ?? [];
  const pauses = waits.filter((input) => input.kind === 'pause');
  if (state.status !== 'awaiting_tool_approval' || waits.length === 0 || pauses.length < waits.length || state.pendingToolCalls?.length) return undefined;
  return Math.min(...pauses.map(({ resumesAt }) => resumesAt));
}

function askerOf(state: SharedState): PendingInputAsker {
  if (state.meetingParticipant) {
    return { kind: 'meeting', meetingId: state.meetingParticipant.meetingId, participantId: state.meetingParticipant.participantId };
  }
  if (state.personaAttribution) return { kind: 'persona', personaId: state.personaAttribution.personaId };
  if (state.parentRunId) return { kind: 'helper', conversationId: state.conversationId ?? '' };
  return state.unattended ? { kind: 'automation' } : { kind: 'model' };
}

function parentOf(state: SharedState): SharedState | undefined {
  return state.parentRunId ? getConversationStates().get(state.parentRunId) : undefined;
}

interface WaitingParent {
  state: SharedState;
  /** The parent's open call that runs the helper; missing for a Subflow step. */
  toolCallId?: string;
  helperId: string;
}

/** The chat that waits for this helper right now, if one does. A helper working in the background has none. */
export function waitingParentOf(helper: SharedState): WaitingParent | undefined {
  const lane = helper.subflowLane;
  const parent = parentOf(helper);
  if (!lane || !parent || parent.status !== 'running' || !helper.conversationId) return undefined;
  const { toolCallId, invocationId } = lane;
  if (toolCallId) {
    const open = !parent.messages.some((message) => message.role === 'tool' && message.tool_call_id === toolCallId);
    return open ? { state: parent, toolCallId, helperId: helper.conversationId } : undefined;
  }
  const waits = invocationId && parent.subflowInvocations?.[invocationId]?.lanes
    .some((candidate) => candidate.conversationId === helper.conversationId && candidate.status === 'running');
  return waits ? { state: parent, helperId: helper.conversationId } : undefined;
}

/** Its open call or its step stands still until that helper has ended. */
export function waitsForHelper({ messages, helperCalls = {}, subflowInvocations = {} }: SharedState, helperId: string): boolean {
  return Object.entries(helperCalls).some(([call, helper]) => helper === helperId && !messages.some((message) => message.role === 'tool' && message.tool_call_id === call))
    || Object.values(subflowInvocations).some(({ lanes }) =>
      lanes.some((lane) => lane.conversationId === helperId && (lane.status === 'running' || lane.status === 'waiting')));
}

/** The chats a helper works for, nearest first. */
export function ancestorsOf(state: SharedState): SharedState[] {
  const chain = [state];
  for (let parent = parentOf(state); parent && !chain.includes(parent); parent = parentOf(parent)) chain.push(parent);
  return chain.slice(1);
}

/** The chat a run asks a person in. A helper that saves no chat still has one to ask in while it works for a saved chat. */
export function askingChatOf(state: SharedState | undefined): string | undefined {
  return state && ![state, ...ancestorsOf(state)].at(-1)!.ephemeral ? state.conversationId : undefined;
}

/**
 * Every chat that waits for this one asks only what is still open here. A crash can come between the saves of an answer.
 * Returns the chats this changed.
 */
export function dropAnsweredInputs(state: SharedState): SharedState[] {
  const isOpen = ({ id, helper }: PendingInput) => helper?.askedIn !== state.conversationId || state.pendingInputs?.some((open) => open.id === id);
  const stale = ancestorsOf(state).filter((chat) => chat.pendingInputs?.some((input) => !isOpen(input)));
  for (const chat of stale) chat.pendingInputs = chat.pendingInputs!.filter(isOpen);
  return stale;
}

/**
 * Another FLUJO with the same data sees by the time of the run that its copy of the chat is outdated. An agent with memory
 * holds the right to a chat only while it works there.
 */
async function save(state: SharedState): Promise<void> {
  state.updatedAt = Date.now();
  if (state.recovery) state.recovery.updatedAt = state.updatedAt;
  if (state.personaAttribution && !state.executionAuthority) await persistConversationAtRest(state.conversationId!, state);
  else await persistConversationState(`conversations/${state.conversationId}` as StorageKey, state);
}

/** A chat the disk does not take is saved as soon as there is room; the run that waits can be answered all the same. */
export async function saveChats(states: SharedState[]): Promise<void> {
  await Promise.all(states.map((state) => save(state).catch(async (error) => {
    log.warn('Could not save a chat that waits for a person yet', { conversationId: state.conversationId, error });
    const { saveChatLater } = await import('./saveChatLater');
    saveChatLater(state.conversationId, error);
  })));
}

/**
 * An answer brings a helper and the chats that wait for it to this FLUJO, given nearest first. The top one is saved first:
 * another FLUJO that sees the helper answered then sees too that it is not the one to go on with it.
 */
export async function saveAnswered(chats: SharedState[]): Promise<void> {
  for (const chat of chats.toReversed()) {
    if (chat.recovery) markOwnRun(chat.recovery);
    await saveChats([chat]);
  }
}

function add(state: SharedState, input: PendingInput): void {
  state.pendingInputs = [...(state.pendingInputs ?? []).filter((open) => open.id !== input.id), input];
}

/** A chat that waits for a helper asks what the helper asks. The answer goes to the chat that asked. */
export function addHelperInput(waiting: SharedState, input: PendingInput, helperId: string, toolCallId: string | undefined): PendingInput {
  const shown = { ...input, toolCallId, helper: { conversationId: helperId, askedIn: input.helper?.askedIn ?? helperId } };
  add(waiting, shown);
  return shown;
}

/**
 * A helper without a chat of its own gets one, and every chat that waits for it learns which chat that is.
 * Returns the chats that wait for it, nearest first, and those of all that changed.
 */
function connectHelper(state: SharedState): { waiting: WaitingParent[]; changed: SharedState[] } {
  const changed = new Set([state, ...ancestorsOf(state)].filter((chat) => chat.ephemeral));
  for (const chat of changed) chat.ephemeral = undefined;
  const waiting: WaitingParent[] = [];
  for (let parent = waitingParentOf(state); parent && !waiting.some((known) => known.state === parent!.state); parent = waitingParentOf(parent.state)) {
    const { state: chat, toolCallId, helperId } = parent;
    waiting.push(parent);
    if (!toolCallId || chat.helperCalls?.[toolCallId] === helperId) continue;
    chat.helperCalls = { ...chat.helperCalls, [toolCallId]: helperId };
    changed.add(chat);
  }
  return { waiting, changed: [...changed] };
}

/** Saves which chat a helper works in, so that it goes on there after a restart and does not begin again. */
export async function keepHelperChat(state: SharedState): Promise<void> {
  if (askingChatOf(state)) await saveChats(connectHelper(state).changed);
}

/**
 * Saves what a run asks a person, in its chat and in every chat that waits for this helper, before the
 * person sees it. A run without a saved chat only waits as long as it runs.
 */
export async function savePendingInput(state: SharedState | undefined, asked: AskedInput): Promise<void> {
  const askedIn = askingChatOf(state);
  if (!state || !askedIn) return;
  const { waiting, changed } = connectHelper(state);
  const input = structuredClone({
    ...asked, askedAt: Date.now(), askedBy: askerOf(state), ...(state.logicalRunId ? { runId: state.logicalRunId } : {}),
  }) as PendingInput;
  add(state, input);
  let shown = input;
  for (const parent of waiting) shown = addHelperInput(parent.state, shown, parent.helperId, parent.toolCallId);
  await saveChats([...new Set([state, ...waiting.map((parent) => parent.state), ...changed])]);
}

/** This call was cut off while it ran, and nobody knows whether it happened. An earlier approval of the call is used up. */
export function askWhetherItHappened(state: SharedState, toolCall: OpenAI.ChatCompletionMessageFunctionToolCall, cutOff: CutOffCall): void {
  state.pendingInputAnswers = state.pendingInputAnswers?.filter((answer) => answer.inputId !== toolCall.id);
  add(state, {
    kind: 'approval', id: toolCall.id, toolCallId: toolCall.id, toolCall, cutOff, askedAt: Date.now(), askedBy: askerOf(state),
    text: 'This was cut off while it ran. Did it happen?', ...(state.logicalRunId ? { runId: state.logicalRunId } : {}),
    ...(state.currentNodeId ? { node: { nodeId: state.currentNodeId } } : {}),
  });
}

export interface SettledInput {
  answer: PendingInputAnswer;
  first: boolean;
  /** The chats this changed, for the caller to save. */
  changed: SharedState[];
  /** Asks again, as if there had been no answer. */
  takeBack: () => void;
}

/** Takes one matter off the chat that asked and every chat that waits for it. The first answer counts: a second one gets it back. */
export function settlePendingInput(
  state: SharedState,
  inputId: string,
  resolution: PendingInputResolution,
): SettledInput | undefined {
  const answered = state.pendingInputAnswers?.find((answer) => answer.inputId === inputId);
  if (answered) return { answer: answered, first: false, changed: [], takeBack: () => undefined };
  const input = state.pendingInputs?.find((open) => open.id === inputId);
  if (!input) return undefined;
  const answer: PendingInputAnswer = {
    inputId, kind: input.kind, ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}), ...structuredClone(resolution), answeredAt: Date.now(),
  };
  const earlier = state.pendingInputAnswers;
  if (input.kind !== 'pause' || resolution.action === 'cancel') state.pendingInputAnswers = [...(earlier ?? []), answer];
  const changed = [state, ...ancestorsOf(state).filter((parent) => parent.pendingInputs?.some((open) => open.id === inputId))];
  const before = changed.map((chat) => chat.pendingInputs!);
  for (const chat of changed) {
    const left = chat.pendingInputs!.filter((open) => open.id !== inputId);
    // An empty list says that a parked chat has all its answers (hasAllAnswers).
    chat.pendingInputs = left.length > 0 || chat.status === 'awaiting_tool_approval' ? left : undefined;
  }
  const takeBack = () => {
    state.pendingInputAnswers = earlier;
    changed.forEach((chat, index) => { chat.pendingInputs = before[index]; });
  };
  return { answer, first: true, changed, takeBack };
}

export async function savePendingInputAnswer(
  state: SharedState | undefined,
  inputId: string,
  resolution: PendingInputResolution,
): Promise<SettledInput | undefined> {
  const settled = state && settlePendingInput(state, inputId, resolution);
  if (settled) await saveChats(settled.changed);
  return settled;
}

export function hasResult(state: SharedState, toolCallId: string): boolean {
  return state.messages.some((message) => message.role === 'tool' && message.tool_call_id === toolCallId);
}

/** The call as its app made it. An AI may get a different name for it. */
export function factsOfHeldCall(
  state: Pick<SharedState, 'toolNameMap'> | undefined,
  { asks, function: { name, arguments: args } }: HeldToolCall,
): StepFacts {
  const known = state?.toolNameMap?.[name];
  const called = known?.tool ?? name;
  const named = toolAndAppOf({ toolName: called });
  const { tool, app, appShownAs }: Pick<AskedCall, 'tool' | 'app' | 'appShownAs'> = asks ?? { tool: named.tool, app: known?.server ?? named.app };
  const given = tool === called ? args : innerCall({ toolName: called, arguments: args }).arguments;
  return { toolName: tool, app, appShownAs, arguments: given };
}

/** The tool as its app calls it. An AI gets a name of its own for it. */
export const plainToolName = (state: Pick<SharedState, 'toolNameMap'> | undefined, call: HeldToolCall): string =>
  factsOfHeldCall(state, call).toolName;

/** The result of an open call. One that had answered "still running" has its result already, so the AI hears of this one in a message. */
export function giveOpenCall(
  state: SharedState, { id, function: { name } }: OpenAI.ChatCompletionMessageFunctionToolCall, { content, toolFailed }: { content: string; toolFailed: boolean },
): FlujoChatMessage {
  if (hasResult(state, id)) return pushStepNotice(state, 'late_result', `This is about your call ${id} (${name}), which was still running: ${content}`);
  const result: FlujoChatMessage = {
    id: randomUUID(), role: 'tool', tool_call_id: id, content, ...(toolFailed ? { toolFailed: true } : {}), timestamp: Date.now(),
    ...(state.currentNodeId ? { processNodeId: state.currentNodeId } : {}),
  };
  addToolResult(state.messages, result);
  return result;
}

/** What an open tool call of a parked chat gets once the last thing it asked is answered. */
export function answerOpenCall(state: SharedState, toolCallId: string | undefined): FlujoChatMessage[] {
  if (!toolCallId || state.pendingInputs?.some((open) => open.toolCallId === toolCallId)) return [];
  const call = state.messages.flatMap((message) => message.role === 'assistant' ? message.tool_calls ?? [] : []).find(({ id }) => id === toolCallId);
  if (call?.type !== 'function') return [];
  const answers = (state.pendingInputAnswers ?? []).filter((answer) => answer.toolCallId === toolCallId);
  return [giveOpenCall(state, call, {
    content: answers.map(({ toolResult }) => toolResult).join('\n'), toolFailed: answers.some(({ toolFailed }) => toolFailed),
  })];
}

/** What a decision means for the open call. Once the program is gone, only the AI can make an allowed call again. */
export function approvalResult(
  { approved, said }: ToolDecision, { toolCall, toolCallId }: Pick<PendingApprovalInput, 'toolCall' | 'toolCallId'>, programIsGone = false,
): PendingInputResolution {
  const { name } = toolCall.function;
  const action = approved ? 'approve' : 'reject';
  if (!approved && toolCall.id === toolCallId) return { action, toolResult: refusalText(said), toolFailed: true };
  const theySaid = !approved && said ? ` They said: ${said}` : '';
  if (!programIsGone) return { action, toolResult: `The person ${approved ? 'allowed' : 'did not allow'} ${name}.${theySaid}`, toolGoesOn: true };
  return {
    action, toolFailed: true,
    toolResult: approved
      ? `The person allowed ${name}, but it did not run because FLUJO had to end this call while it waited. Make the same call again: nobody is asked a second time.`
      : `The person did not allow ${name}, so it did not run, and FLUJO had to end this call while it waited. Check what it already did before you call it again.${theySaid}`,
  };
}

const CUT_OFF_RESULTS = {
  approve: 'The person wants it done again. Make the same call again: nobody is asked a second time.',
  reject: 'Nobody knows whether it happened, and the person does not want it done again.',
  happened: 'The person says that it happened. Its output is lost. Go on from there and do not do it again.',
  cancel: 'Nobody knows whether it happened, and the person did not say. Look first what it has done. If you cannot find that out, ask them before you do it again.',
};

/** What a call that ended with FLUJO gets once the person decided about it, or went on without that. An approved one gets this only when FLUJO cannot run it itself. */
export function cutOffResult(action: keyof typeof CUT_OFF_RESULTS): PendingInputResolution {
  return { action, toolResult: `This call was cut off while it ran. ${CUT_OFF_RESULTS[action]}`, ...(action === 'happened' ? {} : { toolFailed: true }) };
}

function parsedArguments(args: string): unknown {
  try { return JSON.parse(args || '{}'); } catch { return args; }
}

/** Whether a person allowed exactly this call before FLUJO was restarted. It passes once. */
export async function takeAllowedCall(state: SharedState, name: string, args: Record<string, unknown>): Promise<boolean> {
  const allowed = state.allowedCalls?.findIndex((call) =>
    call.name === name && isDeepStrictEqual(parsedArguments(call.arguments), args)) ?? -1;
  if (allowed < 0) return false;
  state.allowedCalls = state.allowedCalls!.filter((_call, index) => index !== allowed);
  await save(state);
  return true;
}

/** What a call gets whose run ended first: the person's answer to it, or `interrupted` when the tool had gone on with that answer. */
export function resultOfLostCall(
  state: Pick<SharedState, 'pendingInputAnswers'>, toolCallId: string, interrupted: string,
): { content: string; toolFailed?: true } {
  const answers = (state.pendingInputAnswers ?? []).filter((answer) => answer.toolCallId === toolCallId);
  const last = answers.at(-1);
  if (last && !last.toolGoesOn) return { content: last.toolResult, ...(last.toolFailed ? { toolFailed: true } : {}) };
  return { content: [interrupted, ...answers.flatMap((answer) => answer.action === 'approve' ? [] : [answer.toolResult])].join('\n'), toolFailed: true };
}

/**
 * The chat stopped or went another way: nobody has to answer any more, and each open call gets this
 * result instead. A call that was cut off says so, whatever ended the question. Returns the helpers that asked, for the
 * caller to end them.
 */
export function dropPendingInputs(state: SharedState, toolResult = 'The person stopped the run without an answer.'): Array<{ conversationId: string }> {
  state.pendingInputAnswers = state.pendingInputAnswers?.filter(({ toolCallId }) => toolCallId && !resultsInChat(state.messages).has(toolCallId));
  const open = state.pendingInputs ?? [];
  for (const input of open) {
    settlePendingInput(state, input.id, input.kind === 'approval' && input.cutOff
      ? cutOffResult('cancel')
      : { action: 'cancel', toolResult, ...(input.kind === 'question' ? {} : { toolFailed: true }) });
  }
  state.pendingInputs = undefined;
  state.helperCalls = undefined;
  state.callsElsewhere = undefined;
  state.allowedCalls = undefined;
  return open.flatMap(({ helper }) => helper ? [{ conversationId: helper.conversationId }] : []);
}

/**
 * A run that waits ended without its answer: FLUJO needed the memory, restarted, or the AI program gave
 * up. The chat keeps what it asked and goes on in a new turn once a person answered.
 */
export function parkWaitingChat(state: SharedState): void {
  const held = state.status === 'awaiting_tool_approval' ? state.pendingToolCalls ?? [] : [];
  state.status = 'awaiting_tool_approval';
  const approvals = (state.pendingInputs ?? []).flatMap((input) => input.kind === 'approval' && !input.helper ? [input.toolCall] : []);
  const calls = [...held, ...approvals.filter(({ id }) => !held.some((call) => call.id === id))];
  state.pendingToolCalls = calls.length > 0 ? calls : undefined;
  const helpers = new Set((state.pendingInputs ?? []).flatMap(({ helper }) => helper ? [helper.conversationId] : []));
  for (const invocation of Object.values(state.subflowInvocations ?? {})) {
    for (const lane of invocation.lanes) {
      if (lane.status === 'running' && helpers.has(lane.conversationId)) lane.status = 'waiting';
    }
  }
  state.lastResponse = undefined;
  state.lastError = undefined;
  state.errorEventEmitted = false;
}

/** The chat stands still until the person says whether something happened, or writes. No run goes on by itself before that. */
export function asksWhetherItHappened(state: Pick<SharedState, 'status' | 'pendingInputs'>): boolean {
  return state.status === 'awaiting_tool_approval' && Boolean(state.pendingInputs?.some((input) => input.kind === 'approval' && input.cutOff));
}

/** A parked chat whose questions all have their answer, and whose run did not go on yet. */
export function hasAllAnswers(state: Pick<SharedState, 'status' | 'pendingInputs' | 'pendingToolCalls'>): boolean {
  return state.status === 'awaiting_tool_approval' && Boolean(state.pendingInputs) && !isWaitingForPerson(state) && !state.pendingToolCalls?.length;
}

/** What a person is told of a chat: one that needs nobody goes on by itself, also while it waits for a free place or for its AI. */
export function shownStatus(state: Omit<SharedState, 'messages'>): SharedState['status'] {
  return hasAllAnswers(state) || pausedUntil(state) !== undefined ? 'running' : state.status;
}

/** The run of an answered chat goes on, first with the helpers and the linked machines it called and waited for. */
export function continueAnsweredChat(state: SharedState): void {
  if (!hasAllAnswers(state)) return;
  const answered = new Set(state.messages.flatMap((message) => message.role === 'tool' ? [message.tool_call_id] : []));
  const goOn = state.messages.flatMap((message) => message.role === 'assistant' ? (message.tool_calls ?? []).flatMap((call) => {
    if (call.type !== 'function' || answered.has(call.id) || !(state.helperCalls?.[call.id] || state.callsElsewhere?.includes(call.id))) return [];
    const name = state.offeredToolNames?.includes(call.function.name)
      ? call.function.name
      : offeredFunctionCallName(state.toolNameMap, call.function.name, message.mcpToolCalls?.[call.id]);
    return [name === call.function.name ? call : { ...call, function: { ...call.function, name } }];
  }) : []);
  state.pendingInputs = undefined;
  state.callsElsewhere = undefined;
  state.debugPendingToolCalls = goOn.length > 0 ? goOn : undefined;
  state.status = 'running';
  state.resumesPausedRun = true;
}
