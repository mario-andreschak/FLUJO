import type OpenAI from 'openai';
import type { QuestionSpec } from '@/backend/services/questionRegistry';
import type { NodeRef } from '@/shared/types/execution/events';
import type { SharedState } from './types';

export type PendingInputOwner =
  | { kind: 'model' }
  | { kind: 'helper'; conversationId: string; helperId?: string }
  | { kind: 'persona'; personaId?: string }
  | { kind: 'meeting'; meetingId: string; participantId?: string }
  | { kind: 'automation' };

interface PendingInputBase {
  id: string;
  toolCallId: string;
  runId?: string;
  node?: NodeRef;
  askedAt: number;
  askedBy: PendingInputOwner;
  text: string;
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

export interface PendingApprovalInput extends PendingInputBase {
  kind: 'approval';
  toolCall: OpenAI.ChatCompletionMessageFunctionToolCall;
}

export type PendingInput = PendingQuestionInput | PendingFormInput | PendingApprovalInput;

export interface PendingInputAnswer {
  inputId: string;
  input: PendingInput;
  action: 'answer' | 'decline' | 'accept' | 'cancel' | 'approve' | 'reject';
  value?: unknown;
  toolResult: string;
  answeredAt: number;
  effectClaimedAt?: number;
}

export type PendingInputResolution = Omit<PendingInputAnswer, 'inputId' | 'input'>;

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function addPendingInput(state: SharedState, input: PendingInput): PendingInput {
  const answered = state.pendingInputAnswers?.find(entry => entry.inputId === input.id);
  if (answered) return answered.input;
  const existing = state.pendingInputs?.find(entry => entry.id === input.id);
  if (existing) return existing;
  const saved = copy(input);
  state.pendingInputs = [...(state.pendingInputs ?? []), saved];
  state.status = 'waiting';
  state.updatedAt = Date.now();
  return saved;
}

export function settlePendingInput(
  state: SharedState,
  inputId: string,
  resolution: PendingInputResolution,
): PendingInputAnswer | undefined {
  const answered = state.pendingInputAnswers?.find(entry => entry.inputId === inputId);
  if (answered) return answered;
  const input = state.pendingInputs?.find(entry => entry.id === inputId);
  if (!input) return undefined;
  const answer: PendingInputAnswer = { inputId, input: copy(input), ...copy(resolution) };
  state.pendingInputAnswers = [...(state.pendingInputAnswers ?? []), answer];
  state.pendingInputs = state.pendingInputs?.filter(entry => entry.id !== inputId);
  if (state.pendingInputs?.length === 0) {
    state.pendingInputs = [];
    state.pendingInputParkRequestedAt = undefined;
    if (state.status === 'waiting') state.status = 'running';
  }
  state.updatedAt = Date.now();
  return answer;
}

export function abandonPendingInputs(state: SharedState, _reason: 'stop' | 'delete'): void {
  state.pendingInputs = [];
  state.pendingInputParkRequestedAt = undefined;
  if (state.status === 'waiting') state.status = 'running';
  state.updatedAt = Date.now();
}

export function claimPendingInputEffect(
  state: SharedState,
  inputId: string,
): PendingInputAnswer | undefined {
  const answer = state.pendingInputAnswers?.find(entry => entry.inputId === inputId);
  if (!answer || answer.input.kind !== 'approval' || answer.action !== 'approve' || answer.effectClaimedAt) {
    return undefined;
  }
  answer.effectClaimedAt = Date.now();
  state.updatedAt = answer.effectClaimedAt;
  return answer;
}

export function waitingConversationToPark(states: Iterable<SharedState>): SharedState | undefined {
  let selected: SharedState | undefined;
  let oldest = Number.POSITIVE_INFINITY;
  for (const state of states) {
    const askedAt = Math.min(...(state.pendingInputs ?? []).map(input => input.askedAt));
    if (askedAt < oldest) {
      selected = state;
      oldest = askedAt;
    }
  }
  return selected;
}

export function parkOldestWaitingConversation(
  states: Iterable<SharedState>,
  park: (state: SharedState) => boolean,
): boolean {
  const candidates = [...states]
    .filter(state => (state.pendingInputs?.length ?? 0) > 0)
    .sort((a, b) => Math.min(...a.pendingInputs!.map(input => input.askedAt))
      - Math.min(...b.pendingInputs!.map(input => input.askedAt)));
  for (const state of candidates) {
    state.pendingInputParkRequestedAt = Date.now();
    if (park(state)) return true;
    state.pendingInputParkRequestedAt = undefined;
  }
  return false;
}
