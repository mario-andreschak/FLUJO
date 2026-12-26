import type { RawExecutionEvent } from '@/shared/types/execution/events';
import { chatRunOf } from '../chatWork';
import { getConversationStates } from '../conversationStateRegistry';

/** A message of an AI that stood in for another one says so. */
function withStandIn(conversationId: string, event: RawExecutionEvent): RawExecutionEvent {
  if (event.type !== 'message' || event.message.role !== 'assistant') return event;
  const at = chatRunOf(conversationId)?.at;
  if (!at?.ai || !at.insteadOf || at.step !== event.message.processNodeId) return event;
  return { ...event, message: { ...event.message, standIn: { name: at.ai, insteadOf: at.insteadOf } } };
}

/** The first message of an answer carries who and what made it, and the run says it while that message is written. */
export function withRecordOfAnswer(conversationId: string, raw: RawExecutionEvent): RawExecutionEvent {
  if (raw.depth || (raw.type !== 'run:start' && raw.type !== 'message')) return raw;
  const event = withStandIn(conversationId, raw);
  const answer = getConversationStates().get(conversationId)?.answer;
  if (!answer) return event;
  if (event.type === 'run:start') return { ...event, answeredBy: answer.by };
  if (event.type !== 'message' || event.message.role !== 'assistant' || (answer.messageId ?? event.message.id) !== event.message.id) return event;
  answer.messageId = event.message.id;
  return { ...event, message: { ...event.message, answeredBy: answer.by } };
}
