import type {
  ChangeAnswer, FileReference, OutboxEntry, Positions, SendAnswer, SendMessage, StopChat,
} from '@/shared/types/chatPage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { isHeldBeforeItBegan } from '@/shared/chatRun';
import { isTimeZone } from '@/utils/shared/timeZone';
import { parseMcpAppModelContexts } from '@/backend/mcpApps/modelContext';
import { currentStarter } from '@/backend/services/accounts/context';
import { personOf } from '@/backend/services/accounts/person';
import { calledFromOutside } from '@/backend/services/accounts/outsideCaller';
import { personAtWork } from '@/backend/services/approvals/permissions';
import { linkedMachineMark } from '@/backend/services/fleet/fleetCaller';
import { bringToMemberChat, holdTeams } from '@/backend/services/ultrateam/chatTeams';
import { isConversationDeleted } from './cancellation';
import { deliverSoon, goesOutAtOnce, isStartingWith, isWaitingChat, takeFromAgent } from './chatDelivery';
import { keepFiles } from './chatFiles';
import { changeOutbox, entryOf, holdMessages, openOutbox, outboxOf, type Outbox } from './chatOutbox';
import { inOutboxLane, type WaitingMessage } from './chatOutboxStore';
import { ChatRequestError } from './chatRequestError';
import { createChat } from './chatSetup/createChat';
import { noteWhoWasHere, rememberNewChat } from './chatSetup/lastChoices';
import { requestedSetup } from './chatSetup/requestedSetup';
import { asNextAnswerFinds, memoryAgentOf } from './chatSetup/setupOfChat';
import { skillSelectionsOf } from './chatSkills';
import { chatRunOf, goesOnFrom, isWorkingOn, isWorkOf } from './chatWork';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { openConversationIndex, touchConversationsInIndex } from './conversationIndex';
import { currentSequence, warmConversationSequence } from './conversationLog';
import { deletedConversations } from './conversationTrash';
import { loadConversationState } from './loadConversationState';
import { heldRunOf } from './pausedWork';
import { shownMessage } from './shownMessages';
import { stopChat } from './stopChat';
import { isUnderWay } from './stopConversationRun';
import { cancelDetachedTasksForChild } from './handlers/subflowDetachedInvocation';
import { teamOfChat } from './teamsOfChats';
import { hasRunningWorkflow } from './ultracode/workflowEngine';
import type { SharedState } from './types';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/chatMessages');

const isText = (value: unknown): value is string => typeof value === 'string';
const isWhen = (value: unknown): value is SendMessage['when'] => value === 'now' || value === 'after';

function isFile(value: unknown): value is FileReference {
  const file = value as FileReference | null;
  return typeof file === 'object' && file !== null && isText(file.id) && isText(file.name)
    && (file.size === undefined || Number.isFinite(file.size)) && (file.mimeType === undefined || isText(file.mimeType));
}

function isMember(value: unknown): value is NonNullable<SendMessage['to']> {
  const member = value as SendMessage['to'] | null;
  return typeof member === 'object' && member !== null && isText(member.id) && isText(member.name);
}

