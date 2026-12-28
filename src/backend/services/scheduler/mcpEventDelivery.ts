import { createHash } from 'crypto';
import { runForAutomationStarter } from '@/backend/services/accounts/context';
import type {
  AutomationReason,
  McpEventTriggerConfig,
  PlannedExecution,
  PlannedExecutionState,
  RunRecord,
  TriggerFirePayload,
} from '@/shared/types/plannedExecution';
import { isSwitchedOn, mcpEventDelivery, mcpEventSource, type McpEventDeliveryMode } from '@/shared/types/plannedExecution';
import { mcpEventFingerprint, verifyMcpEventSignature } from './triggers/mcpEvent';
import { composeTriggerPrompt } from '@/shared/utils/automationMessage';
import type { EventSteeringOutcome, EventSteeringRequest } from './eventSteering';
import type { McpInboundEvent } from '@/backend/services/mcp/inboundEvents';
import type { ChannelDeliveryOutcome } from './triggers/claudeChannel';
import type { HeldDeliveryOutcome } from './triggers/heldEventQueue';
import type { McpEventOccurrence } from '@/backend/services/mcp/serverEvents';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_SEEN_IDS = 1000;
const WRITE_RETRY_SECONDS = 5;

export interface McpEventScheduler {
  get(id: string): Promise<PlannedExecution | null | undefined>;
  isPaused(): Promise<boolean>;
  queueFire(execution: PlannedExecution, payload: TriggerFirePayload, runId?: string, steer?: EventSteeringRequest): Promise<{
    runId: string;
    queuedAt: string;
    completion: Promise<RunRecord>;
  }>;
}

export interface McpEventDeliveryDeps {
  scheduler: McpEventScheduler;
  loadState: (id: string) => Promise<PlannedExecutionState>;
  updateState: (id: string, update: (current: PlannedExecutionState) => PlannedExecutionState) => Promise<unknown>;
  /** Hands an event to a running conversation (#1401). Absent: events always start runs. */
  steer?: (request: EventSteeringRequest) => Promise<EventSteeringOutcome>;
  /** A note for the automation card (skipped events, ended subscription). */
  onNotice?: (executionId: string, message: string, reason: AutomationReason) => void;
  onBackgroundError?: (message: string, error: unknown) => void;
  now?: () => number;
}

export interface McpEventDeliveryInput {
  id: string;
  fingerprint: string | null;
  webhookId: string | null;
  webhookTimestamp: string | null;
  webhookSignature: string | null;
  body: string;
}

export interface McpEventDeliveryResult {
  status: number;
  body: Record<string, unknown>;
  retryAfterSeconds?: number;
}

export type McpEventExecution = PlannedExecution & { trigger: McpEventTriggerConfig };

/** One event on its way in, with the key that recognises it again. */
export interface McpEventItem<T = unknown> {
  key: string;
  /** Older keys that also mean "already seen". */
  aliases?: string[];
  /** The server's resume point after this event, saved once it is accepted. */
  cursor?: string;
  payload: T;
}

export const GONE: McpEventDeliveryResult = { status: 410, body: { error: 'This subscription is no longer in use' } };

/** The execution, if it still takes events of this kind (and, for events, this delivery mode). */
export function activeMcpEventExecution(
  execution: PlannedExecution | null | undefined,
  source: 'events' | 'claude-channel',
  delivery?: McpEventDeliveryMode,
): McpEventExecution | null {
  if (
    !execution
    || execution.trigger.type !== 'mcp-event'
    || !execution.enabled
    || execution.personaRetired
    || execution.personaArchived
    || mcpEventSource(execution.trigger) !== source
    || (delivery !== undefined && mcpEventDelivery(execution.trigger) !== delivery)
  ) return null;
  return execution as McpEventExecution;
}

/**
 * The saved cursor, if it belongs to this subscription. Cursors saved before
 * `eventCursorFor` existed came from webhook subscriptions and are still used.
 */
export function resumeCursor(
  state: PlannedExecutionState,
  trigger: Pick<McpEventTriggerConfig, 'serverName' | 'eventName' | 'arguments'>,
): string | null {
  if (!state.eventCursor) return null;
  if (state.eventCursorFor && state.eventCursorFor !== mcpEventFingerprint(trigger)) return null;
  return state.eventCursor;
}

/** A state update that saves a cursor together with the subscription it belongs to. */
export function withEventCursor(
  state: PlannedExecutionState,
  trigger: Pick<McpEventTriggerConfig, 'serverName' | 'eventName' | 'arguments'>,
  cursor: string,
): PlannedExecutionState {
  return { ...state, eventCursor: cursor, eventCursorFor: mcpEventFingerprint(trigger) };
}

