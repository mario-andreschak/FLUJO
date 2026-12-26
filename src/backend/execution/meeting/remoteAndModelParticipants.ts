import { setTimeout as pause } from 'node:timers/promises';
import { tryAgainMs } from '@/backend/services/a2a/client';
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
import type { FleetRunInfo, FleetRunNotice } from '@/shared/fleetModels';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { UsageTotals } from '@/shared/types/execution/events';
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

const NO_ANSWER: Partial<Record<FleetRunNotice, (machine: string) => string>> = {
  'awaiting-approval': (machine) => `${machine} waits for a tool approval before it can answer. Open this run on ${machine} and approve or reject the tool there, then ask again.`,
  stopped: (machine) => `The run was stopped on ${machine} before it answered. Ask again to get its answer.`,
  paused: (machine) => `The run is paused on ${machine}. Open it there to let it go on, then ask again.`,
  'cut-off': (machine) => `The connection to ${machine} ended before its answer arrived. Ask again to get it.`,
};

/**
 * What a finished participant run contributes: its last answer, or the reason there is none. An answer whose run did
 * not finish carries that reason in its own words, so the other participants and the chat it came from do not take
 * half an answer for a whole one.
 */
export function participantTurnOutcome(
  result: Pick<FlowRunResult, 'status' | 'messages' | 'sharedState' | 'usage' | 'error'>,
  previousIds: ReadonlySet<string>,
  seat: { participantId: string; turnId: string },
): ParticipantTurnOutcome {
  if (result.status === 'error') throw new Error(result.error?.message ?? 'Participant flow failed.');
  const turn = result.messages.filter((message) => !previousIds.has(message.id));
  const answers = turn.filter((message) => message.role === 'assistant').reverse();
  const answer = finalAnswerOfTurn(turn, result.sharedState.handoffTargetTypes);
  const fleetRun = (answer ?? answers[0])?.fleetRun;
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
    : fleetRun?.notice && NO_ANSWER[fleetRun.notice]?.(fleetRun.machineName);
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
    onReachable: (reachable: boolean) => Promise<void>;
    goOnAfterMs?: number;
    quietMs?: number;
  },
  run: (signal: AbortSignal, report: (reachable: boolean) => void) => Promise<T>,
): Promise<T> {
  const quietMs = turn.quietMs ?? QUIET_BEFORE_ASKING_MS;
  const goOnAfterMs = turn.goOnAfterMs ?? Infinity;
  const gone = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let goneSince: number | undefined;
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
    if (event.type === 'model:status') {
      if (event.kind === A2A_UNREACHABLE_STATUS) report(event.state === 'back');
      return;
    }
    report(true);
    listen();
  });
  listen();
  try {
    const result = await run(AbortSignal.any([turn.signal, gone.signal]), report);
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

/**
 * Whether a linked machine is there (any answer counts), away and may come back, or lost, such as one that is no longer
 * linked: waiting does not bring that one back. `wake` wakes a machine that sleeps when it has nothing to do.
 */
async function stateOfMachine(machineId: string, wake = false): Promise<'there' | 'away' | 'lost'> {
  try {
    const answer = await fleetFetch(machineId, '/v1/models', { background: !wake, timeoutMs: MACHINE_CHECK_MS });
    await answer.body?.cancel();
    return 'there';
  } catch (error) {
    return isPassingProblem(problemFrom(error)) ? 'away' : 'lost';
  }
}

/**
 * Runs a turn on a linked machine. When the machine goes away before it has answered, it is asked again once it is back;
 * when only the line broke, it is asked once more at once.
 */
async function runOnMachine(
  machineId: string,
  run: () => Promise<FlowRunResult>,
  signal: AbortSignal,
  report: (reachable: boolean) => void,
): Promise<FlowRunResult> {
  let tries = 0;
  let askedAgainWhileThere = false;
  for (;;) {
    const result = await run();
    const cutOff = result.messages.findLast((message) => message.fleetRun)?.fleetRun?.notice === 'cut-off';
    if (!(cutOff || result.status === 'error') || signal.aborted) return result;
    const state = await stateOfMachine(machineId);
    if (state !== 'away') {
      if (state === 'lost' || !cutOff || askedAgainWhileThere) return result;
      askedAgainWhileThere = true;
      continue;
    }
    report(false);
    do {
      tries += 1;
      await pause(tryAgainMs(tries), undefined, { signal, ref: false });
    } while (await stateOfMachine(machineId, true) === 'away');
    report(true);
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
  onReachable: (reachable: boolean) => Promise<void>;
}): Promise<ParticipantTurnOutcome> {
  const { meeting, participant, round, turnId, buildMessages, contextMessageId, executionAuthority, abortSignal, onReachable } = params;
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
    requireApproval: false,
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
  const isThere = fleet ? async () => await stateOfMachine(fleet.machineId) !== 'away' : a2a ? () => a2aPeerIsThere(a2a.peerId) : undefined;
  const result = isThere
    ? await withLivenessChecks({
        conversationId: participant.conversationId,
        name: participant.name,
        signal: abortSignal,
        isThere,
        onReachable,
        ...(meeting.mode === 'consult' ? {} : { goOnAfterMs: GONE_BEFORE_GOING_ON_MS }),
      }, (signal, report) => (fleet ? runOnMachine(fleet.machineId, () => run(signal), signal, report) : run(signal)))
    : await run(abortSignal);
  const outcome = participantTurnOutcome(result, previousIds, { participantId: participant.id, turnId });
  if (!existing) await copiedChatIsUsed(participant);
  return outcome;
}
