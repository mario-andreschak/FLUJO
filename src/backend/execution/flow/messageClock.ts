/**
 * The time a message arrived, told to the model (#1701).
 *
 * The system prompt is frozen per conversation and step so the provider's prompt
 * cache keeps repeats cheap (#249), so a changing value such as the time can never
 * go there. Instead FLUJO writes one line when a new message enters the
 * conversation, saves it on the message, and sends it after the message's own
 * text on every request: the same bytes each time, so the history stays
 * append-only. Older messages without a line are sent as they always were.
 */
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CLOCK_LINE = /^\[FLUJO\] Sent (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(UTC[+-]\d{2}:\d{2}\)$/;

const pad = (value: number) => String(value).padStart(2, '0');

/** `[FLUJO] Sent Thu 2026-12-11 14:03 (UTC-06:00)`, in this computer's time zone. */
export function clockLine(date: Date = new Date(Date.now())): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const zone = `UTC${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  return `[FLUJO] Sent ${WEEKDAYS[date.getDay()]} ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())} (${zone})`;
}

export const isClockLine = (value: unknown): value is string => typeof value === 'string' && CLOCK_LINE.test(value);

/**
 * Keeps the lines saved earlier (a client may send history without them) and writes
 * one on the newest user message this turn brings. Only that one: messages a caller
 * resends as history were not sent now, and a wrong time is worse than none.
 */
export function stampTurnClock(
  incoming: FlujoChatMessage[],
  previous: readonly FlujoChatMessage[],
  now: Date = new Date(Date.now()),
): FlujoChatMessage[] {
  const saved = new Map(previous.filter((message) => message.id && isClockLine(message.clock)).map((message) => [message.id, message.clock]));
  const known = new Set(previous.map((message) => message.id));
  let newest = -1;
  for (let index = 0; index < incoming.length; index++) {
    const message = incoming[index];
    const { clock: suppliedClock, ...fields } = message;
    const kept = message.id ? saved.get(message.id) : undefined;
    const next = kept ? { ...fields, clock: kept } : isClockLine(suppliedClock) ? message : fields as FlujoChatMessage;
    incoming[index] = next;
    if (next.role === 'user' && !known.has(next.id)) newest = index;
  }
  if (newest >= 0 && !incoming[newest].clock) {
    incoming[newest] = {
      ...incoming[newest],
      clock: clockLine(now),
      ...(previous.findLast((message) => message.role === 'assistant')?.cutOff === 'length'
        ? { afterCutOff: true as const } : {}),
    };
  }
  return incoming;
}

/** Sent before the time line of the message that follows a cut-off reply. */
export const AFTER_CUT_OFF_LINE = '[FLUJO] Your previous reply reached its output limit and was cut off. '
  + 'If it was writing a tool call, that call did not run.';

/** A message that arrives while a run is working (a correction, an event) gets its line when it arrives. */
export function stampArrival(message: FlujoChatMessage, now: Date = new Date(Date.now())): FlujoChatMessage {
  return message.role === 'user' && !isClockLine(message.clock)
    ? { ...message, clock: clockLine(now) }
    : message;
}

/** A user message's content as the model gets it: its own text, then FLUJO's lines. */
export function withClock(
  content: OpenAI.ChatCompletionUserMessageParam['content'],
  clock: string | undefined,
  afterCutOff?: boolean,
): OpenAI.ChatCompletionUserMessageParam['content'] {
  const lines = [afterCutOff ? AFTER_CUT_OFF_LINE : undefined, isClockLine(clock) ? clock : undefined].filter(Boolean).join('\n');
  if (!lines) return content;
  if (typeof content === 'string') return content ? `${content}\n\n${lines}` : lines;
  return [...content, { type: 'text', text: lines }];
}

/** The line of the newest user message that has one: an isolated step's brief was sent then. */
export function latestClock(messages: readonly FlujoChatMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'user' && isClockLine(message.clock)) return message.clock;
  }
  return undefined;
}
