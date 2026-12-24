import type { McpInboundEvent } from '@/backend/services/mcp/inboundEvents';
import type { AutomationReason } from '@/shared/types/plannedExecution';
import { createHeldEventQueue, type HeldDeliveryOutcome } from './heldEventQueue';
import { armMcpEvent } from './mcpEvent';
import type { ArmedTrigger } from './types';

/**
 * "A connected app reports an event" with Claude channel messages as the source
 * (#1401). The server pushes on the open MCP connection, so FLUJO keeps the
 * server running and connected, and holds messages while it writes their
 * starts to the durable line.
 *
 * Channels have no acknowledgement or replay, so a message stays held without
 * a count or age cutoff until its start is written. Bursts become one run. A
 * batch that was tried once is retried exactly as it was, so a steered message
 * keeps its id and is never added twice.
 */
export type ChannelDeliveryOutcome = HeldDeliveryOutcome;

export interface ClaudeChannelDeps {
  /** Starts the server if needed; false when it does not send channel messages. */
  connect: () => Promise<boolean>;
  pin: () => void | Promise<void>;
  unpin: () => void | Promise<void>;
  /** Listen for this server's messages; returns the way to stop listening. */
  listen: (listener: (event: McpInboundEvent) => void) => () => void;
  deliver: (batch: McpInboundEvent[]) => Promise<ChannelDeliveryOutcome>;
  onError: (message: string, reason?: AutomationReason) => void;
  onSuccess: () => void;
  now?: () => number;
  /** Wait for more of a burst before starting work. */
  batchDelayMs?: number;
  maxBatch?: number;
  /** Bytes held while busy; scales with the machine's memory. */
  maxPendingBytes?: number;
  retryDelaysMs?: number[];
  refreshMs?: number;
}

export function armClaudeChannel(deps: ClaudeChannelDeps): ArmedTrigger {
  const queue = createHeldEventQueue<McpInboundEvent>({
    deliver: deps.deliver,
    size: event => event.content.length * 2 + JSON.stringify(event.meta).length * 2,
    batchDelayMs: deps.batchDelayMs,
    maxBatch: deps.maxBatch,
    maxPendingBytes: deps.maxPendingBytes,
    retryDelaysMs: deps.retryDelaysMs,
  });
  let disposed = false;
  const stopListening = deps.listen((event) => {
    if (!disposed) queue.push(event);
  });

  // Same keep-alive loop as webhook events: pin, connect, re-check every few minutes.
  const connection = armMcpEvent({
    subscribe: async () => {
      if (!await deps.connect()) throw new Error('This server does not send Claude channel messages');
      return { refreshBefore: null };
    },
    pin: deps.pin,
    unpin: deps.unpin,
    onError: deps.onError,
    onSuccess: deps.onSuccess,
    now: deps.now,
    refreshMs: deps.refreshMs,
  });

  return {
    // Messages still held are dropped: channels promise no delivery.
    dispose() {
      disposed = true;
      queue.dispose();
      stopListening();
      connection.dispose();
    },
  };
}
