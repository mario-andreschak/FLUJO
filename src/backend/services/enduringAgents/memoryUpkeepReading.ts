import { z } from 'zod';

import { ConversationMessageNotFoundError } from '@/backend/execution/flow/conversationFiles';
import { readConversationForwards, readConversationPage } from '@/backend/execution/flow/conversationPage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { AnsweredBy } from '@/shared/types/chatPage';
import { answersOfChat } from '@/shared/utils/answersOfChat';
import { messageText } from '@/utils/shared/edgeConditions';

import type { PersonaFlowDispatchRecord } from './personaDispatcher';

/** What one upkeep run is given to read, in every language no more than half of the smallest AI memory FLUJO works with. The rest of a longer chat follows in the next runs. */
const PART_CHARS = 100_000;
/** A part an AI cannot read is halved down to one message, a longer one down to this. */
const SMALLEST_CHARS = PART_CHARS / 32;
const EARLIER_CHARS = PART_CHARS / 10;
/** The notes that go with a part, so that nothing is noted twice. */
export const NOTES_CHARS = PART_CHARS / 10;
const EARLIER_MESSAGES = 12;
const FIRST_PAUSE_MS = 60_000;

const UpkeepPositionSchema = z.object({
  /** The last message that was read to its end. */
  messageId: z.string().min(1).optional(),
  timestamp: z.number().optional(),
  /** The message after it, longer than one part, was read up to here. */
  begun: z.object({
    messageId: z.string().min(1), chars: z.number().int().positive(), of: z.number().int().positive(),
  }).strict().optional(),
  /** The last message that no AI could read: later runs are not given it either. */
  passedOver: z.string().min(1).optional(),
  /** What stands there is not for this agent: somebody else answered. */
  elsewhere: z.literal(true).optional(),
}).strict();

/** How far a run reads one chat, counted in the messages of the chat. */
export const MemoryUpkeepReadingSchema = z.object({
  conversationId: z.string().min(1),
  through: UpkeepPositionSchema,
  done: z.number().int().nonnegative(),
  of: z.number().int().nonnegative(),
  /** The part cannot be made smaller. */
  smallest: z.literal(true).optional(),
  /** The first message this run passed over, counted from 1. */
  passedOver: z.number().int().positive().optional(),
}).strict();

type UpkeepPosition = z.infer<typeof UpkeepPositionSchema>;
export type MemoryUpkeepReading = z.infer<typeof MemoryUpkeepReadingSchema>;

export interface UpkeepProgress {
  from?: UpkeepPosition;
  /** Where the shortest part ended that could not be read: whatever is in the way lies before it. */
  failed?: UpkeepPosition;
  /** So many of the smallest parts are passed over, to see whether the AI can read what comes after them. */
  passOver?: number;
}

/** The message the reading has come to, in it or at its end. */
export function describeReading({ done, of, through: { begun } }: MemoryUpkeepReading) {
  return {
    done: done + (begun ? 1 : 0),
    of,
    ...(begun ? { percent: Math.floor(begun.chars / begun.of * 100) } : {}),
  };
}

export interface UpkeepMessage {
  message: FlujoChatMessage;
  content: string;
  alreadyRead?: true;
}

interface UpkeepPart {
  messages: UpkeepMessage[];
  reading: MemoryUpkeepReading;
}

interface Piece {
  /** Not there for the place where the reading starts. */
  message?: FlujoChatMessage;
  content: string;
  start: number;
  length: number;
  through: UpkeepPosition;
  done: number;
  of: number;
}
type SaidPiece = Piece & { message: FlujoChatMessage };

const textOf = ({ role, content, notForAll }: FlujoChatMessage) =>
  !notForAll && (role === 'user' || role === 'assistant') ? messageText(content).trim() : '';

function endOfCharacter(text: string, end: number): number {
  return end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) ? end - 1 : end;
}

const isBy = (by: AnsweredBy | undefined, personaId?: string) => by?.kind === 'memory' && by.id === personaId;

async function* unreadPages(conversationId: string, from: UpkeepPosition) {
  if (from.messageId) {
    try {
      for await (const page of readConversationForwards(conversationId, from.messageId)) yield { ...page, own: !from.elsewhere, readUntil: -Infinity };
      return;
    } catch (error) {
      if (!(error instanceof ConversationMessageNotFoundError)) throw error;
    }
  }
  for await (const page of readConversationForwards(conversationId)) yield { ...page, own: undefined, readUntil: from.timestamp ?? -Infinity };
}

/**
 * The place where the reading starts, then every message after it that is settled. Of a chat in which others answer
 * too, an agent remembers its own answers and what it was asked: a question is settled by who answers it.
 */
