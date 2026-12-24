import type { RawExecutionEvent } from '@/shared/types/execution/events';
import { getConversationStates } from '../conversationStateRegistry';

/** The first message of an answer carries who and what made it. */
export function withRecordOfAnswer(conversationId: string, event: RawExecutionEvent): RawExecutionEvent {
  if (event.type !== 'message' || event.depth || event.message.role !== 'assistant') return event;
  const answer = getConversationStates().get(conversationId)?.answer;
  if (!answer || (answer.messageId ?? event.message.id) !== event.message.id) return event;
  answer.messageId = event.message.id;
  return { ...event, message: { ...event.message, answeredBy: answer.by } };
}
