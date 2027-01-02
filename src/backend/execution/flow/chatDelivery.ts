import { AsyncLocalStorage } from 'node:async_hooks';
import { CallStopped } from '@/shared/utils/stoppedCall';
import type { FlujoChatMessage, McpAppModelContextMap } from '@/shared/types/chat';
import { loadChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { runForAutomationStarter } from '@/backend/services/accounts/context';
import { isForSomebodyElse } from '@/backend/services/accounts/whoseWork';
import { continueLinkedWork, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { endWaitsForNewMessage } from '@/backend/services/pendingInputs/openMatters';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { abortable } from '@/utils/abortable';
import { createLogger } from '@/utils/logger';
import { DamagedFileError } from '@/utils/storage/backend';
import { fileErrorCode, isTransientFileError, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getCurrentWorkspace, runWithWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { bringResult, promiseResult, takeBackResult } from './bringResult';
import { isConversationDeleted } from './cancellation';
import { talkMessageOf } from './chatFiles';
import { readChatNews, type FollowedEvent } from './chatNews';
import { changeOutbox, failMessage, openOutbox, outboxOf, type Outbox } from './chatOutbox';
import { chatsWithOutbox, inOutboxLane, savedOutbox, type WaitingMessage } from './chatOutboxStore';
import { chatForNextMessage } from './chatSetup/changeSetup';
import { asNextAnswerFinds, memoryAgentOf } from './chatSetup/setupOfChat';
import { skillSelectionsOf } from './chatSkills';
import { chatRunOf } from './chatWork';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { getConversationStates } from './conversationStateRegistry';
import { isInterruptedRun } from './interruptedRun';
import { loadConversationState } from './loadConversationState';
import { isWaitingForPerson } from './pendingInputs';
import { giveToPersona, hearsWhileItWorks, takeFromPersona, untilPersonaTookIt } from './personaChatDelivery';
import { isAnsweredByPersona } from './personaConversationOwnership';
import { recordFailedRun } from './recordFailedRun';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission, type FlowRunAdmissionPermit } from './runAdmission';
import { waitForTurnOfChat } from './runTurn';
import { enqueueSteeringMessage, withdrawSteeringMessage } from './steeringInbox';
import { letGo, letPersonaGoOn } from './pausedWork';
import { pausesNextWork } from './runDebugPause';
import { isOwnerAlive } from './runOwner';
import { savedWaitOf } from './summarizeConversation';
import { approvalLevelOf } from './approvalSetting';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/chatDelivery');

/** Work on a message, from the moment its turn has come until the work, or the inbox of an agent with memory, has ended with it. */
interface Start {
  /** Missing when the work that ended begins again without a new one. */
  message?: string;
  stop: AbortController;
  ended: Promise<void>;
}

/** Something that is done for a chat until it has worked, and once more when it is asked for meanwhile. */
interface Round { again: boolean; goOn?: () => void }

declare global {
  var __flujoChatDelivery: {
    deliveries: Map<string, Round>;
    starts: Map<string, Start>;
    scans?: Map<string, Promise<void>>;
    /** Work that begins for a waiting message belongs to nobody's request and to no other run. */
    onItsOwn: ReturnType<typeof AsyncLocalStorage.snapshot>;
  } | undefined;
}

const deliveryMemory = globalThis.__flujoChatDelivery ??= {
  deliveries: new Map(), starts: new Map(), scans: new Map(), onItsOwn: AsyncLocalStorage.snapshot(),
};
const { deliveries, starts, onItsOwn } = deliveryMemory;
const deliveryScans = deliveryMemory.scans ??= new Map();
const keyOf = (chat: string) => workspaceCacheKey('chat-delivery', chat);

const isStarting = (chat: string): boolean => starts.get(keyOf(chat))?.stop.signal.aborted === false;

/** The agent works in this chat, or is about to. */
const isAtWork = (chat: string): boolean => chatRunOf(chat) !== undefined || isStarting(chat);

/** The agent works, or begins as soon as it is the turn of what waits for it. */
export function goesOnByItself(chat: string): boolean {
  const outbox = outboxOf(chat);
  const state = getConversationStates().get(chat);
  return isAtWork(chat) || Boolean(outbox && state && nextMessage(state, outbox));
}

export function isStartingWith(chat: string, messageId: string): boolean {
  return starts.get(keyOf(chat))?.message === messageId;
}

/** Ends work that is about to begin or has just begun. Only an agent that has the message already is waited for. */
export async function stopStart(chat: string): Promise<void> {
  const start = starts.get(keyOf(chat));
  if (!start) return;
  const isTaken = start.message === undefined || outboxOf(chat)?.given.has(start.message);
  start.stop.abort(new CallStopped('person'));
  if (isTaken) await start.ended;
}

export function isWaitingChat(state: SharedState): boolean {
  return state.status === 'awaiting_tool_approval' || state.status === 'paused_debug' || isWaitingForPerson(state);
}

const isStopped = (state: SharedState, outbox: Outbox): boolean =>
  outbox.held === true || state.recovery?.classification === 'cancelled';

/**
 * The message whose turn it is when nobody works in the chat. A question waits for its answer; only a message that is
 * not to wait and was written after it takes its place. After Stop, after an error and behind a message the agent did
 * not take, the rest waits for the person. Another agent neither takes the place of an answer nor ends a Stop, and only
 * an instruction for a helper lets one go on that failed, no result does. When the agent with memory of the chat was
 * deleted, everything waits until somebody else is chosen.
 */
function nextMessage(state: SharedState, outbox: Outbox): WaitingMessage | undefined {
  if (isAnsweredByPersona(state) && !memoryAgentOf(state)) return undefined;
  const waitingSince = isWaitingChat(state) ? savedWaitOf(state).waitingSince ?? 0 : undefined;
  const stopped = isStopped(state, outbox);
  const failed = state.status === 'error'
    && (state.recovery?.classification !== 'interrupted' || state.recovery.failure?.category === 'interrupted_again_and_again');
  const mayGoOn = ({ from, acceptedAt }: WaitingMessage) => from
    ? waitingSince === undefined && !stopped && !(failed && from.kind === 'completion')
    : waitingSince === undefined || acceptedAt >= waitingSince;
  const left = outbox.messages.filter(({ clientId }) => !outbox.given.has(clientId));
  const now = left.find(message => message.when === 'now' && message.state === 'waiting' && mayGoOn(message));
  if (now || waitingSince !== undefined || stopped || failed) return now;
  return left[0]?.state === 'waiting' ? left[0] : undefined;
}

/**
 * What the person writes now goes out at once: they stopped the chat, or nobody works in it and nothing in it goes on
 * by itself.
 */
export function goesOutAtOnce(chat: string, state: SharedState, outbox: Outbox): boolean {
  if (isStarting(chat)) return false;
  return isStopped(state, outbox)
    || (chatRunOf(chat) === undefined && !isWaitingChat(state) && !outbox.given.size && !nextMessage(state, outbox));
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
    debug: !waiting.from && pausesNextWork(state),
    requireApproval: approvalLevelOf(state),
    source: isWorkerMode() ? 'internal' as const : 'chat' as const,
    mcpAppContexts: waiting.appContexts && withNewAppContexts(state.mcpAppContexts, waiting.appContexts),
    mcpSkillSelections: skillSelectionsOf(waiting.skills),
  };
}

/** What a message starts is done for the one who sent it. */
const asSentBy = <Value>({ sentBy, linkedMachine }: WaitingMessage, work: () => Value): Value =>
  runForAutomationStarter(sentBy, () => runForLinkedMachine(linkedMachine, work));

const takesMessages = (chat: string, state: SharedState): boolean =>
  state.status === 'running' && !state.isCancelled && chatRunOf(chat) !== undefined;

/** A run that works already has its skills, and works with the rights of who began it. */
function needsWorkOfItsOwn({ skills, appContexts, linkedMachine, sentBy }: WaitingMessage, state: SharedState): boolean {
  return Boolean(skills?.length) || appContexts !== undefined || isForSomebodyElse({ startedBy: sentBy, linkedMachine }, state);
}

const partOfMeeting = ({ clientId, text, files, to, writtenBy }: WaitingMessage) => ({ id: clientId, content: text, files, to: to?.id, writtenBy });

/** The same in a meeting: everybody who takes part hears it at once. One that ends just now goes on with it instead. */
async function sayInMeeting(chat: string, state: SharedState, outbox: Outbox): Promise<void> {
  for (const waiting of outbox.messages.filter(({ when, state: at }) => when === 'now' && at === 'waiting')) {
    if (!takesMessages(chat, state) || outbox.given.has(waiting.clientId) || needsWorkOfItsOwn(waiting, state)) continue;
    outbox.given.set(waiting.clientId, 'run');
    const { sayWhileItWorks } = await import('@/backend/execution/meeting/room/roomDelivery');
    try {
      if (!await asSentBy(waiting, () => sayWhileItWorks(chat, partOfMeeting(waiting)))) outbox.given.delete(waiting.clientId);
    } catch (error) {
      log.warn(`A message of chat ${chat} could not be given to its meeting.`, error);
      await failMessage(chat, waiting, error);
    }
  }
}

/**
 * Gives messages that are not to wait to the agent that works. It takes them at its next step. When it waits for an
 * answer, a message the person wrote instead ends that. Files are read before the turn to give comes, so nobody else
 * waits for them.
 */
async function giveToWorkingAgent(chat: string): Promise<void> {
  const state = getConversationStates().get(chat);
  const outbox = outboxOf(chat);
  if (!state || !outbox || outbox.isElsewhere || !isAtWork(chat)) return;
  if (state.meetingRoom) return sayInMeeting(chat, state, outbox);
  const personaId = memoryAgentOf(state);
  const hears = takesMessages(chat, state) && (!personaId || await hearsWhileItWorks(personaId));
  for (const waiting of hears ? outbox.messages : []) {
    if (waiting.when !== 'now' || waiting.state !== 'waiting' || outbox.given.has(waiting.clientId) || needsWorkOfItsOwn(waiting, state)) continue;
    let message: FlujoChatMessage;
    try {
      message = await talkMessageOf(chat, waiting);
    } catch (error) {
      log.warn(`A message of chat ${chat} could not be given to its agent.`, error);
      await failMessage(chat, waiting, error);
      continue;
    }
    await inOutboxLane(chat, async () => {
      if (!takesMessages(chat, state) || !outbox.messages.includes(waiting) || outbox.given.has(waiting.clientId)) return;
      outbox.given.set(waiting.clientId, 'inbox');
      enqueueSteeringMessage(chat, message);
    });
  }
  const written = outbox.messages.findLast(message => message.when === 'now' && message.state === 'waiting' && !message.from);
  if (written && isAtWork(chat)) await endWaitsForNewMessage(chat, written.acceptedAt);
}

/** Makes a message wait again that lies in the inbox of the agent. False when the agent has begun with it. */
export async function takeFromAgent(chat: string, messageId: string): Promise<boolean> {
  const outbox = outboxOf(chat);
  if (outbox?.isElsewhere) return false;
  const place = outbox?.given.get(messageId);
  const inboxOf = outbox?.messages.find(({ clientId }) => clientId === messageId)?.inboxOf;
  if (place === 'inbox' && !withdrawSteeringMessage(chat, messageId)) return false;
  if (inboxOf ? !await takeFromPersona(inboxOf, chat, messageId) : place === 'run') return false;
  outbox?.given.delete(messageId);
  return true;
}

/**
 * Call it while nobody works in the chat. What the last run left in its inbox waits again. While another FLUJO works in the
 * chat or delivers its messages, this one waits and looks again every minute.
 */
async function lookForNext(chat: string): Promise<{ state: SharedState; next: WaitingMessage } | undefined> {
  if (outboxOf(chat)?.messages.length === 0) return undefined;
  const state = await loadConversationState(chat, { throwOnReadError: true });
  if (!state || isConversationDeleted(chat) || (isInterruptedRun(state) && await isOwnerAlive(state.recovery!))) return undefined;
  return inOutboxLane(chat, async () => {
    const outbox = await openOutbox(chat);
    if (outbox.isElsewhere) return undefined;
    if (!isWaitingChat(state)) {
      for (const [id, place] of outbox.given) if (place === 'inbox') withdrawSteeringMessage(chat, id);
      outbox.given.clear();
    }
    const next = nextMessage(state, outbox);
    return next && { state, next };
  });
}

/**
 * Takes the message for work that begins now, unless something changed while it waited for its turn. What cannot be read
 * at this moment counts as changed: then its turn is looked for anew. `personaId` is the agent with memory it goes to.
 */
async function take(
  chat: string, wanted: WaitingMessage, personaId: string | undefined, stop: AbortSignal,
): Promise<SharedState | undefined> {
  const found = await lookForNext(chat).catch(() => undefined);
  if (!found || found.next !== wanted || stop.aborted || memoryAgentOf(asNextAnswerFinds(found.state)) !== personaId) return undefined;
  const outbox = outboxOf(chat)!;
  outbox.given.set(wanted.clientId, 'run');
  outbox.held = undefined;
  return found.state;
}

/** Waits until no automation works alone and FLUJO has room for work with these messages. */
export async function freePlace(chat: string, messages: FlujoChatMessage[], signal: AbortSignal): Promise<FlowRunAdmissionPermit> {
  for (;;) {
    await waitForTurnOfChat(chat, {}, signal);
    try {
      return await acquireFlowRunAdmissionWhenAvailable(
        { conversationId: chat, messages }, { deadline: Date.now() + chatAdmissionWaitMs(), signal });
    } catch (error) {
      if (signal.aborted || !isFlowRunPressureError(error) || error.code === 'FLOW_RUN_INPUT_INVALID') throw error;
    }
  }
}

/** Works on a message in a run of its own. False when it was not its turn any more. */
async function runWith(chat: string, waiting: WaitingMessage, message: FlujoChatMessage, stop: AbortSignal): Promise<boolean> {
  const permit = await freePlace(chat, [message], stop);
  const { runFlow } = await import('./runFlow');
  return withFlowRunAdmission(permit, () => withConversationExecutionLock(chat, async () => {
    const state = await take(chat, waiting, undefined, stop);
    if (!state) return false;
    const { clientId, from, sentBy, linkedMachine } = waiting;
    const messageId = `${clientId}-answer`;
    if (from?.kind === 'message') {
      promiseResult(state, { conversationId: from.senderConversationId, messageId, startedBy: sentBy, linkedMachine });
    }
    try {
      await asSentBy(waiting, () => runFlow({ conversationId: chat, abortSignal: stop, ...turnOf(state, waiting, message) }));
      await bringResult(chat);
      return true;
    } catch (error) {
      if (isFlowRunPressureError(error)) {
        takeBackResult(state, messageId);
      } else {
        await recordFailedRun(chat, error);
        await bringResult(chat);
      }
      throw error;
    }
  }));
}

/** The same for an agent with memory. It works on the message when its other work lets it. */
async function askPersona(
  personaId: string, chat: string, waiting: WaitingMessage, message: FlujoChatMessage, stop: AbortSignal,
): Promise<boolean> {
  const { clientId } = waiting;
  const isGiven = await withConversationExecutionLock(chat, async () => {
    const state = await take(chat, waiting, personaId, stop);
    return state !== undefined && inOutboxLane(chat, async () => {
      const outbox = outboxOf(chat);
      if (!outbox?.messages.includes(waiting)) return false;
      if (waiting.inboxOf !== personaId) {
        waiting.inboxOf = personaId;
        await changeOutbox(chat, outbox, {});
      }
      await asSentBy(waiting, () => giveToPersona(personaId, chat, clientId, state.personaBehaviorSlotKey, turnOf(state, waiting, message)));
      return true;
    });
  });
  if (isGiven) await untilPersonaTookIt(personaId, chat, clientId, stop);
  return isGiven;
}

/**
 * An agent with memory finds this message in its inbox. After a restart somebody else can have been chosen for the chat,
 * and the turn of a goal counts only while the goal goes on. It stays out of the lane: whoever takes the message back
 * holds that until the agent has let go of it.
 */
export async function isStillAsked(personaId: string, chat: string, { id, goalTurn }: FlujoChatMessage): Promise<boolean> {
  if (goalTurn) {
    const goal = await loadChatGoal(chat);
    if (goal?.state !== 'active' || goal.turn?.messageId !== id) return false;
  } else {
    if (outboxOf(chat)?.given.has(id)) return true;
    const saved = await savedOutbox(chat).catch(() => undefined);
    if (saved?.messages.find(({ clientId }) => clientId === id)?.inboxOf !== personaId) return true;
  }
  const state = await loadConversationState(chat);
  return !state || memoryAgentOf(asNextAnswerFinds(state)) === personaId;
}

/** Begins the meeting of this chat with a message, or lets it go on with it. */
async function goOnWithMeeting(chat: string, waiting: WaitingMessage, stop: AbortSignal): Promise<boolean> {
  const room = await withConversationExecutionLock(chat, () => take(chat, waiting, undefined, stop));
  if (!room) return false;
  const { bringIntoMeeting } = await import('@/backend/execution/meeting/room/roomDelivery');
  try {
    await asSentBy(waiting, () => bringIntoMeeting(room, partOfMeeting(waiting), stop));
  } catch (error) {
    if (!stop.aborted) await recordFailedRun(chat, error);
    throw error;
  }
  return true;
}

/** The person wrote into work they had held before a step. It goes on with that step, and hears the message while it works. */
async function letHeldWorkGoOn(chat: string, stop: AbortSignal): Promise<void> {
  const permit = await freePlace(chat, [], stop);
  const { runFlow } = await import('./runFlow');
  await withFlowRunAdmission(permit, () => withConversationExecutionLock(chat, async () => {
    const state = await loadConversationState(chat, { throwOnReadError: true });
    if (state?.status !== 'paused_debug' || stop.aborted) return;
    await letGo(chat, state);
    try {
      await continueLinkedWork(state, () => runFlow({
        conversationId: chat, mode: 'conversation', flujo: true, requireApproval: approvalLevelOf(state), userTurn: false, continueDebug: true,
        source: isWorkerMode() ? 'internal' : 'chat', abortSignal: stop,
      }));
    } catch (error) {
      await recordFailedRun(chat, error);
    }
    await bringResult(chat);
  }));
}

async function startWith(chat: string, state: SharedState, waiting: WaitingMessage, stop: AbortSignal): Promise<boolean> {
  if (state.meetingRoom) return goOnWithMeeting(chat, waiting, stop);
  if (state.status === 'paused_debug') {
    const goesOn = isAnsweredByPersona(state) ? letPersonaGoOn(chat, state) : letHeldWorkGoOn(chat, stop);
    if (!goesOn) throw new Error('Nobody knows any more which work of its agent this chat was held in.');
    await goesOn;
    return false;
  }
  const message = await abortable(talkMessageOf(chat, waiting), stop);
  const next = await asSentBy(waiting, () => chatForNextMessage(chat, state));
  const personaId = next && memoryAgentOf(next);
  const { inboxOf } = waiting;
  if (inboxOf && inboxOf !== personaId) {
    if (!await takeFromPersona(inboxOf, chat, waiting.clientId)) {
      await untilPersonaTookIt(inboxOf, chat, waiting.clientId, stop);
      return true;
    }
    waiting.inboxOf = undefined;
  }
  return personaId ? askPersona(personaId, chat, waiting, message, stop) : runWith(chat, waiting, message, stop);
}

async function begin<Result>(
  chat: string, message: string | undefined, stop: AbortController, work: () => Promise<Result>,
): Promise<Result> {
  const key = keyOf(chat);
  const going = (starts.get(key)?.ended ?? Promise.resolve()).then(work);
  const start: Start = { message, stop, ended: going.then(() => undefined, () => undefined) };
  starts.set(key, start);
  try {
    return await going;
  } finally {
    if (starts.get(key) === start) starts.delete(key);
  }
}

/** Lets work begin again that no message begins. Stop ends it, and what waits goes out when it is over. */
export function beginAgain(chat: string, work: (stop: AbortSignal) => Promise<void>): Promise<void> {
  const stop = new AbortController();
  return begin(chat, undefined, stop, () => work(stop.signal));
}

async function deliver(chat: string): Promise<void> {
  for (;;) {
    await starts.get(keyOf(chat))?.ended;
    const found = await withConversationExecutionLock(chat, () => lookForNext(chat));
    if (!found) return;
    const { state, next } = found;
    const stop = new AbortController();
    let hadItsTurn = true;
    let whyNot: unknown;
    try {
      hadItsTurn = await begin(chat, next.clientId, stop, () => startWith(chat, state, next, stop.signal));
    } catch (error) {
      if (stop.signal.aborted || (isFlowRunPressureError(error) && error.code !== 'FLOW_RUN_INPUT_INVALID')) continue;
      log.warn(`The work on a message of chat ${chat} ended with an error.`, error);
      if (state.meetingRoom) whyNot = error;
    }
    if (hadItsTurn && !stop.signal.aborted) await failMessage(chat, next, whyNot);
  }
}

const pauseAfter = (failures: number): number => Math.min(250 * 2 ** failures, 60_000);

/**
 * Does this for a chat now or, when it is under way, once more. After a failure it tries again, with growing pauses. A
 * damaged file stays damaged until somebody does something: then it is asked for anew.
 */
function keepAt(what: string, chat: string, work: (chat: string) => Promise<void>): void {
  const key = workspaceCacheKey(what, chat);
  const underWay = deliveries.get(key);
  if (underWay) {
    underWay.again = true;
    underWay.goOn?.();
    return;
  }
  const round: Round = { again: true };
  deliveries.set(key, round);
  const workspace = getCurrentWorkspace();
  void onItsOwn(() => runWithWorkspace(workspace, async () => {
    for (let failures = 0; round.again;) {
      round.again = false;
      try {
        await work(chat);
        failures = 0;
      } catch (error) {
        if (error instanceof DamagedFileError) {
          log.error(`The messages of chat ${chat} wait because a file of it is damaged.`, error);
          continue;
        }
        failures += 1;
        round.again = true;
        const pause = pauseAfter(failures);
        log.warn(`The messages of chat ${chat} did not get on. They are looked at again in ${pause} ms.`, error);
        await new Promise<void>(resolve => {
          round.goOn = resolve;
          setTimeout(resolve, pause).unref();
        });
      }
    }
    deliveries.delete(key);
  }));
}

/** Brings the waiting messages of a chat to its agent, each when its turn has come. Nobody waits for this. */
export function deliverSoon(chat: string): void {
  keepAt('chat-giving', chat, giveToWorkingAgent);
  keepAt('chat-delivery', chat, deliver);
}

readChatNews('delivery', (event: FollowedEvent) => {
  const mayMatter = event.type === 'setup' || ((event.type === 'run:start' || event.type === 'run:done') && !event.depth);
  if (mayMatter && outboxOf(event.conversationId)?.messages.length) deliverSoon(event.conversationId);
});

async function scanChatDelivery(): Promise<void> {
  const chats = await retryTransientFileOperation(chatsWithOutbox, {
    label: 'chat-outbox-list',
    isTransient: error => isTransientFileError(error) || fileErrorCode(error) === 'EIO',
    delaysMs: pauseAfter,
    onRetry: error => log.warn('Could not look for the messages that waited. It is tried again.', error),
  });
  for (const chat of chats) {
    keepAt('chat-opening', chat, async () => {
      if ((await inOutboxLane(chat, () => openOutbox(chat))).messages.length) deliverSoon(chat);
    });
  }
}

/** Messages that wait and that no other FLUJO has go out, unless their chat was stopped or failed. No chat waits for another one. */
export function startChatDelivery(): Promise<void> {
  const key = workspaceCacheKey('chat-delivery-scan');
  const underway = deliveryScans.get(key);
  if (underway) return underway;
  const scan = scanChatDelivery().finally(() => {
    if (deliveryScans.get(key) === scan) deliveryScans.delete(key);
  });
  deliveryScans.set(key, scan);
  return scan;
}