async function* unreadMessages(conversationId: string, from: UpkeepPosition, personaId?: string) {
  let own: boolean | undefined;
  let asked: Array<{ message: FlujoChatMessage; index: number; of: number; known: boolean }> = [];
  for await (const page of unreadPages(conversationId, from)) {
    const others = personaId !== undefined && page.memoryAgents;
    if (own === undefined) yield { index: page.startIndex, of: page.totalCount };
    own ??= page.own ?? (!others || others[0] === personaId);
    for (const [place, message] of page.messages.entries()) {
      asked.push({ message, index: page.startIndex + place, of: page.totalCount, known: message.timestamp <= page.readUntil });
      if (others && message.role === 'user' && !message.answeredBy) continue;
      if (others && message.answeredBy) own = isBy(message.answeredBy, personaId);
      for (const settled of asked) yield { ...settled, own };
      asked = [];
    }
  }
}

/** The place where the reading starts, then everything unread, no piece longer than `chars`. */
async function* unreadPieces(
  conversationId: string, from: UpkeepPosition, chars: number, personaId?: string, until?: UpkeepPosition,
): AsyncGenerator<Piece> {
  const passedOver = from.passedOver ? { passedOver: from.passedOver } : {};
  let through = from;
  let atEnd = until !== undefined && until.messageId === from.messageId;
  for await (const unread of unreadMessages(conversationId, from, personaId)) {
    const { index, of } = unread;
    if (!('message' in unread)) {
      yield { content: '', start: 0, length: 0, through, done: index, of };
      continue;
    }
    const { message, known, own } = unread;
    if (atEnd && until!.begun?.messageId !== message.id) return;
    const text = known || !own ? '' : textOf(message);
    const length = atEnd ? Math.min(until!.begun!.chars, text.length) : text.length;
    let start = from.begun?.messageId === message.id ? from.begun.chars : 0;
    do {
      const end = Math.min(length, endOfCharacter(text, start + chars));
      const whole = end >= text.length;
      through = whole ? { messageId: message.id, timestamp: message.timestamp, ...passedOver, ...(own ? {} : { elsewhere: true }) }
        : { ...through, begun: { messageId: message.id, chars: end, of: text.length } };
      yield { message, content: text.slice(start, end), start, length: text.length, through, done: index + (whole ? 1 : 0), of };
      start = end;
    } while (start < length);
    if (atEnd) return;
    atEnd = until?.messageId === message.id;
  }
}

function firstHalf(taken: Piece[], said: SaidPiece[]): Piece[] {
  if (said.length > 1) return taken.slice(0, taken.indexOf(said[Math.ceil(said.length / 2)]));
  const [piece] = said;
  const before = taken[taken.indexOf(piece) - 1];
  const content = piece.content.slice(0, endOfCharacter(piece.content, Math.ceil(piece.content.length / 2)));
  const begun = { messageId: piece.message.id, chars: piece.start + content.length, of: piece.length };
  return [before, { ...piece, content, done: before.done, through: { ...before.through, begun } }];
}

async function earlierMessages(conversationId: string, before: string, passedOver?: string, personaId?: string): Promise<UpkeepMessage[]> {
  const page = await readConversationPage(conversationId, { limit: EARLIER_MESSAGES, before });
  if (!page) return [];
  const answers = answersOfChat(page.messages);
  const isOwn = (place: number) => !personaId || !page.state.memoryAgents || isBy(answers.findLast(({ start }) => start <= place)?.by, personaId);
  const earlier: UpkeepMessage[] = [];
  let room = EARLIER_CHARS;
  for (const [place, message] of [...page.messages.entries()].toReversed()) {
    const content = isOwn(place) ? textOf(message) : '';
    if (message.id === passedOver || content.length > room) break;
    if (content) earlier.unshift({ message, content, alreadyRead: true });
    room -= content.length;
  }
  return earlier;
}

const isSaid = (piece: Piece): piece is SaidPiece => piece.content !== '';

