import { getA2APeer, invokeA2APeer, invokeFleetA2A, synthesizeFlowForModel } from '@/backend/services/a2a';
import { getLink } from '@/backend/services/fleet/links';
import { modelService } from '@/backend/services/model';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { FlowExecutionAuthority } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { UsageTotals } from '@/shared/types/execution/events';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type {
  CreateMeetingParticipantInput,
  MeetingParticipant,
  MeetingRecord,
  MeetingRound,
  MeetingToolAction,
} from '@/shared/types/meeting';
import { getStartNodeId } from '@/utils/shared/getStartNode';

function textFromMessage(message: FlujoChatMessage): string {
  if (typeof message.content === 'string') return message.content.trim();
  if (!Array.isArray(message.content)) return '';
  return message.content
    .map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

export async function validateExtendedParticipantTarget(
  participant: CreateMeetingParticipantInput,
): Promise<void> {
  if (participant.modelId) {
    const models = await modelService.loadModels();
    const wanted = participant.modelId.trim();
    const found = models.find(
      (m) =>
        m.id === wanted
        || m.displayName?.toLowerCase() === wanted.toLowerCase()
        || m.name?.toLowerCase() === wanted.toLowerCase(),
    );
    if (!found) {
      throw new Error(`Participant model ${wanted} was not found.`);
    }
    return;
  }

  if (participant.fleet) {
    const link = await getLink(participant.fleet.machineId);
    if (!link || link.revokedAt) {
      throw new Error(`Participant Fleet machine ${participant.fleet.machineId} is not linked.`);
    }
    return;
  }

  if (participant.a2a) {
    const peer = await getA2APeer(participant.a2a.peerId);
    if (!peer) {
      throw new Error(`Participant A2A agent ${participant.a2a.peerId} was not found.`);
    }
  }
}

export interface ExtendedTurnOutcome {
  participantId: string;
  turnId: string;
  content: string;
  media?: ModelMediaPart[];
  actions: MeetingToolAction[];
  usage?: UsageTotals;
  remoteContextId?: string;
  error?: string;
}

export async function runModelParticipantTurn(params: {
  meeting: MeetingRecord;
  participant: MeetingParticipant;
  round: MeetingRound;
  turnId: string;
  buildMessages: (startNodeId: string, existingIds: ReadonlySet<string>) => Promise<FlujoChatMessage[]>;
  executionAuthority: FlowExecutionAuthority;
  abortSignal: AbortSignal;
}): Promise<ExtendedTurnOutcome> {
  const { meeting, participant, round, turnId, buildMessages, executionAuthority, abortSignal } = params;
  const synthesized = await synthesizeFlowForModel(participant.modelId!, participant.conversationId);
  if ('error' in synthesized) {
    return {
      participantId: participant.id,
      turnId,
      content: '',
      actions: [],
      error: synthesized.error,
    };
  }
  const startNodeId = getStartNodeId(synthesized.flow);
  if (!startNodeId) {
    return {
      participantId: participant.id,
      turnId,
      content: '',
      actions: [],
      error: `Synthesized model flow for ${participant.modelId} has no Start node.`,
    };
  }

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
  const previousIds = new Set(previousMessages.map((m) => m.id));
  const turnMessages = await buildMessages(startNodeId, previousIds);

  const result = await runFlow({
    flowDefinition: synthesized.flow,
    conversationId: participant.conversationId,
    title: `${meeting.title} · ${participant.name}`,
    mode: 'conversation',
    messages: [...previousMessages, ...turnMessages],
    processNodeId: startNodeId,
    flujo: true,
    requireApproval: false,
    debug: false,
    userTurn: true,
    source: 'meeting',
    abortSignal,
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

  if (result.status === 'error') {
    throw new Error(result.error?.message ?? 'Model participant turn failed.');
  }

  const assistant = [...result.messages]
    .reverse()
    .find(
      (message) =>
        message.role === 'assistant'
        && !previousIds.has(message.id)
        && !message.tool_calls?.length
        && (Boolean(textFromMessage(message)) || Boolean(message.media?.length)),
    );
  const newMedia = [...result.messages]
    .reverse()
    .find(
      (message) =>
        message.role === 'assistant' && !previousIds.has(message.id) && Boolean(message.media?.length),
    )?.media;

  return {
    participantId: participant.id,
    turnId,
    content: assistant ? textFromMessage(assistant) : '',
    media: newMedia,
    actions: [...(result.sharedState.meetingTurn?.actions ?? [])],
    usage: result.usage,
  };
}

export async function runRemoteParticipantTurn(params: {
  meeting: MeetingRecord;
  participant: MeetingParticipant;
  turnId: string;
  turnMessages: FlujoChatMessage[];
  abortSignal: AbortSignal;
}): Promise<ExtendedTurnOutcome> {
  const { participant, turnId, turnMessages, abortSignal } = params;
  const promptText = turnMessages
    .map((m) => textFromMessage(m))
    .filter(Boolean)
    .join('\n\n');

  if (participant.fleet) {
    const invoked = await invokeFleetA2A(participant.fleet.machineId, {
      message: promptText,
      target: participant.fleet.target,
      targetKind: participant.fleet.targetKind,
      contextId: participant.fleet.remoteContextId,
      signal: abortSignal,
    });
    return {
      participantId: participant.id,
      turnId,
      content: invoked.answer.trim(),
      actions: [],
      remoteContextId: invoked.contextId,
    };
  }

  if (participant.a2a) {
    const invoked = await invokeA2APeer(
      participant.a2a.peerId,
      {
        message: promptText,
        skillId: participant.a2a.skillId,
        contextId: participant.a2a.remoteContextId,
      },
      { signal: abortSignal },
    );
    return {
      participantId: participant.id,
      turnId,
      content: invoked.answer.trim(),
      actions: [],
      remoteContextId: invoked.contextId,
    };
  }

  throw new Error(`Participant ${participant.id} has no remote target.`);
}
