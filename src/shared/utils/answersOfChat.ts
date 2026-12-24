import type { FlujoChatMessage } from '@/shared/types/chat';
import type { AnsweredBy } from '@/shared/types/chatPage';

export interface AnswerInChat {
  by: AnsweredBy;
  /** The first message it belongs to: what the person asked, else its own first message. It goes on until the next answer. */
  start: number;
}

/** Who gave which part of a talk. What stands before the first answer in here was written before FLUJO kept records. */
export function answersOfChat(messages: readonly FlujoChatMessage[]): AnswerInChat[] {
  return messages.flatMap(({ answeredBy }, index) => {
    if (!answeredBy) return [];
    let start = index;
    while (messages[start - 1]?.role === 'user') start--;
    return [{ by: answeredBy, start }];
  });
}
