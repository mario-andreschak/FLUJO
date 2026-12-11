/**
 * The step's real tool budget, shown when it starts to matter (#1701).
 *
 * In the last tenth of a step's tool rounds, that round's last tool result ends
 * with `[FLUJO] Tool round 232 of 255, 41 min since this request.` It is written
 * once onto the saved result, so earlier requests never change and the prompt
 * cache holds. It is never a message of its own: an isolated or latest-message
 * step keeps its in-flight tool work, so the notice travels with it, while a
 * separate message would cut that work off.
 */
import { DEFAULT_AGENTIC_MAX_TURNS } from '@/shared/types/model/model';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { SharedState } from './types';

/** The notice for `round` of `cap`, or nothing before the last tenth. */
export function toolRoundNotice(round: number, cap: number, requestAt?: number, now: number = Date.now()): string | undefined {
  if (!Number.isFinite(cap) || cap < 2 || round < 1) return undefined;
  if (round < cap - Math.max(1, Math.ceil(cap / 10))) return undefined;
  const minutes = typeof requestAt === 'number' && requestAt <= now ? `, ${Math.floor((now - requestAt) / 60_000)} min since this request` : '';
  return `[FLUJO] Tool round ${round} of ${cap}${minutes}.`;
}

/** Ends the last tool result of this round with the notice, when there is one. */
export function withToolRoundNotice(
  messages: FlujoChatMessage[],
  state: Pick<SharedState, 'currentNodeId' | 'turnBudgets' | 'lastUserMessageAt'>,
  roundsByStep: ReadonlyMap<string, number>,
  now: number = Date.now(),
): FlujoChatMessage[] {
  const step = state.currentNodeId;
  const notice = step
    ? toolRoundNotice(roundsByStep.get(step) ?? 0, state.turnBudgets?.[step] ?? DEFAULT_AGENTIC_MAX_TURNS, state.lastUserMessageAt, now)
    : undefined;
  const last = notice ? messages.findLastIndex((message) => message.role === 'tool') : -1;
  if (last < 0) return messages;
  const result = messages[last];
  const content = typeof result.content === 'string'
    ? `${result.content}\n\n${notice}`
    : [...(result.content ?? []), { type: 'text' as const, text: notice! }];
  return messages.map((message, index) => (index === last ? { ...message, content } as FlujoChatMessage : message));
}
