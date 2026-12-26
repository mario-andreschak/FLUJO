import { isDeepStrictEqual } from 'node:util';
import pick from 'lodash/pick';
import type { ConversationMessageSegment, FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent, RawExecutionEvent } from '@/shared/types/execution/events';
import type { ChangedFileInTalk } from '@/shared/types/earlierFiles';
import { afterFilesBack, carriesFilesOf, withChangedFiles } from '@/shared/utils/changedFilesInTalk';
import { inShortTurns } from '@/utils/shortTurn';
import { placesInChat } from './grownChat';

/**
 * A chat shows more than its AI is given: the steps of nested flows, and messages that were
 * taken out of later requests. `SharedState.messages` is what the AI is given. This module
 * keeps what the log says the chat shows, and brings the two together for saving and showing.
 */

type ChatEvent = ExecutionEvent | RawExecutionEvent;

export const isNestedStep = (message: FlujoChatMessage): boolean => (message.depth ?? 0) > 0;
export const isInModelContext = (message: FlujoChatMessage): boolean => !message.outOfContext && !isNestedStep(message);
export const tellsContextUsage = (message: FlujoChatMessage): boolean => message.contextUsage !== undefined || !!message.usage;
export const tellsMachine = (message: FlujoChatMessage): boolean => !!message.fleetRun?.machineName;

/** The messages that logged events describe, one event at a time. */
export class LoggedMessages {
  private messages: Array<FlujoChatMessage | undefined>;
  private indexById: Map<string, number> | undefined;
  private removed = 0;
  private readonly repeatedIds: Map<string, number> | undefined;

  constructor(private readonly view: 'shown' | 'context', earlier: readonly FlujoChatMessage[] = [], wholeLog = false) {
    this.messages = [...earlier];
    // The first Codex live-streaming release reused ids such as `stream_codex_item_0` for
    // later messages. Read from the start of a log, each of those is a message of its own.
    this.repeatedIds = wholeLog ? new Map() : undefined;
  }

  /** Learns in short turns where each message stands. The first question would find it out in one go. */
  async learnPlaces(): Promise<this> {
    const places = new Map<string, number>();
    await inShortTurns(this.messages, (message, index) => { if (message?.id) places.set(message.id, index); });
    this.indexById = places;
    return this;
  }

  /** Files of steps whose message is not there yet, by the call of the tool. */
  private readonly earlyFiles = new Map<string, ChangedFileInTalk[]>();

  has(id: string): boolean { return this.index().has(id); }

  get(id: string): FlujoChatMessage | undefined {
    const known = this.index().get(id);
    return known === undefined ? undefined : this.messages[known];
  }

  list(): FlujoChatMessage[] {
    if (this.removed > 0) {
      this.messages = this.messages.filter(message => message !== undefined);
      this.indexById = undefined;
      this.removed = 0;
    }
    return this.messages as FlujoChatMessage[];
  }

  put(message: FlujoChatMessage): void {
    const index = this.index(), known = index.get(message.id);
    if (known !== undefined) {
      const written = pick(this.messages[known], 'answeredBy', 'standIn', 'changedFiles');
      this.messages[known] = Object.keys(written).length ? { ...written, ...message } as FlujoChatMessage : message;
    }
    else { index.set(message.id, this.messages.length); this.messages.push(message); }
    if (this.earlyFiles.size === 0) return;
    for (const { id } of message.tool_calls ?? []) {
      const files = this.earlyFiles.get(id);
      if (files && this.earlyFiles.delete(id)) this.addFiles(files, id);
    }
  }

  private addFiles(files: ChangedFileInTalk[], toolCallId: string | undefined): void {
    const carries = carriesFilesOf(toolCallId);
    const index = this.messages.findLastIndex(message => message !== undefined && carries(message));
    if (index >= 0) this.messages[index] = withChangedFiles(this.messages[index]!, files);
    else if (toolCallId) this.earlyFiles.set(toolCallId, files);
  }

  accept(event: ChatEvent): void {
    if (event.type === 'message') {
      const message = event.message;
      if (message?.id && message.role !== 'system') this.put(this.asLogged(event, this.ownId(message.id)));
    } else if (event.type === 'node:changed-files') {
      const nodeId = event.node?.nodeId;
      if (!nodeId || event.changedFiles.length === 0) return;
      for (let index = this.messages.length - 1; index >= 0; index--) {
        const message = this.messages[index];
        if (message?.processNodeId !== nodeId) continue;
        this.messages[index] = { ...message, changedFiles: event.changedFiles.map(({ path, status }) => ({ path, status })) };
        return;
      }
    } else if (event.type === 'files:changed') {
      this.addFiles(event.files, event.toolCallId);
    } else if (event.type === 'files:back') {
      this.messages = this.messages.map(message => message && afterFilesBack(message, event));
    } else if (event.type === 'message:removed') {
      const known = this.index().get(event.messageId);
      if (known === undefined) return;
      if (this.view === 'context' || event.fromChat) this.remove(event.messageId);
      else this.messages[known] = { ...this.messages[known]!, outOfContext: true };
    }
  }

