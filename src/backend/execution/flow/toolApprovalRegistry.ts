import type OpenAI from 'openai';
import { randomUUID } from 'crypto';
import { workspaceCacheKey } from '@/utils/workspace';
import { persistPendingInputAnswer } from './pendingInputStore';

/** Live delivery mailboxes for saved approvals owned by self-orchestrating adapters. */
interface PendingApproval {
  conversationId: string;
  toolCall: OpenAI.ChatCompletionMessageFunctionToolCall;
  resolve: (approved: boolean) => void;
  /** Opaque id the approval inbox lists for this one call (#1284); it stops working once the call is answered. */
  receipt: string;
  createdAt: number;
}

/** A live wait as the approval inbox lists it: ids, tool name and times, never arguments. */
export interface LiveApprovalListing {
  receipt: string;
  conversationId: string;
  toolCall: { id: string; name: string };
  createdAt: number;
}

const globalForRegistry = globalThis as typeof globalThis & {
  __flujoToolApprovals?: Map<string, Map<string, PendingApproval>>;
};
const registry: Map<string, Map<string, PendingApproval>> =
  globalForRegistry.__flujoToolApprovals ?? (globalForRegistry.__flujoToolApprovals = new Map());

/** Register a tool call awaiting approval, keyed by conversation + tool-call id. Returns its inbox receipt. */
export function registerPendingApproval(
  conversationId: string,
  toolCall: OpenAI.ChatCompletionMessageFunctionToolCall,
  resolve: (approved: boolean) => void,
): string {
  const key = workspaceCacheKey(conversationId);
  let perConv = registry.get(key);
  if (!perConv) {
    perConv = new Map();
    registry.set(key, perConv);
  }
  const receipt = `apr_${randomUUID()}`;
  perConv.set(toolCall.id, { conversationId, toolCall, resolve, receipt, createdAt: Date.now() });
  return receipt;
}

/**
 * Resolve a pending approval (approve/reject). Returns true if a matching pending
 * call existed — the `/respond` route uses this to distinguish an in-request
 * agentic approval (just unblock) from the normal pause/resume flow.
 */
export function resolvePendingApproval(
  conversationId: string,
  toolCallId: string,
  approved: boolean,
): boolean {
  const key = workspaceCacheKey(conversationId);
  const perConv = registry.get(key);
  const pending = perConv?.get(toolCallId);
  if (!perConv || !pending) return false;
  perConv.delete(toolCallId);
  if (perConv.size === 0) registry.delete(key);
  pending.resolve(approved);
  return true;
}

export async function answerPendingApproval(
  conversationId: string,
  toolCallId: string,
  approved: boolean,
): Promise<boolean> {
  await persistPendingInputAnswer(conversationId, toolCallId, {
    action: approved ? 'approve' : 'reject',
    toolResult: approved ? 'approve' : 'reject',
    answeredAt: Date.now(),
  });
  return resolvePendingApproval(conversationId, toolCallId, approved);
}

/** Take back a live mailbox after its durable wait is parked or stopped. */
export function withdrawPendingApproval(conversationId: string, toolCallId: string): boolean {
  const key = workspaceCacheKey(conversationId);
  const perConv = registry.get(key);
  if (!perConv?.delete(toolCallId)) return false;
  if (perConv.size === 0) registry.delete(key);
  return true;
}

/** The tool calls currently awaiting approval for a conversation. */
export function listPendingToolCalls(
  conversationId: string
): OpenAI.ChatCompletionMessageFunctionToolCall[] {
  const perConv = registry.get(workspaceCacheKey(conversationId));
  if (!perConv) return [];
  return Array.from(perConv.values(), p => p.toolCall);
}

/** Every live wait of the current workspace, oldest first, for the approval inbox. */
export function listLiveApprovals(): LiveApprovalListing[] {
  const listed: LiveApprovalListing[] = [];
  for (const [key, perConv] of registry) {
    for (const pending of perConv.values()) {
      if (workspaceCacheKey(pending.conversationId) !== key) continue;
      listed.push({
        receipt: pending.receipt,
        conversationId: pending.conversationId,
        toolCall: { id: pending.toolCall.id, name: pending.toolCall.function.name },
        createdAt: pending.createdAt,
      });
    }
  }
  return listed.sort((a, b) => a.createdAt - b.createdAt);
}

/** The live wait an inbox receipt names in the current workspace, while it still waits. */
export function findLiveApproval(receipt: string): LiveApprovalListing | undefined {
  return listLiveApprovals().find((listed) => listed.receipt === receipt);
}

/** Reject and clear all pending approvals for a conversation (e.g. on cancel). */
export function clearPendingApprovals(conversationId: string): void {
  const key = workspaceCacheKey(conversationId);
  const perConv = registry.get(key);
  if (!perConv) return;
  for (const pending of perConv.values()) pending.resolve(false);
  registry.delete(key);
}
