import { v4 as uuidv4 } from 'uuid';
import type { FlujoChatMessage } from '@/shared/types/chat';

/** What the AI and the person see for a tool call that nobody has an answer for. */
export const UNKNOWN_TOOL_ANSWER =
  'The result of this tool call is not known, because the turn ended before FLUJO had it. The call may already have taken effect. Check that before asking for it again.';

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
    const answer = { role: 'tool', tool_call_id: callId, content: UNKNOWN_TOOL_ANSWER, toolFailed: true,
      id: `m_${uuidv4()}`, timestamp: transcript[asked].timestamp } as FlujoChatMessage;
    transcript.splice(asked + 1, 0, answer);
    onTranscriptMessage?.(answer);
  }
  openCalls.clear();
}
