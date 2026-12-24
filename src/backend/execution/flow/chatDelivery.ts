import { AsyncLocalStorage } from 'node:async_hooks';
import type { FlujoChatMessage, McpAppModelContextMap } from '@/shared/types/chat';
import { runForAutomationStarter } from '@/backend/services/accounts/context';
import { submitPersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { endWaitsForNewMessage } from '@/backend/services/pendingInputs/openMatters';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace, runWithWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { isConversationDeleted } from './cancellation';
import { chatForNextMessage } from './chatSetup/changeSetup';
import { talkMessageOf } from './chatFiles';
import { readChatNews, type FollowedEvent } from './chatNews';
import { failMessage, openOutbox, outboxOf, type Outbox } from './chatOutbox';
import { chatsWithOutbox, inOutboxLane, type WaitingMessage } from './chatOutboxStore';
import { skillSelectionsOf } from './chatSkills';
import { chatRunOf } from './chatWork';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { getConversationStates } from './conversationStateRegistry';
import { loadConversationState } from './loadConversationState';
import { isWaitingForPerson } from './pendingInputs';
import { isAnsweredByPersona } from './personaConversationOwnership';
import { recordFailedRun } from './recordFailedRun';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission, type FlowRunAdmissionPermit } from './runAdmission';
import { enqueueSteeringMessage, withdrawSteeringMessage } from './steeringInbox';
import { resultForChat } from './stepToolResults';
import { savedWaitOf } from './summarizeConversation';
import { requireApprovalOf } from './toolApprovalGate';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/chatDelivery');

interface Start { message: string; stop: AbortController }

declare global {
  var __flujoChatDelivery: {
    deliveries: Map<string, { again: boolean }>;
    starts: Map<string, Start>;
    /** Work that begins for a waiting message belongs to nobody's request and to no other run. */
    onItsOwn: ReturnType<typeof AsyncLocalStorage.snapshot>;
  } | undefined;
}

const { deliveries, starts, onItsOwn } = globalThis.__flujoChatDelivery ??= {
  deliveries: new Map(), starts: new Map(), onItsOwn: AsyncLocalStorage.snapshot(),
};
const keyOf = (chat: string) => workspaceCacheKey('chat-delivery', chat);

/** The agent works in this chat, or is about to. */
function isAtWork(chat: string): boolean {
  const start = starts.get(keyOf(chat));
  return chatRunOf(chat) !== undefined || (start !== undefined && !start.stop.signal.aborted);
}

/** The agent works, or begins as soon as it is the turn of what waits for it. */
export function goesOnByItself(chat: string): boolean {
  const outbox = outboxOf(chat);
  return isAtWork(chat) || (outbox !== undefined && !outbox.held && outbox.messages.some(({ state }) => state === 'waiting'));
}

export function isStartingWith(chat: string, messageId: string): boolean {
  return starts.get(keyOf(chat))?.message === messageId;
}

/** Ends work that is about to begin or has just begun. */
export function stopStart(chat: string): void {
  starts.get(keyOf(chat))?.stop.abort(new Error('The person stopped this work.'));
}

export function isWaitingChat(state: SharedState): boolean {
  return state.status === 'awaiting_tool_approval' || state.status === 'paused_debug' || isWaitingForPerson(state);
}

/**
 * The message whose turn it is when nobody works in the chat. A question waits for its answer; only a message that is
 * not to wait and was written after it takes its place. After Stop and after an error the rest waits for the person.
 * What another agent wrote neither takes the place of an answer nor ends a Stop.
 */
function nextMessage(state: SharedState, outbox: Outbox): WaitingMessage | undefined {
  const waiting = outbox.messages.filter(message => message.state === 'waiting' && !outbox.given.has(message.clientId));
  const isWaiting = isWaitingChat(state);
  const now = waiting.find(message => message.when === 'now' && !(message.from && (isWaiting || outbox.held)));
  if (isWaiting) return now && now.acceptedAt >= (savedWaitOf(state).waitingSince ?? 0) ? now : undefined;
  const failed = state.status === 'error' && state.recovery?.classification !== 'interrupted';
  return now ?? (outbox.held || failed ? undefined : waiting[0]);
}

/** Nobody works in the chat and nothing in it goes on by itself, so what the person writes now goes out at once. */
export function isAtRest(chat: string, state: SharedState, outbox: Outbox): boolean {
  return !isAtWork(chat) && !isWaitingChat(state) && !outbox.given.size && !nextMessage(state, outbox);
}

