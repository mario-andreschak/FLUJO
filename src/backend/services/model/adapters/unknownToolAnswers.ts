import { v4 as uuidv4 } from 'uuid';
import { OWN_TEXTS } from '@/shared/ownTexts';
import type { FlujoChatMessage } from '@/shared/types/chat';

/** Answers the calls of a finished turn that got no answer. Each answer goes right behind
 * its call, so the reply of the turn stays the last message. */
export function answerOpenToolCalls(
  transcript: FlujoChatMessage[],
  openCalls: Set<string>,
  onTranscriptMessage?: (message: FlujoChatMessage) => void,
): void {
  for (const callId of openCalls) {
    const asked = transcript.findIndex(message => message.role === 'assistant'
      && message.tool_calls?.some(call => call.id === callId));
    if (asked < 0) continue;
    const answer = { role: 'tool', tool_call_id: callId, content: OWN_TEXTS['tool-answer-unknown'], toolFailed: true,
      id: `m_${uuidv4()}`, timestamp: transcript[asked].timestamp } as FlujoChatMessage;
    transcript.splice(asked + 1, 0, answer);
    onTranscriptMessage?.(answer);
  }
  openCalls.clear();
}
