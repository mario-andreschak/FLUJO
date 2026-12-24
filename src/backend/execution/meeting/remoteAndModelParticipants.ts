import { setTimeout as pause } from 'node:timers/promises';
import { tryAgainMs } from '@/backend/services/a2a/client';
import { a2aPeerIsThere } from '@/backend/services/a2a/peers';
import { fleetFetch } from '@/backend/services/fleet/client';
import { problemFrom } from '@/backend/services/fleet/errors';
import { isPassingProblem } from '@/backend/services/ultrateam/remoteMembers';
import { modelChatFlow } from '@/backend/services/ultrateam/teamChat';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { finalAnswerOfTurn } from '@/backend/execution/flow/finishAnswer';
import { runFlow, type FlowRunResult } from '@/backend/execution/flow/runFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { FlowExecutionAuthority } from '@/backend/execution/flow/types';
import { modelService } from '@/backend/services/model';
import { A2A_UNREACHABLE_STATUS } from '@/shared/a2aModels';
import type { FleetRunInfo, FleetRunNotice } from '@/shared/fleetModels';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { UsageTotals } from '@/shared/types/execution/events';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { MeetingParticipant, MeetingRecord, MeetingRound, MeetingToolAction } from '@/shared/types/meeting';
import { getStartNodeId } from '@/utils/shared/getStartNode';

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
}

/** How long a turn somewhere else may show nothing before FLUJO asks whether that machine or program is still there. */
const QUIET_BEFORE_ASKING_MS = 60_000;

/**
 * How long a meeting waits for a participant whose machine is gone. Then it goes on without it, and continuing the
 * meeting asks it again. A second opinion waits until the answer comes or the person stops it, and one that answers
 * may always work as long as it needs.
 */
const GONE_BEFORE_GOING_ON_MS = 30 * 60_000;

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
  result: FlowRunResult,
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
    media: answers.find((message) => Boolean(message.media?.length))?.media,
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
 * Whether a linked machine is away and may come back; any answer counts as there. A machine that is no longer linked
 * is not away: waiting does not bring it back. `wake` wakes a machine that sleeps when it has nothing to do.
 */
async function machineIsAway(machineId: string, wake = false): Promise<boolean> {
  try {
    const answer = await fleetFetch(machineId, '/v1/models', { background: !wake, timeoutMs: MACHINE_CHECK_MS });
    await answer.body?.cancel();
    return false;
  } catch (error) {
    return isPassingProblem(problemFrom(error));
  }
}

/** Runs a turn on a linked machine. When the machine goes away before it has answered, it is asked again once it is back. */
async function runOnMachine(
  machineId: string,
  run: () => Promise<FlowRunResult>,
  signal: AbortSignal,
  report: (reachable: boolean) => void,
): Promise<FlowRunResult> {
  let tries = 0;
  for (;;) {
    const result = await run();
    const lost = result.status === 'error' || result.messages.findLast((message) => message.fleetRun)?.fleetRun?.notice === 'cut-off';
    if (!lost || signal.aborted || !(await machineIsAway(machineId))) return result;
    report(false);
    do {
      tries += 1;
      await pause(tryAgainMs(tries), undefined, { signal, ref: false });
    } while (await machineIsAway(machineId, true));
    report(true);
  }
}

export async function runModelParticipantTurn(params: {
  meeting: MeetingRecord;
  participant: MeetingParticipant;
  round: MeetingRound;
  turnId: string;
  buildMessages: (startNodeId: string, existingIds: ReadonlySet<string>) => Promise<FlujoChatMessage[]>;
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
      ? `"${participant.fleet.target}" of ${participant.fleet.machineName ?? 'the linked machine'} is no longer in the model list here. Use it again from the Fleet page, then ask again.`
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

  const previousMessages = existing?.messages ?? [];
  const previousIds = new Set(previousMessages.map((message) => message.id));
  const turnMessages = previousIds.has(contextMessageId) ? [] : await buildMessages(startNodeId, previousIds);
  const run = (signal: AbortSignal) => runFlow({
    flowDefinition: flow,
    conversationId: participant.conversationId,
    title: `${meeting.title} · ${participant.name}`,
    mode: 'conversation',
    messages: [...previousMessages, ...turnMessages],
    processNodeId: startNodeId,
    flujo: true,
    requireApproval: false,
    onApprovalRequired: 'fail',
    debug: false,
    userTurn: true,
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
    },
    meetingTurn: { turnId, roundId: round.id, actions: [] },
  });
  const { fleet, a2a } = participant;
  const isThere = fleet ? async () => !(await machineIsAway(fleet.machineId)) : a2a ? () => a2aPeerIsThere(a2a.peerId) : undefined;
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
  return participantTurnOutcome(result, previousIds, { participantId: participant.id, turnId });
}
