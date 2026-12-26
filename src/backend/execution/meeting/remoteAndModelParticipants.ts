import { a2aPeerIsThere } from '@/backend/services/a2a/peers';
import { fleetFetch } from '@/backend/services/fleet/client';
import { problemFrom } from '@/backend/services/fleet/errors';
import { isPassingProblem } from '@/backend/services/ultrateam/remoteMembers';
import { modelChatFlow } from '@/backend/services/ultrateam/teamChat';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { latestAssistantMedia } from '@/backend/execution/flow/conversationMessages';
import { finalAnswerOfTurn } from '@/backend/execution/flow/finishAnswer';
import { runFlow, type FlowRunResult } from '@/backend/execution/flow/runFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { hasAllAnswers } from '@/backend/execution/flow/pendingInputs';
import type { FlowExecutionAuthority, SharedState } from '@/backend/execution/flow/types';
import { deleteCopiedChat, loadCopiedChat } from '@/backend/services/meetings/store';
import { chatAbove } from './participantTargets';
import { modelService } from '@/backend/services/model';
import { A2A_UNREACHABLE_STATUS } from '@/shared/a2aModels';
import { FLEET_UNREACHABLE_STATUS, type FleetRunInfo } from '@/shared/fleetModels';
import type { ApprovalLevel } from '@/shared/types/approval';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent, UsageTotals } from '@/shared/types/execution/events';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { MeetingParticipant, MeetingRecord, MeetingRound, MeetingToolAction } from '@/shared/types/meeting';
import { createLogger } from '@/utils/logger';
import { getStartNodeId } from '@/utils/shared/getStartNode';

const log = createLogger('backend/execution/meeting/remoteAndModelParticipants');

export interface ParticipantTurnOutcome {
  participantId: string;
  turnId: string;
  content: string;
  media?: ModelMediaPart[];
  actions: MeetingToolAction[];
  usage?: UsageTotals;
  /** Where a Fleet model ran this turn. */
  fleetRun?: FleetRunInfo;
  error?: string;
  /** When its AI can be asked again, if that is why there is no answer. */
  triesAgainAt?: number;
}

/** How long a turn somewhere else may show nothing before FLUJO asks whether that machine or program is still there. */
const QUIET_BEFORE_ASKING_MS = 60_000;

/**
 * How long a meeting waits for a participant whose machine is gone. Then it goes on without it, and continuing the
 * meeting asks it again. A second opinion waits until the answer comes or the person stops it, and one that answers
 * may always work as long as it needs.
 */
export const GONE_BEFORE_GOING_ON_MS = 30 * 60_000;