  remove(id: string): void {
    const index = this.index(), known = index.get(id);
    if (known === undefined) return;
    this.messages[known] = undefined;
    index.delete(id);
    this.removed++;
  }

  private index(): Map<string, number> {
    if (!this.indexById) {
      this.indexById = new Map();
      for (let index = 0; index < this.messages.length; index++) {
        const id = this.messages[index]?.id;
        if (id) this.indexById.set(id, index);
      }
    }
    return this.indexById;
  }

  private ownId(id: string): string {
    if (!this.repeatedIds || !id.startsWith('stream_codex_item_')) return id;
    const times = (this.repeatedIds.get(id) ?? 0) + 1;
    this.repeatedIds.set(id, times);
    return times > 1 ? `${id}_legacy_${times}` : id;
  }

  /** Where a message came from is the log's to say; a message cannot claim it for itself. */
  private asLogged(event: Extract<ChatEvent, { type: 'message' }>, id: string): FlujoChatMessage {
    const { executionOrigin: claimedOrigin, outOfContext: claimedPlace, ...message } = event.message;
    const depth = event.depth ?? 0;
    const origin = this.view === 'shown' ? event.messageOrigin : undefined;
    if (!claimedOrigin && !claimedPlace && !origin && depth === 0 && id === event.message.id) return event.message;
    return { ...message, id, ...(depth > 0 ? { depth } : {}), ...(origin ? { executionOrigin: origin } : {}) } as FlujoChatMessage;
  }
}

export interface LogPosition { offset: number; sequence: number }

/** What is known of a chat's log: the messages it shows, and up to where they are complete. */
export interface ChatHistory {
  logged: LoggedMessages;
  covered?: LogPosition;
  /** The log was seen to hold every message of the chat, so the chat can be rebuilt from it. */
  holdsChat?: boolean;
  /** What its messages take in their files. */
  savedBytes?: number;
  /** Message files that could not be read. Only the log can still hold their messages. */
  missing?: readonly ConversationMessageSegment[];
  /** What somebody wrote while the chat was at rest, when only the log holds it: the run that took it ended before it was saved. */
  notStarted?: Set<string>;
}

/** A symbol travels with copies of the state (`{ ...state }`) but never into JSON, a trace or an answer. */
const HISTORY = Symbol.for('flujo.chat.history');
type ChatState = { messages?: FlujoChatMessage[]; [HISTORY]?: ChatHistory };

export function chatHistory(state: object): ChatHistory {
  return (state as ChatState)[HISTORY] ??= { logged: new LoggedMessages('shown') };
}

export const savedBytesOfChat = (state: object): number | undefined => (state as ChatState)[HISTORY]?.savedBytes;

export function setChatHistory(state: object, messages: readonly FlujoChatMessage[], covered?: LogPosition): void {
  (state as ChatState)[HISTORY] = { logged: new LoggedMessages('shown', messages), covered };
}

export function noteChatEvents(state: object, events: Iterable<ChatEvent>): void {
  const { logged, notStarted } = chatHistory(state);
  for (const event of events) {
    logged.accept(event);
    if (event.type === 'message') notStarted?.delete(event.message.id);
  }
}

/** One message of the talk by its id. */
export function shownMessage(state: { messages?: FlujoChatMessage[] }, id: string): FlujoChatMessage | undefined {
  const { messages = [] } = state;
  return chatHistory(state).logged.get(id) ?? messages[placesInChat(messages).get(id) ?? -1];
}

/** Notes the events of a rewrite. The answer takes exactly these back again. */
export function noteChatRewrite(state: object, events: Iterable<ChatEvent>): () => void {
  const { logged } = chatHistory(state);
  const before = new Map<string, FlujoChatMessage | undefined>();
  for (const event of events) {
    const id = event.type === 'message' ? event.message.id : event.type === 'message:removed' ? event.messageId : undefined;
    if (id && !before.has(id)) before.set(id, logged.get(id));
    logged.accept(event);
  }
  return () => {
    for (const [id, message] of before) {
      if (message) logged.put(message);
      else logged.remove(id);
    }
  };
}

/** The log grew from `start` to `end` by events this state knows. Bytes in between that it does not know stay uncovered. */
export function noteLogGrowth(state: object, start: number, end: number, events: Iterable<{ seq?: unknown }>): void {
  const history = chatHistory(state);
  if ((history.covered?.offset ?? 0) !== start) return;
  let sequence = history.covered?.sequence ?? -1;
  for (const { seq } of events) if (Number.isSafeInteger(seq)) sequence = Math.max(sequence, seq as number);
  history.covered = { offset: end, sequence };
}

