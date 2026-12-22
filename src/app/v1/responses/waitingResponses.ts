import os from 'node:os';
import { LIVE_APPROVAL_WAIT_MS } from '@/backend/execution/flow/toolApprovalGate';
import type { OpenFleetStep } from '@/shared/openaiResponses/fleetSteps';
import type { ResponseObject } from '@/shared/openaiResponses/wire';
import { getCurrentWorkspace } from '@/utils/workspace';
import type { ExternalChatTurn } from '../chat/completions/externalChatContinuity';

/**
 * The responses FLUJO keeps so a caller can continue them with `previous_response_id` (#1954): only those that end
 * waiting for the caller, because the model called a tool the caller offered, or because a Fleet run here waits for a
 * person's approval. Nothing else is kept. A kept response is forgotten once the caller's continuation got its answer
 * started, or when the caller cancels it, after the wait a run gives its caller, or, the least recently used first,
 * when more responses wait than this machine keeps. A continuation that fails before its answer starts leaves the
 * response kept, so the caller can send it again. A caller whose response is gone sends the whole conversation again,
 * which every waiting run can continue from.
 */

export interface WaitingFleetRun {
  /** The linked machine that asked; only it may continue or cancel the response. */
  peerId: string;
  /** The conversation here the run belongs to. */
  conversationId?: string;
  /** Tool steps of the run here still without a result, so the next response can finish them. */
  openSteps: OpenFleetStep[];
}

export interface WaitingResponse {
  id: string;
  workspace: string;
  model: string;
  /** The whole conversation so far as Responses input items, this response's answer and tool calls included. */
  input: unknown[];
  /** The caller tool calls the response waits for. */
  callIds: string[];
  /** The conversation here a flow run that waits belongs to. */
  conversationId?: string;
  fleet?: WaitingFleetRun;
  /** The chat app's turn this response is part of: when the turn ends, its whole answer is remembered with it. */
  turn?: ExternalChatTurn;
  /** What the turn answered so far, over every response of it. */
  answered: string;
  /** Where this response's answer stopped in the run's events: the continuation's answer starts right after it. */
  resumeSeq?: number;
  expiresAt: number;
}

const BYTES_PER_KEPT_RESPONSE = 128 * 1024 * 1024;

/** How many waiting responses this machine keeps: more with more memory, never fewer than eight. */
export function waitingResponseCapacity(totalMemory = os.totalmem()): number {
  return Math.max(8, Math.floor(totalMemory / BYTES_PER_KEPT_RESPONSE));
}

const kept = new Map<string, WaitingResponse>();

function forgetExpired(now: number): void {
  for (const [id, entry] of kept) if (entry.expiresAt <= now) kept.delete(id);
}

/** Output items a later request sends back as history: the answer and the caller's tool calls, not this machine's steps. */
function historyItemsOf(response: ResponseObject): unknown[] {
  return response.output.filter(item => item.type === 'message' || item.type === 'function_call' || item.type === 'custom_tool_call');
}

/** The text a response answered. */
export function answeredText(response: ResponseObject): string {
  return response.output.flatMap(item => (item.type === 'message' ? item.content.map(part => part.text) : [])).join('');
}

/** Keeps a response that ended waiting for its caller; any other response is not kept. */
export function rememberWaitingResponse(input: {
  response: ResponseObject;
  requestInput: readonly unknown[];
  conversationId?: string;
  fleet?: WaitingFleetRun;
  turn?: ExternalChatTurn;
  answeredBefore?: string;
  resumeSeq?: number;
}): boolean {
  const { response } = input;
  const callIds = response.output.flatMap(item => (item.type === 'function_call' || item.type === 'custom_tool_call' ? [item.call_id] : []));
  const asksApproval = Boolean(input.fleet) && response.output.some(item => item.type === 'mcp_approval_request');
  if (response.status !== 'completed' || (!callIds.length && !asksApproval)) return false;
  const now = Date.now();
  forgetExpired(now);
  kept.set(response.id, {
    id: response.id,
    workspace: getCurrentWorkspace(),
    model: response.model,
    input: [...input.requestInput, ...historyItemsOf(response)],
    callIds,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(input.fleet ? { fleet: input.fleet } : {}),
    ...(input.turn ? { turn: input.turn } : {}),
    answered: (input.answeredBefore ?? '') + answeredText(response),
    ...(input.resumeSeq !== undefined ? { resumeSeq: input.resumeSeq } : {}),
    expiresAt: now + LIVE_APPROVAL_WAIT_MS,
  });
  keepWithinCapacity();
  return true;
}

function keepWithinCapacity(): void {
  const capacity = waitingResponseCapacity();
  for (const id of kept.keys()) {
    if (kept.size <= capacity) break;
    kept.delete(id);
  }
}

/**
 * The waiting response `id`, when this caller may continue or cancel it: same workspace, and for a Fleet run the
 * same linked machine. Anyone else is told it does not exist.
 */
export function findWaitingResponse(id: string, caller: { peerId?: string | null } = {}): WaitingResponse | undefined {
  forgetExpired(Date.now());
  const entry = kept.get(id);
  if (!entry || entry.workspace !== getCurrentWorkspace()) return undefined;
  if (entry.fleet && entry.fleet.peerId !== caller.peerId) return undefined;
  kept.delete(id);
  kept.set(id, entry);
  return entry;
}

/** Keeps a response again that a continuation took (forgot) and then failed before its answer started. */
export function restoreWaitingResponse(entry: WaitingResponse): void {
  if (entry.expiresAt <= Date.now() || kept.has(entry.id)) return;
  kept.set(entry.id, entry);
  keepWithinCapacity();
}

export function forgetWaitingResponse(id: string): void {
  kept.delete(id);
}

/**
 * The chat app's turn a continued response is part of, for the run that continues it: when the run ends, the whole
 * answer of the turn is remembered, so the app's next message finds the conversation.
 */
export function continuedTurn(waiting: WaitingResponse): ExternalChatTurn | undefined {
  const turn = waiting.turn;
  if (!turn) return undefined;
  return { ...turn, remember: (reply, conversationId, lastMessageId) => turn.remember(waiting.answered + reply, conversationId, lastMessageId) };
}

/** The request input as Responses items: a plain string is one message of the person. */
export function inputItemsOf(input: unknown): unknown[] {
  if (typeof input === 'string') return [{ type: 'message', role: 'user', content: input }];
  return Array.isArray(input) ? input : [];
}
