import type { FlowRunInput } from '../runFlowContract';
import type { SharedState } from '../types';

/**
 * Whether a turn offers workflows beyond its step's own setting (#1706):
 * `/ultracode on` keeps them on for the chat, and the word "ultracode" in a
 * message a person typed turns them on for that message. Automation, API and
 * other apps' input never counts, nor FLUJO's own turns (goals, agent results).
 */

export const ULTRACODE_WORD = /\bultracode\b/i;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text ?? '') : '')).join(' ');
  return '';
}

/** The newest message a person typed in this run's input says "ultracode". */
export function typedUltracode(input: Pick<FlowRunInput, 'source' | 'flujo' | 'prompt' | 'messages'>, userTurn: boolean): boolean {
  if (!userTurn || input.source !== 'chat' || input.flujo === false) return false;
  const lastUser = [...(input.messages ?? [])].reverse().find((message) => message.role === 'user') as
    (Record<string, unknown> & { content?: unknown }) | undefined;
  if (lastUser) {
    if (lastUser.goalTurn || lastUser.agentMessage || lastUser.triggerEvent) return false;
    return ULTRACODE_WORD.test(textOf(lastUser.content));
  }
  return typeof input.prompt === 'string' && ULTRACODE_WORD.test(input.prompt);
}

export async function installUltracodeTurn(state: SharedState, input: FlowRunInput, userTurn: boolean): Promise<void> {
  if (userTurn) state.ultracodeTurn = typedUltracode(input, userTurn) || undefined;
  if (input.meetingParticipant?.ultracode === 'on' || state.meetingParticipant?.ultracode === 'on') {
    state.ultracodeChat = 'on';
    return;
  }
  if (!state.conversationId || state.ephemeral) return;
  try {
    const { loadChatUltracode } = await import('@/backend/services/ultracode/chatUltracode');
    state.ultracodeChat = (await loadChatUltracode(state.conversationId))?.mode === 'on' ? 'on' : undefined;
  } catch {
    // The chat setting is a convenience; the step's own setting still holds.
  }
}
