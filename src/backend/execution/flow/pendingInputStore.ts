import type { StorageKey } from '@/shared/types/storage';
import { getConversationStates } from './conversationStateRegistry';
import { persistConversationState } from './persistConversationState';
import {
  abandonPendingInputs,
  addPendingInput,
  settlePendingInput,
  parkOldestWaitingConversation,
  type PendingInput,
  type PendingInputAnswer,
  type PendingInputOwner,
  type PendingInputResolution,
} from './pendingInputState';
import type { SharedState } from './types';
import { onRunSlotsFull } from './runAdmission';
import { cancelAllToolCalls } from './toolCancelRegistry';
import { parkPendingQuestions } from '@/backend/services/questionRegistry';

const keyOf = (conversationId: string) => `conversations/${conversationId}` as StorageKey;

const globalForPendingInputParking = globalThis as typeof globalThis & { __flujoPendingInputParking?: boolean };
if (!globalForPendingInputParking.__flujoPendingInputParking) {
  globalForPendingInputParking.__flujoPendingInputParking = true;
  onRunSlotsFull(() => parkOldestWaitingConversation(getConversationStates().values(), state => {
    const conversationId = state.conversationId;
    if (!conversationId) return false;
    let parked = parkPendingQuestions(conversationId) > 0;
    parked = cancelAllToolCalls(conversationId) > 0 || parked;
    if (state.logicalRunId && state.logicalRunId !== conversationId) {
      parked = cancelAllToolCalls(state.logicalRunId) > 0 || parked;
    }
    return parked;
  }));
}

async function stateOf(conversationId: string): Promise<SharedState> {
  const state = getConversationStates().get(conversationId);
  if (!state) throw new Error(`Conversation ${conversationId} was not found.`);
  return state;
}

async function save(conversationId: string, state: SharedState): Promise<void> {
  getConversationStates().set(conversationId, state);
  await persistConversationState(keyOf(conversationId), state);
}

export function pendingInputOwnerOf(state: SharedState, unattended = false): PendingInputOwner {
  if (state.meetingParticipant) {
    return {
      kind: 'meeting',
      meetingId: state.meetingParticipant.meetingId,
      participantId: state.meetingParticipant.participantId,
    };
  }
  if (state.personaAttribution) return { kind: 'persona', personaId: state.personaAttribution.personaId };
  if (state.subflowLane) {
    return {
      kind: 'helper',
      conversationId: state.subflowLane.conversationId ?? state.conversationId ?? '',
      helperId: state.subflowLane.parentNodeId,
    };
  }
  return unattended ? { kind: 'automation' } : { kind: 'model' };
}

export async function persistLiveApproval(
  conversationId: string,
  toolCall: import('openai').default.ChatCompletionMessageFunctionToolCall,
): Promise<SharedState> {
  const state = await stateOf(conversationId);
  return persistPendingInput(conversationId, {
    id: toolCall.id,
    kind: 'approval',
    toolCallId: toolCall.id,
    ...(state.logicalRunId ? { runId: state.logicalRunId } : {}),
    askedAt: Date.now(),
    askedBy: pendingInputOwnerOf(state),
    text: toolCall.function.name,
    toolCall,
  });
}

export async function persistElicitationPendingInput(
  conversationId: string,
  input: {
    id: string;
    toolCallId: string;
    runId?: string;
    node?: import('@/shared/types/execution/events').NodeRef;
    text: string;
    mode: 'form' | 'url';
    requestedSchema?: Record<string, unknown>;
    url?: string;
    serverName?: string;
    unattended?: boolean;
  },
): Promise<SharedState> {
  const state = await stateOf(conversationId);
  return persistPendingInput(conversationId, {
    id: input.id,
    kind: 'form',
    toolCallId: input.toolCallId,
    ...(input.runId ? { runId: input.runId } : {}),
    ...(input.node ? { node: input.node } : {}),
    askedAt: Date.now(),
    askedBy: pendingInputOwnerOf(state, input.unattended),
    text: input.text,
    mode: input.mode,
    ...(input.requestedSchema ? { requestedSchema: input.requestedSchema } : {}),
    ...(input.url ? { url: input.url } : {}),
    ...(input.serverName ? { serverName: input.serverName } : {}),
  });
}

export async function persistPendingInput(
  conversationId: string,
  input: PendingInput,
): Promise<SharedState> {
  const state = await stateOf(conversationId);
  addPendingInput(state, input);
  if (input.kind === 'approval'
    && !state.pendingToolCalls?.some(call => call.id === input.toolCall.id)) {
    state.pendingToolCalls = [...(state.pendingToolCalls ?? []), input.toolCall];
  }
  await save(conversationId, state);
  return state;
}

export async function persistPendingInputAnswer(
  conversationId: string,
  inputId: string,
  resolution: PendingInputResolution,
): Promise<{ state: SharedState; answer?: PendingInputAnswer }> {
  const state = await stateOf(conversationId);
  const answer = settlePendingInput(state, inputId, resolution);
  if (answer?.input.kind === 'approval') {
    state.pendingToolCalls = state.pendingToolCalls?.filter(call => call.id !== answer.input.toolCallId);
  }
  if (answer) await save(conversationId, state);
  return { state, answer };
}

export async function persistAbandonedPendingInputs(
  conversationId: string,
  state: SharedState,
  reason: 'stop' | 'delete',
): Promise<void> {
  abandonPendingInputs(state, reason);
  await save(conversationId, state);
}