/** The inbox of a Persona is durable and knows its messages by their key, so what is given to it needs no watch here. */
async function giveToPersona(chat: string, state: SharedState, outbox: Outbox): Promise<void> {
  const personaId = state.personaAttribution?.personaId ?? state.personaTargetId;
  if (!personaId || state.personaArchived || (state.nextSetup && !isAtWork(chat))) return;
  for (;;) {
    const now = outbox.messages.find(message => message.when === 'now' && message.state === 'waiting' && !outbox.given.has(message.clientId));
    const next = now ?? (isAtWork(chat) || outbox.given.size ? undefined : nextMessage(state, outbox));
    if (!next) return;
    outbox.given.set(next.clientId, 'run');
    outbox.held = undefined;
    try {
      const message = await talkMessageOf(chat, next);
      const { dispatch } = await runForAutomationStarter(next.sentBy, () => submitPersonaFlowDispatch({
        personaId,
        idempotencyKey: `chat-message:${chat}:${next.clientId}`,
        kind: 'interactive_chat',
        source: { kind: 'chat', sourceId: chat },
        ...(state.personaBehaviorSlotKey ? { behaviorSlotKey: state.personaBehaviorSlotKey } : {}),
        relationKey: chat,
        relatedAction: 'steer',
        summary: 'Interactive chat completion',
        flowInput: { conversationId: chat, ...turnOf(state, next, message) },
      }, { waitForCompletion: false }));
      if (dispatch.state === 'error') throw new Error(dispatch.error?.message ?? 'The memory agent could not take the message.');
    } catch (error) {
      void failMessage(chat, next, reasonOf(error));
    }
  }
}

/** An app that has nothing to say any more says it with an empty context. */
const withNewAppContexts = (known: McpAppModelContextMap | undefined, news: McpAppModelContextMap): McpAppModelContextMap =>
  Object.fromEntries(Object.entries({ ...known, ...news })
    .filter(([, { content, structuredContent }]) => content !== undefined || structuredContent !== undefined));

function turnOf(state: SharedState, waiting: WaitingMessage, message: FlujoChatMessage) {
  return {
    mode: 'conversation' as const,
    flujo: true,
    messages: [message],
    resumeAsNewTurn: true,
    userTurn: !waiting.from,
    requireApproval: requireApprovalOf(state.requireApproval),
    source: isWorkerMode() ? 'internal' as const : 'chat' as const,
    mcpAppContexts: waiting.appContexts && withNewAppContexts(state.mcpAppContexts, waiting.appContexts),
    mcpSkillSelections: skillSelectionsOf(waiting.skills),
  };
}

const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

const takesMessages = (chat: string, state: SharedState): boolean =>
  state.status === 'running' && !state.isCancelled && chatRunOf(chat) !== undefined;

/**
 * Gives messages that are not to wait to the agent that works. It takes them at its next step. When it waits for an
 * answer, a message the person wrote instead ends that.
 */
async function giveToWorkingAgent(chat: string): Promise<void> {
  await inOutboxLane(chat, async () => {
    const outbox = outboxOf(chat);
    const state = getConversationStates().get(chat);
    if (!outbox?.messages.length || !state) return;
    if (isAnsweredByPersona(state)) {
      await giveToPersona(chat, state, outbox);
      return;
    }
    for (const waiting of outbox.messages) {
      if (waiting.when !== 'now' || waiting.state !== 'waiting' || outbox.given.has(waiting.clientId)) continue;
      if (waiting.skills?.length || waiting.appContexts) return;
      let message: FlujoChatMessage;
      try {
        message = await talkMessageOf(chat, waiting);
      } catch (error) {
        void failMessage(chat, waiting, reasonOf(error));
        continue;
      }
      if (!takesMessages(chat, state) || !outbox.messages.includes(waiting)) return;
      outbox.given.set(waiting.clientId, 'inbox');
      enqueueSteeringMessage(chat, message);
    }
  });
  const written = outboxOf(chat)?.messages.findLast(message => message.when === 'now' && message.state === 'waiting' && !message.from);
  if (written && isAtWork(chat)) await endWaitsForNewMessage(chat, written.acceptedAt);
}

/** Makes a message wait again that lies in the inbox of the agent. False when the agent has taken it. */
export function takeFromAgent(chat: string, messageId: string): boolean {
  const given = outboxOf(chat)?.given;
  const place = given?.get(messageId);
  if (place === 'run' || (place === 'inbox' && !withdrawSteeringMessage(chat, messageId))) return false;
  given?.delete(messageId);
  return true;
}

/** Call it while nobody works in the chat. What the last run left in its inbox waits again. */
async function lookForNext(chat: string): Promise<{ state: SharedState; next: WaitingMessage } | undefined> {
  const saved = await loadConversationState(chat, { throwOnReadError: true });
  if (!saved || isConversationDeleted(chat)) return undefined;
  const isNextHere = saved.nextSetup && await inOutboxLane(chat, async () => nextMessage(saved, await openOutbox(chat)));
  const state = isNextHere ? (await chatForNextMessage(chat, saved))! : saved;
  return inOutboxLane(chat, async () => {
    const outbox = await openOutbox(chat);
    if (isAnsweredByPersona(state)) {
      await giveToPersona(chat, state, outbox);
      return undefined;
    }
    if (!isWaitingChat(state)) {
      for (const [id, place] of outbox.given) if (place === 'inbox') withdrawSteeringMessage(chat, id);
      outbox.given.clear();
    }
    const next = nextMessage(state, outbox);
    return next && { state, next };
  });
}

/** Takes the message for a run that begins now, unless something changed while it waited for its turn. */
async function take(chat: string, wanted: WaitingMessage, stop: AbortSignal): Promise<SharedState | undefined> {
  const found = await lookForNext(chat);
  if (!found || found.next !== wanted || stop.aborted) return undefined;
  const outbox = outboxOf(chat)!;
  outbox.given.set(wanted.clientId, 'run');
  outbox.held = undefined;
  return found.state;
}

