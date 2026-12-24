import {
  cancelPersonaFlowDispatchById,
  getPersonaFlowDispatch,
  personaFlowDispatchId,
  submitPersonaFlowDispatch,
  waitForPersonaFlowDispatch,
  type PersonaFlowDispatchRecord,
  type SerializablePersonaFlowRunInput,
} from '@/backend/services/enduringAgents/personaDispatcher';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { outsideConversationExecutionLock } from './conversationExecutionLock';
import { watchSteeringDelivery } from './steeringInbox';
import type { SharedState } from './types';

/**
 * An agent with memory has an inbox of its own, for everything that is asked of it anywhere. It is as lasting as the
 * outbox of the chat: a message stands in both from the moment its turn has come until it stands in the talk.
 */

/** The agent with memory whose chat this is. */
export function personaOf(state: SharedState): string | undefined {
  return state.personaAttribution?.personaId ?? state.personaTargetId;
}

/** Its person decided whether what is written while it works may reach it then, or waits for the end of the work. */
export async function hearsWhileItWorks(personaId: string): Promise<boolean> {
  const persona = await getPersona(personaId);
  return persona !== null && persona.interruptionPolicy !== 'queue';
}

const isOver = ({ state, cancellationRequestedAt }: PersonaFlowDispatchRecord): boolean =>
  state === 'completed' || state === 'error' || state === 'cancelled' || cancellationRequestedAt !== undefined;

/**
 * The entry of a message in the inbox of the agent, as it is or as it would be. An entry that ended and left the message
 * waiting, after a failure or Stop, does not count any more: the message goes in anew.
 */
async function entryOf(personaId: string, chat: string, clientId: string) {
  for (let ended = 0; ; ended += 1) {
    const key = `chat-message:${chat}:${clientId}${ended ? `:${ended}` : ''}`;
    const id = personaFlowDispatchId(personaId, key);
    const saved = await getPersonaFlowDispatch(id);
    if (!saved || !isOver(saved)) return { key, id, saved };
  }
}

const cancel = (personaId: string, dispatchId: string, reason: string) =>
  cancelPersonaFlowDispatchById({ personaId, dispatchId, reason }, { waitForCompletion: true });

/** Puts a message into the inbox of the agent, unless it lies there since before a restart. Returns its entry. */
export async function giveToPersona(
  personaId: string, chat: string, clientId: string, behaviorSlotKey: string | undefined, flowInput: SerializablePersonaFlowRunInput,
): Promise<string> {
  const { key, id, saved } = await entryOf(personaId, chat, clientId);
  if (saved) return id;
  try {
    await outsideConversationExecutionLock(() => submitPersonaFlowDispatch({
      personaId,
      idempotencyKey: key,
      kind: 'interactive_chat',
      source: { kind: 'chat', sourceId: chat },
      ...(behaviorSlotKey ? { behaviorSlotKey } : {}),
      relationKey: chat,
      summary: 'Interactive chat completion',
      flowInput: { ...flowInput, conversationId: chat },
    }, { waitForCompletion: false }));
  } catch (error) {
    await cancel(personaId, id, 'The message did not get into the inbox.').catch(() => undefined);
    throw error;
  }
  return id;
}

/** Waits until the message stands in the talk or its entry has ended without that. Stop ends the entry. */
export async function untilPersonaTookIt(
  personaId: string, dispatchId: string, chat: string, clientId: string, stop: AbortSignal,
): Promise<void> {
  const watch = watchSteeringDelivery(chat, clientId);
  const left = new AbortController();
  const stopped = new Promise<void>(resolve => {
    if (stop.aborted) resolve();
    else stop.addEventListener('abort', () => resolve(), { once: true, signal: left.signal });
  });
  try {
    await Promise.race([watch.delivered, waitForPersonaFlowDispatch(dispatchId, { signal: left.signal }), stopped]);
  } finally {
    watch.cancel();
    left.abort();
  }
  if (stop.aborted) await cancel(personaId, dispatchId, 'The person stopped this work.');
}

/** Takes a message out of the inbox of the agent again. False when the agent has begun with it. */
export async function takeFromPersona(personaId: string, chat: string, clientId: string): Promise<boolean> {
  const { id, saved } = await entryOf(personaId, chat, clientId);
  if (!saved) return true;
  return saved.state === 'queued' && (await cancel(personaId, id, 'The person changed this message.')).state === 'cancelled';
}
