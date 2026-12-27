import type { FlujoChatMessage } from '@/shared/types/chat';
import type { SeenMessage } from '@/shared/types/chatPage';
import { isOtherDay } from './days';
import { saysSomething } from './messageContent';
import { answersOf, canFold } from './turns';
import type { TalkTurn } from './types';

/** The messages of a turn that are to be seen without opening its work. */
export function shownMessages(turn: TalkTurn): FlujoChatMessage[] {
  const answers = answersOf(turn.parts);
  const isShown = turn.live || turn.stepCount === 0;
  return [
    ...(turn.request ? [turn.request] : []),
    ...turn.parts.flatMap(part => part.kind === 'text' && (isShown || answers.has(part.id) || !canFold(part))
      ? [part.message]
      : []),
  ];
}

/** Before which turns another day begins than the one of what stands above them. */
export function daysBetween(turns: readonly TalkTurn[]): boolean[] {
  return turns.map(({ startedAt }, index) => {
    const before = turns[index - 1];
    return !before || isOtherDay(shownMessages(before).at(-1)?.timestamp ?? before.startedAt, startedAt);
  });
}

/**
 * The first message that came after the one the person saw last: null when there is none, undefined when messages are
 * missing where it may stand.
 */
export function firstNewMessage(turns: readonly TalkTurn[], seen: SeenMessage): string | null | undefined {
  const order = orderOf(turns);
  const seenAt = order.get(seen.messageId);
  const isNew = ({ id, timestamp }: FlujoChatMessage) =>
    seenAt === undefined ? timestamp > seen.at : order.get(id)! > seenAt;
  const found = turns.findIndex(turn => shownMessages(turn).some(isNew));
  const wasIn = seenAt === undefined
    ? turns.findLastIndex(turn => turn.startedAt <= seen.at)
    : turns.findIndex(turn => turn.messages.some(message => message.id === seen.messageId));
  const upTo = found < 0 ? turns.length : found + 1;
  if (turns.slice(wasIn + 1, upTo).some(turn => turn.gapBefore) || (found < 0 && turns.at(-1)?.gapAfter)) return undefined;
  return found < 0 ? null : shownMessages(turns[found]).find(isNew)!.id;
}

export function orderOf(turns: readonly TalkTurn[]): ReadonlyMap<string, number> {
  return new Map(turns.flatMap(turn => turn.messages).map((message, index) => [message.id, index]));
}

/**
 * How many messages of others came after this one and after the time `since`, with the one being written. Undefined when messages are missing
 * in between: then nobody can say.
 */
export function newMessagesAfter(
  turns: readonly TalkTurn[], messageId: string, open: FlujoChatMessage | undefined, since = 0,
): number | undefined {
  if (messageId === open?.id) return 0;
  const order = orderOf(turns);
  const from = order.get(messageId);
  const at = turns.findIndex(turn => turn.messages.some(message => message.id === messageId));
  if (from === undefined || !turns.at(-1)!.hasEnd || turns.slice(at + 1).some(turn => turn.gapBefore)) return undefined;
  const isNew = (message: FlujoChatMessage) =>
    order.get(message.id)! > from && message.timestamp > since && (message.role === 'assistant' || message.agentMessage !== undefined);
  return turns.slice(at).flatMap(shownMessages).filter(isNew).length
    + (open && !order.has(open.id) && open.timestamp > since && saysSomething(open) ? 1 : 0);
}
