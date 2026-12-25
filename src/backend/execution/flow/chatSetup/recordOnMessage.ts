import type { RawExecutionEvent } from '@/shared/types/execution/events';
import { getConversationStates } from '../conversationStateRegistry';

/** The first message of an answer carries who and what made it, and the run says it while that message is written. */
export function withRecordOfAnswer(conversationId: string, event: RawExecutionEvent): RawExecutionEvent {
  if (event.depth || (event.type !== 'run:start' && event.type !== 'message')) return event;
  const answer = getConversationStates().get(conversationId)?.answer;
  if (!answer) return event;
  if (event.type === 'run:start') return { ...event, answeredBy: answer.by };
  if (event.message.role !== 'assistant' || (answer.messageId ?? event.message.id) !== event.message.id) return event;
  answer.messageId = event.message.id;
  return { ...event, message: { ...event.message, answeredBy: answer.by } };
}