/** What is unread of a chat, as much of it as one run reads. Undefined when there is no such chat. */
export async function readUpkeepPart(
  conversationId: string, { from = {}, failed, passOver = 0 }: UpkeepProgress = {}, personaId?: string,
): Promise<UpkeepPart | undefined> {
  const passed: SaidPiece[] = [];
  let taken: Piece[] = [];
  let room = PART_CHARS;
  const pieces = passOver ? unreadPieces(conversationId, from, SMALLEST_CHARS, personaId)
    : unreadPieces(conversationId, from, PART_CHARS, personaId, failed);
  for await (const piece of pieces) {
    if (isSaid(piece) && passed.length < passOver) { passed.push(piece); continue; }
    if (piece.content.length > room) break;
    taken.push(piece);
    room -= piece.content.length;
    if (passOver && isSaid(piece)) break;
  }
  if (taken.length === 0) return undefined;

  let said = taken.filter(isSaid);
  if (passOver && said.length === 0) return readUpkeepPart(conversationId, { from, failed }, personaId);
  if (failed && said.length === 0) return readUpkeepPart(conversationId, { from }, personaId);
  const smallest = passOver > 0 || (failed !== undefined && said.length === 1 && said[0].content.length <= SMALLEST_CHARS);
  if (failed && !smallest) {
    taken = firstHalf(taken, said);
    said = taken.filter(isSaid);
  }
  const { through, done, of } = taken.at(-1)!;
  const messages: UpkeepMessage[] = said.map(({ message, content }) => ({ message, content }));
  if (messages.length && from.messageId && !from.begun && !failed) {
    messages.unshift(...await earlierMessages(conversationId, messages[0].message.id, from.passedOver, personaId));
  }
  return {
    messages,
    reading: {
      conversationId, done, of,
      through: passed.length ? { ...through, passedOver: passed.at(-1)!.message.id } : through,
      ...(smallest ? { smallest } : {}),
      ...(passed.length ? { passedOver: passed[0].done + (passed[0].through.begun ? 1 : 0) } : {}),
    },
  };
}

type Reader = PersonaFlowDispatchRecord & { maintenancePlan: { read: MemoryUpkeepReading } };
const isReader = (record: PersonaFlowDispatchRecord): record is Reader => record.maintenancePlan?.read !== undefined;
const isFinished = ({ state }: PersonaFlowDispatchRecord) => state === 'completed' || state === 'error' || state === 'cancelled';
const byEnd = (left: PersonaFlowDispatchRecord, right: PersonaFlowDispatchRecord) => (left.completedAt ?? 0) - (right.completedAt ?? 0);
const compareReach = (left: MemoryUpkeepReading, right: MemoryUpkeepReading) =>
  left.done - right.done || (left.through.begun?.chars ?? 0) - (right.through.begun?.chars ?? 0);
export const conversationOfDispatch = ({ outcome, flowInput }: PersonaFlowDispatchRecord): string | undefined =>
  outcome?.conversationId ?? flowInput?.conversationId;

/**
 * How far upkeep is with one chat, and the last finished work in it, from the agent's records alone.
 * Only a completed run moves the place. After a failed one the next part is half as long, until one
 * small part is left; it counts as unreadable only when the AI can read what comes after it.
 */
export function upkeepOfConversation(conversationId: string, dispatches: readonly PersonaFlowDispatchRecord[]) {
  const works = dispatches.filter((record) => record.admission.kind !== 'maintenance'
    && record.state === 'completed' && record.activityId && conversationOfDispatch(record) === conversationId);
  const workByActivity = new Map(works.map((record) => [record.activityId, record]));
  const runs = dispatches.filter((record) => record.admission.kind === 'maintenance'
    && workByActivity.has(record.admission.source.sourceId));
  const ended = runs.filter(({ state }) => state === 'completed' || state === 'error').toSorted(byEnd);
  const lastRead = ended.findLastIndex(({ state }) => state === 'completed');
  const last: PersonaFlowDispatchRecord | undefined = ended[lastRead];
  const reached = last?.maintenancePlan?.read;
  const failedSince = ended.slice(lastRead + 1).filter(isReader);
  const lastPassedOver = ended.findLastIndex(({ state, maintenancePlan }) => state === 'completed' && maintenancePlan?.read?.passedOver);
  const failed = ended.slice(lastPassedOver + 1).filter(isReader)
    .filter(({ state, maintenancePlan: { read } }) => state === 'error' && (!reached || compareReach(read, reached) > 0))
    .map(({ maintenancePlan: { read } }) => read)
    .toSorted(compareReach).at(0);
  const lastFailure = failedSince.at(-1);
  const { smallest, passedOver } = lastFailure?.maintenancePlan.read ?? {};
  const progress: UpkeepProgress = {
    /** Upkeep of FLUJO 3.51.4 or older read the end of the chat each time and did not say how far. */
    from: last && (reached ? reached.through : { timestamp: workByActivity.get(last.admission.source.sourceId)?.completedAt }),
    failed: failed?.through,
    passOver: smallest && !passedOver
      ? 2 ** failedSince.filter(({ maintenancePlan }) => maintenancePlan.read.passedOver).length : 0,
  };
  return {
    underWay: runs.some((record) => !isFinished(record)),
    progress,
    lastFailure,
    /** Each failure doubles the pause, so an AI that is away is asked again without end and without haste. */
    tryAgainAt: lastFailure ? lastFailure.completedAt! + FIRST_PAUSE_MS * 2 ** (failedSince.length - 1) : 0,
    newestWork: works.toSorted(byEnd).at(-1),
  };
}