export function textFromMessage(message: FlujoChatMessage): string {
  if (typeof message.content === 'string') return message.content.trim();
  if (!Array.isArray(message.content)) return '';
  return message.content
    .map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

/**
 * What a finished participant run contributes: its last answer, or the reason there is none. An answer whose run waits
 * for a person carries that reason in its own words, so the other participants and the chat it came from do not take
 * half an answer for a whole one.
 */
export function participantTurnOutcome(
  result: Pick<FlowRunResult, 'status' | 'messages' | 'sharedState' | 'usage' | 'error'>,
  previousIds: ReadonlySet<string>,
  seat: { participantId: string; turnId: string },
): ParticipantTurnOutcome {
  const turn = result.messages.filter((message) => !previousIds.has(message.id));
  const answers = turn.filter((message) => message.role === 'assistant').reverse();
  const answer = finalAnswerOfTurn(turn, result.sharedState.handoffTargetTypes);
  const fleetRun = (answer ?? answers[0])?.fleetRun;
  if (result.status === 'error') {
    const error = result.error?.message ?? 'Participant flow failed.';
    if (!fleetRun) throw new Error(error);
    return { ...seat, content: '', actions: [], usage: result.usage, error, fleetRun };
  }
  const actions = [...(result.sharedState.meetingTurn?.actions ?? [])];
  const outcome: ParticipantTurnOutcome = {
    ...seat,
    content: answer ? textFromMessage(answer) : '',
    media: latestAssistantMedia(turn),
    actions,
    usage: result.usage,
    ...(fleetRun ? { fleetRun } : {}),
  };
  const reason = result.status === 'awaiting_tool_approval'
    ? 'This participant waits for a tool approval. Open its conversation to approve or reject the tool, then ask again.'
    : undefined;
  if (!reason) return outcome;
  if (!outcome.content && !outcome.media?.length && !actions.length) return { ...outcome, error: reason };
  return { ...outcome, content: [outcome.content, `[This answer is not finished: ${reason}]`].filter(Boolean).join('\n\n') };
}

export interface TurnBeforeRestart {
  messages: FlujoChatMessage[];
  /** The question is there already. */
  isAsked: boolean;
  /** The whole answer, which the meeting did not get any more. */
  answer?: ParticipantTurnOutcome;
  /** The person answered what this turn asked. It goes on from there, with what it already did in the meeting. */
  goesOnWith?: MeetingToolAction[];
}

/** What the conversation of a guest holds when its turn begins. Half an answer at the end is written anew. */
export async function turnBeforeRestart(
  saved: SharedState | undefined,
  participant: MeetingParticipant,
  contextMessageId: string,
  turnId: string,
): Promise<TurnBeforeRestart> {
  const messages = saved?.messages ?? await loadCopiedChat(participant.conversationId);
  const asked = messages.findIndex(({ id }) => id === contextMessageId);
  if (!saved || asked < 0) return { messages, isAsked: false };
  if (saved.status === 'completed') {
    const before = new Set(messages.slice(0, asked + 1).map(({ id }) => id));
    return { messages, isAsked: true, answer: participantTurnOutcome({ status: 'completed', messages, sharedState: saved }, before, { participantId: participant.id, turnId }) };
  }
  if (hasAllAnswers(saved) && saved.meetingTurn?.turnId === turnId) return { messages, isAsked: true, goesOnWith: saved.meetingTurn.actions };
  const last = messages.findLastIndex((message, index) => index === asked || message.role !== 'assistant' || Boolean(message.tool_calls?.length));
  return { messages: messages.slice(0, last + 1), isAsked: true };
}

/** What a run is given to read: the question and what came before it, or nothing new when it goes on with an answer. */
export const turnToRun = ({ messages, goesOnWith }: TurnBeforeRestart, added: readonly FlujoChatMessage[], startNodeId: string) => (goesOnWith
  ? { userTurn: false }
  : { messages: [...messages, ...added], processNodeId: startNodeId, userTurn: true });

/** After its first turn a participant has a chat of its own, which begins with the copy it started from. */
export const copiedChatIsUsed = (participant: MeetingParticipant): Promise<void> => deleteCopiedChat(participant.conversationId)
  .catch((error) => log.warn('A copied chat that is no longer needed could not be deleted', { conversationId: participant.conversationId, error }));

type Reachable = (reachable: boolean) => Promise<void>;

/** What the chat of a turn says about the machine or program that works on it: gone, back, or nothing. */
const saysReachable = (event: ExecutionEvent): boolean | undefined =>
  event.type === 'model:status' && (event.kind === A2A_UNREACHABLE_STATUS || event.kind === FLEET_UNREACHABLE_STATUS) ? event.state === 'back' : undefined;

/** Runs a turn of an agent of this FLUJO, whose AI may be on another machine, and says whether that one is there. */
export async function withAwayNotices<T>(conversationId: string, onReachable: Reachable, run: () => Promise<T>): Promise<T> {
  const unsubscribe = executionEventBus.subscribe(conversationId, (event) => {
    const reachable = saysReachable(event);
    if (reachable !== undefined) void onReachable(reachable).catch(() => undefined);
  });
  try {
    return await run();
  } finally {
    unsubscribe();
  }
}

/**
 * Runs a turn on another machine or in an outside agent. When nothing comes from it, FLUJO asks whether it is still
 * there, says so with `onReachable`, and ends the turn once it has been gone for `goOnAfterMs`.
 */
export async function withLivenessChecks<T>(
  turn: {
    conversationId: string;
    name: string;
    signal: AbortSignal;
    isThere: () => Promise<boolean>;
    onReachable: Reachable;
    goOnAfterMs?: number;
    quietMs?: number;
  },
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const quietMs = turn.quietMs ?? QUIET_BEFORE_ASKING_MS;
  const goOnAfterMs = turn.goOnAfterMs ?? Infinity;
  const gone = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let goneSince: number | undefined;
  let saidGone = false;
  let ended = false;
  const report = (reachable: boolean) => {
    if (reachable === (goneSince === undefined)) return;
    goneSince = reachable ? undefined : Date.now();
    void turn.onReachable(reachable).catch(() => undefined);
  };
  const listen = () => {
    clearTimeout(timer);
    if (ended) return;
    timer = setTimeout(() => { void ask(); }, quietMs);
    timer.unref?.();
  };
  const ask = async () => {
    const asked = timer;
    const isThere = await turn.isThere().catch(() => false);
    if (timer !== asked || ended) return;
    report(isThere);
    if (goneSince !== undefined && Date.now() - goneSince >= goOnAfterMs) {
      gone.abort(new Error(`${turn.name} could not be reached for ${Math.round(goOnAfterMs / 60_000)} minutes, so the meeting went on without it. Continue the meeting to ask it again.`));
      return;
    }
    listen();
  };
  const unsubscribe = executionEventBus.subscribe(turn.conversationId, (event) => {
    const reachable = saysReachable(event);
    if (reachable !== undefined) {
      saidGone = !reachable;
      report(reachable);
    }
    if (saidGone || event.type === 'model:status') return;
    report(true);
    listen();
  });
  listen();
  try {
    const result = await run(AbortSignal.any([turn.signal, gone.signal]));
    if (gone.signal.aborted) throw gone.signal.reason;
    return result;
  } catch (error) {
    throw gone.signal.aborted ? gone.signal.reason : error;
  } finally {
    ended = true;
    clearTimeout(timer);
    unsubscribe();
  }
}

const MACHINE_CHECK_MS = 30_000;

/** Whether a linked machine is there: any answer counts. One that is lost, such as one that is no longer linked, is not waited for either. */
async function machineIsThere(machineId: string): Promise<boolean> {
  try {
    const answer = await fleetFetch(machineId, '/v1/models', { background: true, timeoutMs: MACHINE_CHECK_MS });
    await answer.body?.cancel();
    return true;
  } catch (error) {
    return !isPassingProblem(problemFrom(error));
  }
}

export async function runModelParticipantTurn(params: {
  meeting: MeetingRecord;
  participant: MeetingParticipant;
  round: MeetingRound;
  turnId: string;
  buildMessages: (startNodeId: string, before: TurnBeforeRestart) => Promise<FlujoChatMessage[]>;
  /** The message that asks for this turn; a turn FLUJO was restarted in has it already. */
  contextMessageId: string;
  executionAuthority: FlowExecutionAuthority;
  abortSignal: AbortSignal;
  onReachable: Reachable;
  level: ApprovalLevel;
}): Promise<ParticipantTurnOutcome> {
  const { meeting, participant, round, turnId, buildMessages, contextMessageId, executionAuthority, abortSignal, onReachable, level } = params;
  const models = await modelService.loadModels();
  if (!models.some((model) => model.id === participant.modelId)) {
    if (participant.a2a) {
      throw new Error(`${participant.a2a.peerName ?? participant.name} is no longer connected to FLUJO. Connect it again, then ask again.`);
    }
    throw new Error(participant.fleet
      ? `"${participant.fleet.target}" of ${participant.fleet.machineName ?? 'the connected machine'} is no longer in the model list here. Use it again on the page Machines, then ask again.`
      : `The model of ${participant.name} is no longer in the model list. Add it again on the Models page, or ask somebody else, then ask again.`);
  }
  const flow = await modelChatFlow(participant.conversationId, participant.modelId!);
  const startNodeId = getStartNodeId(flow);
  if (!startNodeId) throw new Error(`The flow for ${participant.name} has no Start node.`);

  const existing = await loadConversationState(participant.conversationId);
  if (existing) {
    const owner = existing.meetingParticipant;
    if (owner?.meetingId !== meeting.id || owner.participantId !== participant.id) {
      throw new Error(
        `Conversation ${participant.conversationId} is already owned by another flow or meeting participant.`,
      );
    }
  }

  const before = await turnBeforeRestart(existing, participant, contextMessageId, turnId);
  if (before.answer) return before.answer;
  const previousMessages = before.messages;
  const previousIds = new Set(previousMessages.map((message) => message.id));
  const turnMessages = await buildMessages(startNodeId, before);
  const run = (signal: AbortSignal) => runFlow({
    flowDefinition: flow,
    conversationId: participant.conversationId,
    title: `${meeting.title} · ${participant.name}`,
    mode: 'conversation',
    ...turnToRun(before, turnMessages, startNodeId),
    flujo: true,
    requireApproval: level,
    // The turn waits for the answer, as it does for a question of the participant.
    approvalConversationId: participant.conversationId,
    debug: false,
    source: 'meeting',
    abortSignal: signal,
    executionAuthority,
    meetingParticipant: {
      protocolVersion: 1,
      meetingId: meeting.id,
      participantId: participant.id,
      participantName: participant.name,
      role: participant.role,
      ...(meeting.policy.controlsMode ? { controlsMode: meeting.policy.controlsMode } : {}),
      ...(meeting.policy.ultracode ? { ultracode: meeting.policy.ultracode } : {}),
      belongsTo: chatAbove(meeting),
    },
    meetingTurn: { turnId, roundId: round.id, actions: before.goesOnWith ?? [] },
  });
  const { fleet, a2a } = participant;
  const isThere = fleet ? () => machineIsThere(fleet.machineId) : a2a ? () => a2aPeerIsThere(a2a.peerId) : undefined;
  const result = isThere
    ? await withLivenessChecks({
        conversationId: participant.conversationId,
        name: participant.name,
        signal: abortSignal,
        isThere,
        onReachable,
        ...(meeting.mode === 'consult' ? {} : { goOnAfterMs: GONE_BEFORE_GOING_ON_MS }),
      }, run)
    : await run(abortSignal);
  const outcome = participantTurnOutcome(result, previousIds, { participantId: participant.id, turnId });
  if (!existing) await copiedChatIsUsed(participant);
  return outcome;
}
