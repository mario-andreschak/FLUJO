import { invokeA2APeer } from '@/backend/services/a2a';
import { fleetFetch } from '@/backend/services/fleet/client';
import { modelChatFlow } from '@/backend/services/ultrateam/teamChat';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { finalAnswerOfTurn } from '@/backend/execution/flow/finishAnswer';
import { runFlow, type FlowRunResult } from '@/backend/execution/flow/runFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { FlowExecutionAuthority } from '@/backend/execution/flow/types';
import { A2A_REMOTE_ID_LIMIT } from '@/backend/services/meetings/store';
import { modelService } from '@/backend/services/model';
import type { FleetRunInfo, FleetRunNotice } from '@/shared/fleetModels';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { UsageTotals } from '@/shared/types/execution/events';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type {
  MeetingA2AParticipantTarget, MeetingParticipant, MeetingRecord, MeetingRound, MeetingToolAction,
} from '@/shared/types/meeting';
import { getStartNodeId } from '@/utils/shared/getStartNode';

export interface ParticipantTurnOutcome {
  participantId: string;
  turnId: string;
  content: string;
  media?: ModelMediaPart[];
  actions: MeetingToolAction[];
  usage?: UsageTotals;
  /** The A2A conversation the next turn continues, and the task of it that waits for an answer. */
  a2aSession?: Pick<MeetingA2AParticipantTarget, 'remoteContextId' | 'remoteTaskId'>;
  /** Where a Fleet model ran this turn. */
  fleetRun?: FleetRunInfo;
  error?: string;
}

/**
 * How long a turn on another machine may show nothing before the meeting asks whether that machine is still there. It
 * goes on without a machine that is gone: the seat gets an error that says so, and continuing the meeting asks it
 * again. A machine that answers may work on, like an agent here, until the person stops the meeting.
 */
export const REMOTE_TURN_QUIET_MS = 30 * 60_000;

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
  'awaiting-approval': (machine) => `${machine} waits for a tool approval before it can answer. Open this run on ${machine} and approve or reject the tool there, then continue the meeting.`,
  stopped: (machine) => `The run was stopped on ${machine} before it answered. Continue the meeting to ask again.`,
  paused: (machine) => `The run is paused on ${machine}. Open it there to let it go on, then continue the meeting.`,
  'cut-off': (machine) => `The connection to ${machine} ended before its answer arrived. Continue the meeting to ask again.`,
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
    ? 'This participant waits for a tool approval. Open its conversation to approve or reject the tool, then continue the meeting.'
    : fleetRun?.notice && NO_ANSWER[fleetRun.notice]?.(fleetRun.machineName);
  if (!reason) return outcome;
  if (!outcome.content && !outcome.media?.length && !actions.length) return { ...outcome, error: reason };
  return { ...outcome, content: [outcome.content, `[This answer is not finished: ${reason}]`].filter(Boolean).join('\n\n') };
}

/** Runs a turn on another machine, and ends it when nothing came from it for `quietMs` and the machine is gone. */
export async function withQuietLimit<T>(
  turn: { conversationId: string; name: string; signal: AbortSignal; isThere: () => Promise<boolean>; quietMs?: number },
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const quietMs = turn.quietMs ?? REMOTE_TURN_QUIET_MS;
  const quiet = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  const heard = () => {
    clearTimeout(timer);
    if (ended) return;
    timer = setTimeout(() => { void askWhetherThere(); }, quietMs);
    timer.unref?.();
  };
  const askWhetherThere = async () => {
    const asked = timer;
    const isThere = await turn.isThere().catch(() => false);
    if (timer !== asked) return;
    if (isThere) {
      heard();
      return;
    }
    quiet.abort(new Error(
      `The machine of ${turn.name} cannot be reached, and nothing came from it for ${Math.round(quietMs / 60_000)} minutes, so the meeting went on without it. Continue the meeting to ask it again.`,
    ));
  };
  const unsubscribe = executionEventBus.subscribe(turn.conversationId, heard);
  heard();
  try {
    const result = await run(AbortSignal.any([turn.signal, quiet.signal]));
    if (quiet.signal.aborted) throw quiet.signal.reason;
    return result;
  } catch (error) {
    throw quiet.signal.aborted ? quiet.signal.reason : error;
  } finally {
    ended = true;
    clearTimeout(timer);
    unsubscribe();
  }
}