type ShownForm = { logged?: FlujoChatMessage; form: FlujoChatMessage };
const host = globalThis as typeof globalThis & { __flujoShownFormsV1?: WeakMap<object, ShownForm> };
const shownForms = host.__flujoShownFormsV1 ??= new WeakMap();

/** The context's message with what only the log knows about it. Unchanged content keeps the known object. */
function shownForm(message: FlujoChatMessage, logged?: FlujoChatMessage): FlujoChatMessage {
  if (message === logged) return message;
  const known = shownForms.get(message);
  if (known && known.logged === logged) return known.form;
  const { executionOrigin: claimedOrigin, outOfContext: claimedPlace, answeredBy: claimedRecord, standIn: claimedStandIn, ...own } = message;
  if (!logged && message.id && !claimedOrigin && !claimedPlace && !claimedRecord && !claimedStandIn) return message;
  const form: Record<string, unknown> = {
    ...own,
    id: message.id || crypto.randomUUID(),
    ...(logged?.executionOrigin ? { executionOrigin: logged.executionOrigin } : {}),
    ...(logged?.changedFiles ? { changedFiles: logged.changedFiles } : {}),
    ...(logged?.answeredBy ? { answeredBy: logged.answeredBy } : {}),
    ...(logged?.standIn ? { standIn: logged.standIn } : {}),
  };
  for (const key of Object.keys(form)) if (form[key] === undefined) delete form[key];
  const same = [logged, known?.form].find(other => other && isDeepStrictEqual(form, { ...other }));
  shownForms.set(message, { logged, form: same ?? form as FlujoChatMessage });
  return same ?? form as FlujoChatMessage;
}

/**
 * Everything the chat shows: `context` in its own order, and around it the logged messages that
 * are not part of it, where they arrived. Messages for the AI only (role `system`) are left out.
 * The two are in step up to where a message was logged before one that stands above it.
 */
export function mergeShownMessages(
  logged: readonly FlujoChatMessage[], context: readonly FlujoChatMessage[], isLogged: (id: string) => boolean = () => true,
): FlujoChatMessage[] {
  const inStep: FlujoChatMessage[] = [];
  let next = 0;
  for (const message of logged) {
    if (context[next] !== message) while (context[next]?.role === 'system') next++;
    if (context[next] === message || context[next]?.id === message.id) inStep.push(shownForm(context[next++], message));
    else inStep.push(message);
  }
  const rest = context.slice(next).filter(message => message.role !== 'system');
  const loggedBefore = new Set(rest.map(message => message.id).filter(isLogged));
  let from = logged.length;
  for (let index = logged.length - 1; index >= 0 && loggedBefore.size > 0; index--) {
    if (loggedBefore.delete(logged[index].id)) from = index;
  }
  if (from === logged.length) {
    for (const message of rest) inStep.push(shownForm(message));
    return inStep;
  }

  for (let index = logged.length - 1; index >= from; index--) {
    while (context[next - 1]?.role === 'system') next--;
    if (context[next - 1]?.id === logged[index].id) next--;
  }
  const given = context.slice(next).filter(message => message.role !== 'system');
  const others = logged.slice(from);
  const place = new Map(given.map((message, index) => [message.id, index]));
  const loggedById = new Map(others.map(message => [message.id, message]));
  const merged = inStep.slice(0, from);
  next = 0;
  const giveUpTo = (end: number) => {
    for (; next < end; next++) merged.push(shownForm(given[next], loggedById.get(given[next].id)));
  };
  for (const message of others) {
    const index = place.get(message.id);
    if (index === undefined) merged.push(message);
    else giveUpTo(index + 1);
  }
  giveUpTo(given.length);
  return merged;
}

export function shownMessages(state: object): FlujoChatMessage[] {
  const { logged } = chatHistory(state);
  return mergeShownMessages(logged.list(), (state as ChatState).messages ?? [], id => logged.has(id));
}

/** The events that write `messages`, as a chat shows them, into the log of another chat. */
export function eventsOfShownMessages(messages: readonly FlujoChatMessage[]): RawExecutionEvent[] {
  return messages.flatMap(shown => {
    const { depth, executionOrigin, outOfContext, ...message } = shown;
    const event: RawExecutionEvent = {
      type: 'message',
      message: message as FlujoChatMessage,
      ...(depth ? { depth } : {}),
      ...(executionOrigin ? { messageOrigin: executionOrigin } : {}),
    };
    return outOfContext ? [event, { type: 'message:removed', messageId: shown.id } as RawExecutionEvent] : [event];
  });
}

/** The message as pages and outside programs get it. */
export function displayedMessage(message: FlujoChatMessage): FlujoChatMessage {
  if (message.outOfContext === undefined && message.written === undefined) return message;
  const { outOfContext: _outOfContext, written, ...displayed } = message;
  return (written === undefined ? displayed : { ...displayed, content: written }) as FlujoChatMessage;
}