async function freePlace(chat: string, message: FlujoChatMessage, signal: AbortSignal): Promise<FlowRunAdmissionPermit> {
  for (;;) {
    try {
      return await acquireFlowRunAdmissionWhenAvailable(
        { conversationId: chat, messages: [message] }, { deadline: Date.now() + chatAdmissionWaitMs(), signal });
    } catch (error) {
      if (signal.aborted || !isFlowRunPressureError(error) || error.code === 'FLOW_RUN_INPUT_TOO_LARGE') throw error;
    }
  }
}

/** An agent that wrote to one that had ended gets its answer, also when it has ended itself meanwhile. */
async function answerAgent(chat: string, state: SharedState, { clientId, from, sentBy }: WaitingMessage, answer: string): Promise<void> {
  const { writeToAgent } = await import('./chatMessages');
  const asker = from!.senderConversationId;
  const id = `${clientId}-answer`;
  const senderName = state.title ?? chat;
  try {
    const result = await resultForChat(await loadConversationState(asker), asker, id, answer);
    await writeToAgent(asker, {
      id,
      content: `[Agent result from ${senderName} (${chat})]\n${result}`,
      agentMessage: { senderConversationId: chat, senderName, recipientConversationId: asker, kind: 'completion' },
    }, sentBy);
  } catch (error) {
    log.warn(`The answer of chat ${chat} could not be brought back.`, error);
  }
}

/** Starts a run with this message. Says why, when the message did not get into the talk. */
async function startWith(chat: string, waiting: WaitingMessage, stop: AbortSignal): Promise<string | undefined> {
  const message = await talkMessageOf(chat, waiting);
  const permit = await freePlace(chat, message, stop);
  const { runFlow } = await import('./runFlow');
  return withFlowRunAdmission(permit, () => withConversationExecutionLock(chat, async () => {
    const state = await take(chat, waiting, stop);
    if (!state) return undefined;
    try {
      const result = await runForAutomationStarter(waiting.sentBy, () => runFlow({
        conversationId: chat, abortSignal: stop, ...turnOf(state, waiting, message),
      }));
      if (result.status === 'completed' && waiting.from?.kind === 'message') await answerAgent(chat, state, waiting, result.outputText);
      return result.error?.message ?? 'The agent did not take this message.';
    } catch (error) {
      if (!isFlowRunPressureError(error)) await recordFailedRun(chat, error);
      throw error;
    }
  }));
}

async function deliver(chat: string): Promise<void> {
  for (;;) {
    const found = await withConversationExecutionLock(chat, () => lookForNext(chat));
    if (!found) return;
    const { next } = found;
    const stop = new AbortController();
    starts.set(keyOf(chat), { message: next.clientId, stop });
    let reason: string | undefined;
    try {
      reason = await startWith(chat, next, stop.signal);
    } catch (error) {
      if (isFlowRunPressureError(error) && error.code !== 'FLOW_RUN_INPUT_TOO_LARGE') continue;
      log.warn(`The work on a message of chat ${chat} ended with an error.`, error);
      reason = reasonOf(error);
    } finally {
      starts.delete(keyOf(chat));
    }
    if (reason !== undefined && outboxOf(chat)?.messages.includes(next)) {
      await failMessage(chat, next, reason);
      return;
    }
  }
}

/** Brings the waiting messages of a chat to its agent, each when its turn has come. Nobody waits for this. */
export function deliverSoon(chat: string): void {
  const workspace = getCurrentWorkspace();
  void onItsOwn(() => runWithWorkspace(workspace, () => giveToWorkingAgent(chat)))
    .catch(error => log.warn(`Could not give a message to the agent in chat ${chat}.`, error));
  const key = keyOf(chat);
  const underWay = deliveries.get(key);
  if (underWay) {
    underWay.again = true;
    return;
  }
  const delivery = { again: true };
  deliveries.set(key, delivery);
  void onItsOwn(() => runWithWorkspace(workspace, async () => {
    try {
      while (delivery.again) {
        delivery.again = false;
        await deliver(chat);
      }
    } catch (error) {
      log.warn(`The messages of chat ${chat} wait until something happens in it again.`, error);
    } finally {
      deliveries.delete(key);
    }
  }));
}

readChatNews('delivery', (event: FollowedEvent) => {
  if ((event.type !== 'run:start' && event.type !== 'run:done') || event.depth) return;
  if (outboxOf(event.conversationId)?.messages.length) deliverSoon(event.conversationId);
});

/** After a start of the server the messages that waited go out, unless their chat was stopped or failed. */
export async function startChatDelivery(): Promise<void> {
  for (const chat of await chatsWithOutbox()) {
    try {
      const outbox = await inOutboxLane(chat, () => openOutbox(chat));
      if (outbox.messages.length && !outbox.held) deliverSoon(chat);
    } catch (error) {
      log.warn(`Could not read the waiting messages of chat ${chat}.`, error);
    }
  }
}
