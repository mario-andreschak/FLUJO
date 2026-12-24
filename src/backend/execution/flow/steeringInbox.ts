import type { FlujoChatMessage } from '@/shared/types/chat';
import { workspaceCacheKey } from '@/utils/workspace';
import { stampArrival } from './messageClock';

/**
 * Mid-run steering inbox: user messages submitted while a run is ALREADY in
 * flight, to be folded into the live run at its next safe boundary instead of
 * waiting for the whole run to finish.
 *
 * Why this exists: the chat message queue (issue #177) only auto-sends a parked
 * message once the conversation goes idle, so a correction typed two seconds
 * into a five-minute agentic run lands five minutes too late — and starts a
 * fresh run rather than redirecting the one that is going the wrong way. The
 * point of typing mid-run is to intervene, so the message has to reach the
 * model that is currently working.
 *
 * The inbox is deliberately dumb: routes append, the run loop drains. All the
 * policy — *when* it is safe to fold a message in — lives in runFlow, because
 * only the loop knows whether the transcript is currently well-formed (an
 * assistant `tool_calls` turn whose results have not been appended yet must
 * never be split by a user message; every provider 400s on that shape).
 *
 * Module-level singleton backed by globalThis, mirroring toolApprovalRegistry
 * and the ExecutionEventBus, so a Next.js dev hot-reload (or a second module
 * instance across the route/runtime boundary) does not silently drop messages
 * the user has already sent.
 */

const globalForInbox = globalThis as typeof globalThis & {
  __flujoSteeringInbox?: Map<string, FlujoChatMessage[]>;
  __flujoSteeringListeners?: Map<string, Set<() => void>>;
  __flujoSteeringDeliveryWaiters?: Map<string, Map<string, Set<() => void>>>;
};
const inbox: Map<string, FlujoChatMessage[]> =
  globalForInbox.__flujoSteeringInbox ?? (globalForInbox.__flujoSteeringInbox = new Map());
const listeners = globalForInbox.__flujoSteeringListeners
  ?? (globalForInbox.__flujoSteeringListeners = new Map<string, Set<() => void>>());
const deliveryWaiters = globalForInbox.__flujoSteeringDeliveryWaiters
  ?? (globalForInbox.__flujoSteeringDeliveryWaiters = new Map<string, Map<string, Set<() => void>>>());

function notify(key: string): void {
  for (const listener of listeners.get(key) ?? []) {
    // Enqueue is synchronous and must not inherit a provider callback's errors.
    queueMicrotask(() => {
      if (!listeners.get(key)?.has(listener)) return;
      try { listener(); } catch { /* The subscriber owns its delivery errors. */ }
    });
  }
}

/** Capture the workspace at registration, including later notifications and cleanup. */
export function subscribeSteeringMessages(conversationId: string, listener: () => void): () => void {
  const key = workspaceCacheKey(conversationId);
  const subscribers = listeners.get(key) ?? new Set<() => void>();
  subscribers.add(listener);
  listeners.set(key, subscribers);
  if (inbox.get(key)?.length) notify(key);
  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0) listeners.delete(key);
  };
}

/** Append a steering message to the tail of a conversation's inbox (FIFO). */
export function enqueueSteeringMessage(conversationId: string, message: FlujoChatMessage): void {
  const key = workspaceCacheKey(conversationId);
  const existing = inbox.get(key);
  if (message.id && existing?.some(candidate => candidate.id === message.id)) return;
  const stamped = stampArrival(message);
  if (existing) {
    existing.push(stamped);
  } else {
    inbox.set(key, [stamped]);
  }
  notify(key);
}

/** How many messages are waiting. Cheap enough to call every loop iteration. */
export function steeringCount(conversationId: string): number {
  return inbox.get(workspaceCacheKey(conversationId))?.length ?? 0;
}

/** Non-destructive look at the waiting messages (empty array when none). */
export function peekSteeringMessages(conversationId: string): readonly FlujoChatMessage[] {
  return inbox.get(workspaceCacheKey(conversationId)) ?? [];
}

/**
 * Remove and return every waiting message, in submission order. The caller owns
 * them from here — if it cannot use them it must put them back (see
 * requeueSteeringMessages), because nothing else holds a reference.
 */
export function takeSteeringMessages(conversationId: string): FlujoChatMessage[] {
  const key = workspaceCacheKey(conversationId);
  const pending = inbox.get(key);
  if (!pending || pending.length === 0) return [];
  inbox.delete(key);
  return pending;
}

/**
 * Put messages back at the FRONT of the inbox, preserving their relative order
 * and staying ahead of anything that arrived while the caller held them. Used
 * when a drain has to be abandoned (e.g. the run errored before the messages
 * could be folded in) so a steering message is never silently lost.
 */
export function requeueSteeringMessages(conversationId: string, messages: FlujoChatMessage[]): void {
  if (messages.length === 0) return;
  const key = workspaceCacheKey(conversationId);
  const later = inbox.get(key) ?? [];
  const seen = new Set<string>();
  inbox.set(key, [...messages, ...later].filter(message => {
    if (!message.id) return true;
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  }));
  notify(key);
}

/** Drop a conversation's whole inbox (cancel / delete). */
export function clearSteeringInbox(conversationId: string): void {
  inbox.delete(workspaceCacheKey(conversationId));
}

/**
 * Take one message back out of the inbox before the run folded it in. Returns
 * false when it is not waiting there (already taken by a drain, or cleared).
 * A sender that gives up waiting uses this so a late fold can never duplicate
 * a delivery it then makes another way.
 */
export function withdrawSteeringMessage(conversationId: string, messageId: string): boolean {
  const key = workspaceCacheKey(conversationId);
  const pending = inbox.get(key);
  const index = pending?.findIndex(message => message.id === messageId) ?? -1;
  if (!pending || index < 0) return false;
  pending.splice(index, 1);
  if (pending.length === 0) inbox.delete(key);
  return true;
}

/**
 * Called by the run loop once messages are part of the transcript (or accepted
 * by a self-orchestrating model adapter). Wakes anyone waiting for those ids.
 */
export function markSteeringDelivered(conversationId: string, messageIds: readonly string[]): void {
  const key = workspaceCacheKey(conversationId);
  const waiting = deliveryWaiters.get(key);
  if (!waiting) return;
  for (const id of messageIds) {
    const resolvers = waiting.get(id);
    if (!resolvers) continue;
    waiting.delete(id);
    for (const resolve of resolvers) resolve();
  }
  if (waiting.size === 0) deliveryWaiters.delete(key);
}

/**
 * Wait until a steering message has been folded into the run. Register the
 * watch BEFORE enqueueing, so a fold that happens at once is not missed.
 * `cancel` removes the watch (always call it when giving up).
 */
export function watchSteeringDelivery(conversationId: string, messageId: string): {
  delivered: Promise<void>;
  cancel: () => void;
} {
  const key = workspaceCacheKey(conversationId);
  let resolver: (() => void) | undefined;
  const delivered = new Promise<void>((resolve) => { resolver = resolve; });
  const waiting = deliveryWaiters.get(key) ?? new Map<string, Set<() => void>>();
  const resolvers = waiting.get(messageId) ?? new Set<() => void>();
  resolvers.add(resolver!);
  waiting.set(messageId, resolvers);
  deliveryWaiters.set(key, waiting);
  return {
    delivered,
    cancel: () => {
      const current = deliveryWaiters.get(key);
      const set = current?.get(messageId);
      if (!current || !set) return;
      set.delete(resolver!);
      if (set.size === 0) current.delete(messageId);
      if (current.size === 0) deliveryWaiters.delete(key);
    },
  };
}