export function isMessageId(value: unknown): value is string {
  return isText(value) && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/** Reads a message a person sent. What does not fit is refused before anything is saved. */
export function sentMessageOf(value: unknown): SendMessage {
  const message = (value ?? {}) as SendMessage;
  const { clientId, text, files, when, setup, skills, appContexts, timeZone, to, isTrial } = message;
  const chosen = setup && requestedSetup(setup);
  if (!isMessageId(clientId) || !isText(text) || !isWhen(when)
    || (files !== undefined && !(Array.isArray(files) && files.every(isFile)))
    || (setup !== undefined && !chosen)
    || (to !== undefined && !isMember(to))
    || (skills !== undefined && !(Array.isArray(skills) && skills.every(isText)))) {
    throw new ChatRequestError(400, 'This message is not complete.');
  }
  skillSelectionsOf(skills);
  const contexts = parseMcpAppModelContexts(appContexts === undefined ? undefined : JSON.stringify(appContexts));
  if (contexts.error) throw new ChatRequestError(400, contexts.error);
  return {
    clientId, text, when,
    ...(files?.length ? { files } : {}),
    ...(chosen ? { setup: chosen } : {}),
    ...(skills?.length ? { skills } : {}),
    ...(contexts.contexts ? { appContexts: contexts.contexts } : {}),
    ...(isTimeZone(timeZone) ? { timeZone } : {}),
    ...(to ? { to: { id: to.id, name: to.name } } : {}),
    ...(isTrial === true ? { isTrial } : {}),
  };
}

async function positionsOf(chat: string): Promise<Positions> {
  await warmConversationSequence(chat);
  return { list: touchConversationsInIndex([]), chat: currentSequence(chat) };
}

const noSuchChat = () => new ChatRequestError(404, 'There is no such chat.', 'chat-gone');
const chatIsDeleted = () => new ChatRequestError(410, 'This chat was deleted.', 'chat-gone');

async function livingChat(chat: string): Promise<SharedState | undefined> {
  if (isConversationDeleted(chat)) throw chatIsDeleted();
  let state = await loadConversationState(chat, { throwOnReadError: true });
  if (!state && !(await deletedConversations()).has(chat)) {
    await bringToMemberChat(chat);
    state = await loadConversationState(chat, { throwOnReadError: true });
  }
  if (!state && (await deletedConversations()).has(chat)) throw chatIsDeleted();
  return state;
}

const textOf = ({ content, written }: FlujoChatMessage): string => written ?? (isText(content) ? content : '');

function deliveredEntry(sent: SendMessage, message: FlujoChatMessage): OutboxEntry {
  const { clientId, text, files, when } = sent;
  const skills = sent.skills ?? message.skills;
  const { writtenBy } = message;
  return {
    clientId, text: text || textOf(message), ...(files ? { files } : {}), ...(skills?.length ? { skills: [...skills] } : {}), when, state: 'delivered', acceptedAt: message.timestamp ?? 0,
    ...(writtenBy ? { writtenBy } : {}),
  };
}

/** What waits is looked at before the talk: a message on its way into the talk is then found in one of the two. */
async function take(chat: string, sent: SendMessage, { sentBy, from }: Pick<WaitingMessage, 'sentBy' | 'from'>): Promise<SendAnswer> {
  const { clientId, text, files, when, skills, appContexts, timeZone, to } = sent;
  const outbox = await openOutbox(chat);
  const known = outbox.messages.find(message => message.clientId === clientId);
  const existing = await livingChat(chat);
  if (!existing && !sent.setup) throw noSuchChat();
  if (existing && known) return { at: await positionsOf(chat), entry: entryOf(known) };
  const inTalk = existing && shownMessage(existing, clientId);
  if (inTalk) return { at: await positionsOf(chat), entry: deliveredEntry(sent, inTalk) };
  const linkedMachine = linkedMachineMark();
  const writtenBy = from ? undefined : await personOf(sentBy);
  const message: WaitingMessage = {
    clientId, text, when, state: 'waiting', acceptedAt: Date.now(),
    ...(skills ? { skills } : {}), ...(appContexts ? { appContexts } : {}), ...(timeZone ? { timeZone } : {}), ...(to ? { to } : {}),
    ...(sentBy ? { sentBy } : {}), ...(linkedMachine ? { linkedMachine } : {}), ...(from ? { from } : {}),
    ...(writtenBy ? { writtenBy } : {}),
  };
  if (outbox.takenBack.includes(clientId)) return { at: await positionsOf(chat), entry: entryOf({ ...message, files }) };

  if (files) message.files = await keepFiles(chat, files);
  const withoutIt = (now: WaitingMessage[]) => now.filter(other => other.clientId !== clientId);
  if (existing) {
    if (when === 'after' && goesOutAtOnce(chat, existing, outbox)) message.when = 'now';
    if (!existing.meetingRoom) message.inboxOf = memoryAgentOf(asNextAnswerFinds(existing));
    await changeOutbox(chat, outbox, { messages: now => [...now, message] });
  } else {
    message.when = 'now';
    await changeOutbox(chat, outbox, { messages: now => [...withoutIt(now), message] });
    const isTheirs = !from && !linkedMachine && !sent.isTrial && !sent.setup?.isTry && !calledFromOutside();
    try {
      await noteWhoWasHere();
      await createChat(chat, sent.setup!, text, { author: writtenBy, begunBy: isTheirs ? personAtWork() : undefined });
      if (isTheirs) await rememberNewChat(sent.setup!).catch(error => log.warn('The next new chat begins without the choices of this one', error));
    } catch (error) {
      await changeOutbox(chat, outbox, { messages: withoutIt });
      throw error;
    }
  }
  if (isConversationDeleted(chat)) throw chatIsDeleted();
  return { at: await positionsOf(chat), entry: entryOf(message) };
}

/**
 * Takes a message. When this returns, the message is safe, and the same request made again changes nothing. The chat is
 * made with its first message.
 */
export async function sendMessage(chat: string, sent: SendMessage, sentBy?: string): Promise<SendAnswer> {
  const inLane = () => inOutboxLane(chat, () => take(chat, sent, { sentBy }));
  const answer = await livingChat(chat) ? await inLane() : await withConversationExecutionLock(chat, inLane);
  deliverSoon(chat);
  return answer;
}

export interface AgentLetter { id: string; content: string; agentMessage: NonNullable<FlujoChatMessage['agentMessage']> }

/**
 * Takes a message of another agent. One that works gets it at its next step; one that has ended goes on with it.
 */
export async function writeToAgent(
  chat: string,
  { id, content, agentMessage }: AgentLetter,
  sentBy = currentStarter(),
): Promise<void> {
  await inOutboxLane(chat, () => take(chat, { clientId: id, text: content, when: 'now' }, { sentBy, from: agentMessage }));
  deliverSoon(chat);
}

const noSuchMessage = () => new ChatRequestError(404, 'There is no such message.', 'message-gone');
const agentHasIt = () => new ChatRequestError(409, 'The agent has this message.', 'message-already-read');

export interface MessagePatch { text?: string; when?: 'now' | 'after' }

export function messagePatchOf(value: unknown): MessagePatch {
  const { text, when } = (value ?? {}) as MessagePatch;
  if ((text !== undefined && !isText(text)) || (when !== undefined && !isWhen(when))) {
    throw new ChatRequestError(400, 'This change of a message is not known.');
  }
  return { ...(text === undefined ? {} : { text }), ...(when === undefined ? {} : { when }) };
}

/** A message of the person that waits. What an agent wrote is not theirs to change. */
const ownMessage = (outbox: Outbox, clientId: string): WaitingMessage | undefined =>
  outbox.messages.find(message => message.clientId === clientId && !message.from);

/** Changes a message that waits, or sends one that failed again. New words are those of whoever writes them. */
export async function patchMessage(chat: string, clientId: string, patch: MessagePatch): Promise<ChangeAnswer> {
  const change = async () => {
    const outbox = await openOutbox(chat);
    const waiting = ownMessage(outbox, clientId);
    const state = await livingChat(chat);
    if (!state) throw noSuchChat();
    const isRewritten = patch.text !== undefined && patch.text !== waiting?.text;
    if (outbox.given.get(clientId) === 'run' && !isRewritten) return { at: await positionsOf(chat) };
    const isBack = waiting !== undefined && await takeFromAgent(chat, clientId);
    if (!waiting || !outbox.messages.includes(waiting)) {
      const delivered = shownMessage(state, clientId);
      if (!delivered) throw noSuchMessage();
      if (patch.text !== undefined && patch.text !== textOf(delivered)) throw agentHasIt();
      return { at: await positionsOf(chat) };
    }
    if (!isBack) {
      if (isRewritten) throw agentHasIt();
      return { at: await positionsOf(chat) };
    }
    const changed: WaitingMessage = {
      ...waiting, ...patch, state: 'waiting', why: undefined,
      ...(isRewritten ? { sentBy: currentStarter(), linkedMachine: linkedMachineMark() } : {}),
    };
    await changeOutbox(chat, outbox, { messages: now => now.map(message => message.clientId === clientId ? changed : message) });
    return { at: await positionsOf(chat) };
  };
  try {
    return await inOutboxLane(chat, change);
  } finally {
    deliverSoon(chat);
  }
}

/** Takes a waiting message back. */
export async function deleteMessage(chat: string, clientId: string): Promise<ChangeAnswer> {
  const takeBack = async () => {
    const outbox = await openOutbox(chat);
    const waiting = ownMessage(outbox, clientId);
    const state = await livingChat(chat);
    if (!state) throw noSuchChat();
    if (!outbox.takenBack.includes(clientId)) {
      if (!waiting) throw shownMessage(state, clientId) ? agentHasIt() : noSuchMessage();
      if (!await takeFromAgent(chat, clientId) || !outbox.messages.includes(waiting)) throw agentHasIt();
      await changeOutbox(chat, outbox, { messages: now => now.filter(message => message.clientId !== clientId), takenBack: [clientId] });
    }
    return { at: await positionsOf(chat) };
  };
  try {
    return await inOutboxLane(chat, takeBack);
  } finally {
    deliverSoon(chat);
  }
}

/** The chat itself rests, and its team or its helpers work. */
async function worksBeside(chat: string): Promise<boolean> {
  if (teamOfChat(chat)?.isPaused === false || hasRunningWorkflow(chat)) return true;
  const { helpersOf } = await openConversationIndex();
  return [...helpersOf(chat)].some(helper => chatRunOf(helper));
}

/**
 * Ends the work a person saw, or the work on one of their messages, also when that has not begun yet. Work that began
 * later goes on.
 */
export async function stopWork(chat: string, { run, messages }: StopChat): Promise<ChangeAnswer> {
  const state = await livingChat(chat);
  if (!state) {
    if (await cancelDetachedTasksForChild(chat)) return { at: {} };
    throw noSuchChat();
  }
  const working = chatRunOf(chat);
  const notBegun = working === undefined || isHeldBeforeItBegan(working) || working.waitsFor === 'busy';
  const hasWaitingMessage = async () => (outboxOf(chat) ?? await inOutboxLane(chat, () => openOutbox(chat)))
    .messages.some(({ clientId }) => messages.includes(clientId));
  const isBusyWait = working?.waitsFor === 'busy' && run === undefined && (messages.length === 0 || await hasWaitingMessage());
  const isRunningHelper = working === undefined && run === undefined
    && (state.parentRunId !== undefined || state.parentConversationId !== undefined || state.source === 'subflow')
    && state.status === 'running';
  const isMeant = (run !== undefined && isWorkOf(chat, run))
    || messages.some(id => isWorkingOn(chat, id) || isStartingWith(chat, id))
    || (notBegun && isWaitingChat(state) && (run === undefined || run === heldRunOf(state)?.id))
    || isBusyWait
    || isRunningHelper
    || (working === undefined && run === undefined && await worksBeside(chat))
    || ((working !== undefined || isUnderWay(state)) && await goesOnFrom(chat, run));
  if (isMeant) {
    const { status, body } = await stopChat(chat, `chat-stop-${Date.now()}`);
    if (status >= 400) throw new ChatRequestError(status, body.error ?? 'The work could not be stopped.');
    await holdTeams(chat);
  } else if (notBegun && outboxOf(chat)?.messages.some(({ clientId }) => messages.includes(clientId))) {
    await holdMessages(chat);
  }
  return { at: await positionsOf(chat) };
}