/** Accepts one signed event after its start is durable. */
export async function receiveMcpEvent(
  deps: McpEventDeliveryDeps,
  input: McpEventDeliveryInput,
): Promise<McpEventDeliveryResult> {
  const execution = activeMcpEventExecution(await deps.scheduler.get(input.id), 'events', 'webhook');
  if (!execution || input.fingerprint !== mcpEventFingerprint(execution.trigger)) return GONE;
  const trigger = execution.trigger;

  if (Buffer.byteLength(input.body) > MAX_BODY_BYTES) return { status: 413, body: { error: 'Payload too large' } };
  const signed = verifyMcpEventSignature(
    trigger.secret,
    { id: input.webhookId, timestamp: input.webhookTimestamp, signature: input.webhookSignature },
    input.body,
    deps.now?.(),
  );
  if (!signed) return { status: 401, body: { error: 'Invalid signature' } };
  const webhookId = input.webhookId!;

  let event: {
    eventId?: unknown;
    name?: unknown;
    timestamp?: unknown;
    data?: unknown;
    cursor?: unknown;
    type?: unknown;
    challenge?: unknown;
  };
  try {
    event = JSON.parse(input.body);
  } catch {
    return { status: 400, body: { error: 'Body is not valid JSON' } };
  }
  if (!event || typeof event !== 'object') return { status: 400, body: { error: 'Body is not an event' } };

  // Control envelopes of the current draft, told apart by a top-level `type`.
  if (event.name === undefined && typeof event.type === 'string') {
    return receiveControlEnvelope(deps, execution, event);
  }
  if (event.name !== trigger.eventName) return { status: 400, body: { error: 'Unexpected event name' } };

  // `eventId` names the event, `webhook-id` one message about it. A server may
  // send the same event again in a new message (a replay from a cursor), so
  // the event id is the key; the message id still counts as seen.
  const eventId = typeof event.eventId === 'string' && event.eventId ? event.eventId : webhookId;
  const cursor = typeof event.cursor === 'string' ? event.cursor : undefined;
  return admitMcpEvents(deps, execution, [{
    key: eventId,
    aliases: eventId === webhookId ? undefined : [webhookId],
    cursor,
    payload: event,
  }], ([item]) => ({
    summary: `${trigger.serverName}: ${trigger.eventName}`,
    cause: { kind: 'mcp-event', from: trigger.serverName, event: trigger.eventName, count: 1 },
    context: {
      event: {
        eventId: item.key,
        name: item.payload.name,
        timestamp: item.payload.timestamp,
        data: item.payload.data,
      },
    },
  }));
}

async function receiveControlEnvelope(
  deps: McpEventDeliveryDeps,
  execution: McpEventExecution,
  envelope: { type?: unknown; challenge?: unknown; cursor?: unknown },
): Promise<McpEventDeliveryResult> {
  switch (envelope.type) {
    case 'verification':
      // The server checks that this endpoint is really ours before it delivers.
      if (typeof envelope.challenge !== 'string') return { status: 400, body: { error: 'Missing challenge' } };
      return { status: 200, body: { challenge: envelope.challenge } };
    case 'gap':
      // Events were skipped. Resume after the gap; tell the user.
      if (typeof envelope.cursor === 'string') {
        const cursor = envelope.cursor;
        await deps.updateState(execution.id, current => withEventCursor(current, execution.trigger, cursor));
      }
      deps.onNotice?.(execution.id, 'The server skipped some events. Runs for them did not happen.', { kind: 'events-lost' });
      return { status: 200, body: { accepted: true } };
    case 'terminated':
      deps.onNotice?.(execution.id, 'The server ended the subscription. FLUJO subscribes again within a few minutes.', { kind: 'reconnecting' });
      return { status: 200, body: { accepted: true } };
    default:
      return { status: 400, body: { error: 'Unknown control message' } };
  }
}

/**
 * Starts work for events that passed their source's checks. Seen keys are
 * remembered only after steering or the durable start write succeeds.
 */
