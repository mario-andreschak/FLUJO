import { randomUUID } from 'crypto';
import type { HeldToolCall, ToolDecision } from '@/shared/types/approval';
import { workspaceCacheKey } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { tellConversationIndex } from './conversationNews';
import { teamOfChat } from './teamsOfChats';

/** Live delivery mailboxes for saved approvals owned by self-orchestrating adapters. */
interface PendingApproval {
  conversationId: string;
  toolCall: HeldToolCall;
  resolve: (decision: ToolDecision) => void;
  /** Opaque id the approval inbox lists for this one call (#1284); it stops working once the call is answered. */
  receipt: string;
  createdAt: number;
  /** Work beside the chat asks, such as a team: no run of the chat waits for the answer. */
  background: boolean;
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
  toolCall: HeldToolCall,
  resolve: (decision: ToolDecision) => void,
  { background = false }: Partial<Pick<PendingApproval, 'background'>> = {},
): string {
  const key = workspaceCacheKey(conversationId);
  let perConv = registry.get(key);
  if (!perConv) {
    perConv = new Map();
    registry.set(key, perConv);
  }
  const receipt = `apr_${randomUUID()}`;
  perConv.set(toolCall.id, { conversationId, toolCall, resolve, receipt, createdAt: Date.now(), background });
  if (background || teamOfChat(conversationId)) tellChange('teams');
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
  decision: ToolDecision,
): boolean {
  const key = workspaceCacheKey(conversationId);
  const perConv = registry.get(key);
  const pending = perConv?.get(toolCallId);
  if (!perConv || !pending) return false;
  perConv.delete(toolCallId);
  if (perConv.size === 0) registry.delete(key);
  tellConversationIndex({ type: 'approval:answered', conversationId });
  if (pending.background || teamOfChat(conversationId)) tellChange('teams');
  pending.resolve(decision);
  return true;
}

/** Take back a live wait whose run ended, was parked or stopped. */
export function withdrawPendingApproval(conversationId: string, toolCallId: string): boolean {
  const key = workspaceCacheKey(conversationId);
  const perConv = registry.get(key);
  const pending = perConv?.get(toolCallId);
  if (!perConv?.delete(toolCallId)) return false;
  if (perConv.size === 0) registry.delete(key);
  tellConversationIndex({ type: 'approval:answered', conversationId });
  if (pending?.background || teamOfChat(conversationId)) tellChange('teams');
  return true;
}

/** The tool calls currently awaiting approval for a conversation. */
export function listPendingToolCalls(
  conversationId: string
): HeldToolCall[] {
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

/** Reject and clear all pending approvals of a stopped conversation. Returns whether its own run waited for one. */
export function clearPendingApprovals(conversationId: string): boolean {
  const key = workspaceCacheKey(conversationId);
  const pending = [...registry.get(key)?.values() ?? []];
  if (pending.length === 0) return false;
  registry.delete(key);
  for (const { resolve } of pending) resolve({ approved: false });
  tellConversationIndex({ type: 'approval:answered', conversationId });
  if (pending.some(({ background }) => background) || teamOfChat(conversationId)) tellChange('teams');
  return pending.some(({ background }) => !background);
}
