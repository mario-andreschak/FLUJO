import type { FlujoChatMessage } from '@/shared/types/chat';
import { saysSomething } from './messageContent';
import { answersOf, canFold, stepsOf } from './turns';
import type { TalkTurn } from './types';

/** The messages of a turn that are to be seen without opening its work. */
export function shownMessages(turn: TalkTurn): FlujoChatMessage[] {
  const answers = answersOf(turn.parts);
  const isShown = turn.live || stepsOf(turn).length === 0;
  return [
    ...(turn.request ? [turn.request] : []),
    ...turn.parts.flatMap(part => part.kind === 'text' && (isShown || answers.has(part.id) || !canFold(part))
      ? [part.message]
      : []),
  ];
}

/** The first message that came after the person was here last time: null when there is none, undefined when nobody can say. */
export function firstNewMessage(turns: readonly TalkTurn[], seenId: string): string | null | undefined {
  const order = orderOf(turns);
  const seenAt = order.get(seenId);
  if (seenAt === undefined) return undefined;
  return turns.flatMap(shownMessages).find(({ id }) => order.get(id)! > seenAt)?.id ?? null;
}

export function orderOf(turns: readonly TalkTurn[]): ReadonlyMap<string, number> {
  return new Map(turns.flatMap(turn => turn.messages).map((message, index) => [message.id, index]));
}

/**
 * How many messages of others came after this one, with the one being written. Undefined when messages are missing
 * in between: then nobody can say.
 */
export function newMessagesAfter(
  turns: readonly TalkTurn[], messageId: string, open: FlujoChatMessage | undefined,
): number | undefined {
  if (messageId === open?.id) return 0;
  const order = orderOf(turns);
  const from = order.get(messageId);
  const at = turns.findIndex(turn => turn.messages.some(message => message.id === messageId));
  if (from === undefined || !turns.at(-1)!.hasEnd || turns.slice(at + 1).some(turn => turn.afterGap)) return undefined;
  const isNew = (message: FlujoChatMessage) =>
    order.get(message.id)! > from && (message.role === 'assistant' || message.agentMessage !== undefined);
  return turns.slice(at).flatMap(shownMessages).filter(isNew).length
    + (open && !order.has(open.id) && saysSomething(open) ? 1 : 0);
}