export async function admitMcpEvents<T>(
  deps: McpEventDeliveryDeps,
  execution: McpEventExecution,
  items: McpEventItem<T>[],
  describe: (fresh: McpEventItem<T>[]) => Pick<TriggerFirePayload, 'summary' | 'cause'> & { context: Record<string, unknown> },
): Promise<McpEventDeliveryResult> {
  const { scheduler } = deps;
  const trigger = execution.trigger;
  const state = await deps.loadState(execution.id);
  const seen = new Set(state.seenIds ?? []);
  const fresh = items.filter(item => !seen.has(item.key) && !item.aliases?.some(alias => seen.has(alias)));
  // Every item before the last is either already seen or accepted now, so the
  // last item's resume point is safe to keep.
  const cursor = items.map(item => item.cursor).filter((value): value is string => Boolean(value)).at(-1);
  if (fresh.length === 0) {
    if (cursor) await deps.updateState(execution.id, current => withEventCursor(current, trigger, cursor));
    return { status: 200, body: { accepted: true, duplicate: true } };
  }

  const keys = fresh.map(item => item.key);
  const digest = createHash('sha256')
    .update(`${execution.id}\0${execution.generationId ?? execution.createdAt}\0${keys.join('\0')}`)
    .digest('hex');
  const { summary, cause, context } = describe(fresh);
  const remember = () => deps.updateState(execution.id, (current) => {
    const next = { ...current, seenIds: [...(current.seenIds ?? []), ...keys].slice(-MAX_SEEN_IDS) };
    return cursor ? withEventCursor(next, trigger, cursor) : next;
  });

  const steer: EventSteeringRequest | undefined = trigger.steerConversationId ? {
    conversationId: trigger.steerConversationId,
    messageId: `mcp-event-${digest.slice(0, 40)}`,
    content: composeTriggerPrompt(execution.prompt, { context }, {
      executionName: execution.name,
      trigger: 'mcp-event',
      now: new Date(deps.now?.() ?? Date.now()).toISOString(),
    }),
    provenance: {
      executionId: execution.id,
      executionName: execution.name,
      serverName: trigger.serverName,
      source: mcpEventSource(trigger),
    },
  } : undefined;
  let chatHasEnded = false;
  const steerNow = deps.steer;
  const now = deps.now?.() ?? Date.now();
  if (steer && steerNow && isSwitchedOn(execution, now) && execution.aiGate == null && !await scheduler.isPaused()) {
    const outcome = await runForAutomationStarter(execution.startedBy, () => steerNow(steer));
    if (outcome.kind === 'delivered') {
      await remember();
      return { status: 200, body: { accepted: true, steered: true, conversationId: steer.conversationId } };
    }
    chatHasEnded = outcome.kind === 'not-running';
  }

  const payload: TriggerFirePayload = {
    kind: 'mcp-event',
    summary,
    cause,
    context,
    ...(execution.personaId ? { deliveryId: `mcp-event-${digest}` } : {}),
  };

  // A chat that is in a long step keeps the event waiting for it: only a chat that has ended turns it into a run.
  let queued;
  try {
    queued = await scheduler.queueFire(execution, payload, `delivery-${digest.slice(0, 48)}`, chatHasEnded ? undefined : steer);
  } catch (error) {
    deps.onBackgroundError?.('The event could not be saved', error);
    return { status: 503, body: { error: 'The event could not be saved' }, retryAfterSeconds: WRITE_RETRY_SECONDS };
  }
  void queued.completion.catch(error => deps.onBackgroundError?.('Event run failed', error));
  await remember();
  return { status: 202, body: { accepted: true, runId: queued.runId } };
}

/**
 * Claude channel messages for one automation (#1401). Same checks, dedup,
 * steering and durable start as webhook events; a burst becomes one run.
 */
export async function deliverClaudeChannelEvents(
  deps: McpEventDeliveryDeps,
  executionId: string,
  events: McpInboundEvent[],
): Promise<ChannelDeliveryOutcome> {
  const execution = activeMcpEventExecution(await deps.scheduler.get(executionId), 'claude-channel');
  if (!execution) return 'gone';
  const serverName = execution.trigger.serverName;
  const items = events
    .filter(event => event.serverName === serverName)
    .map(event => ({ key: event.deliveryId, payload: event }));
  if (items.length === 0) return 'gone';
  const result = await admitMcpEvents(deps, execution, items, fresh => ({
    summary: fresh.length === 1 ? `${serverName}: channel message` : `${serverName}: ${fresh.length} channel messages`,
    cause: { kind: 'mcp-event', from: serverName, count: fresh.length },
    context: {
      channel: { server: serverName, delivery: 'no guarantee' },
      messages: fresh.map(({ payload }) => ({
        content: payload.content,
        meta: payload.meta,
        receivedAt: payload.receivedAt,
      })),
    },
  }));
  if (result.status === 503) return 'busy';
  if (result.status === 410) return 'gone';
  return result.body.duplicate ? 'duplicate' : 'accepted';
}

/** What a run sees of one event: the same shape webhook events have. */
function eventContext(event: McpEventOccurrence) {
  return { eventId: event.eventId, name: event.name, timestamp: event.timestamp, data: event.data };
}

/**
 * Events from a push stream or a poll for one automation (#1401). Same checks,
 * dedup (by `eventId`), steering and run start as webhook events. A batch
 * becomes one run: `data.event` for a single event, `data.events` for several.
 * The source cursor advances only after the durable start write succeeds.
 */
export async function deliverMcpEventOccurrences(
  deps: McpEventDeliveryDeps,
  executionId: string,
  delivery: 'push' | 'poll',
  events: McpEventOccurrence[],
): Promise<HeldDeliveryOutcome> {
  const execution = activeMcpEventExecution(await deps.scheduler.get(executionId), 'events', delivery);
  if (!execution) return 'gone';
  const { serverName, eventName } = execution.trigger;
  const items = events
    .filter(event => event.name === eventName)
    .map(event => ({ key: event.eventId, cursor: event.cursor ?? undefined, payload: event }));
  if (items.length === 0) return 'duplicate';
  const result = await admitMcpEvents(deps, execution, items, fresh => ({
    summary: fresh.length === 1 ? `${serverName}: ${eventName}` : `${serverName}: ${fresh.length} ${eventName} events`,
    cause: { kind: 'mcp-event', from: serverName, event: eventName, count: fresh.length },
    context: fresh.length === 1
      ? { event: eventContext(fresh[0].payload) }
      : { events: fresh.map(item => eventContext(item.payload)) },
  }));
  if (result.status === 503) return 'busy';
  if (result.status === 410) return 'gone';
  return result.body.duplicate ? 'duplicate' : 'accepted';
}