const MACHINE_CHECK_MS = 30_000;

/** Whether a linked machine answers at all now; any answer counts. */
async function machineIsThere(machineId: string): Promise<boolean> {
  const answer = await fleetFetch(machineId, '/v1/models', { background: true, timeoutMs: MACHINE_CHECK_MS });
  await answer.body?.cancel();
  return true;
}

export async function runModelParticipantTurn(params: {
  meeting: MeetingRecord;
  participant: MeetingParticipant;
  round: MeetingRound;
  turnId: string;
  buildMessages: (startNodeId: string, existingIds: ReadonlySet<string>) => Promise<FlujoChatMessage[]>;
  executionAuthority: FlowExecutionAuthority;
  abortSignal: AbortSignal;
}): Promise<ParticipantTurnOutcome> {
  const { meeting, participant, round, turnId, buildMessages, executionAuthority, abortSignal } = params;
  const models = await modelService.loadModels();
  if (!models.some((model) => model.id === participant.modelId)) {
    throw new Error(participant.fleet
      ? `"${participant.fleet.target}" of ${participant.fleet.machineName ?? 'the linked machine'} is no longer in the model list here. Use it again from the Fleet page, then continue the meeting.`
      : `The model of ${participant.name} is no longer in the model list. Add it again on the Models page, or add another participant, then continue the meeting.`);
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
  const turnMessages = await buildMessages(startNodeId, previousIds);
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
  const { fleet } = participant;
  const result = fleet
    ? await withQuietLimit({
        conversationId: participant.conversationId, name: participant.name, signal: abortSignal, isThere: () => machineIsThere(fleet.machineId),
      }, run)
    : await run(abortSignal);
  return participantTurnOutcome(result, previousIds, { participantId: participant.id, turnId });
}

/** The agent chooses these ids. One the meeting cannot save would fail the round for everybody, so it fails this turn. */
function assertSavableId(name: string, what: 'conversation' | 'task', id: string | undefined): void {
  if (!id || (id.trim() && id.trim().length <= A2A_REMOTE_ID_LIMIT)) return;
  throw new Error(
    `${name} answered with a ${what} id that is empty or longer than ${A2A_REMOTE_ID_LIMIT} characters, so its answer could not be used. Whoever runs that agent has to fix this; the meeting goes on without it.`,
  );
}

const FILES_NOT_SENT = '[This message included pictures or files. This A2A agent receives text only, so those attachments were not sent.]';

export async function runA2AParticipantTurn(params: {
  participant: MeetingParticipant;
  turnId: string;
  turnMessages: FlujoChatMessage[];
  abortSignal: AbortSignal;
}): Promise<ParticipantTurnOutcome> {
  const { participant, turnId, turnMessages, abortSignal } = params;
  const { peerId, skillId, remoteContextId, remoteTaskId } = participant.a2a!;
  const texts = turnMessages.map(textFromMessage);
  if (turnMessages.some((message) => message.media?.length)) texts.push(FILES_NOT_SENT);
  const invoked = await invokeA2APeer(
    peerId,
    { message: texts.filter(Boolean).join('\n\n'), skillId, contextId: remoteContextId, taskId: remoteTaskId },
    { signal: abortSignal, timeoutMs: REMOTE_TURN_QUIET_MS },
  );
  const a2aSession = { remoteContextId: invoked.contextId, remoteTaskId: invoked.state === 'input-required' ? invoked.taskId : undefined };
  assertSavableId(participant.name, 'conversation', a2aSession.remoteContextId);
  assertSavableId(participant.name, 'task', a2aSession.remoteTaskId);
  return { participantId: participant.id, turnId, content: invoked.answer.trim(), actions: [], a2aSession };
}
