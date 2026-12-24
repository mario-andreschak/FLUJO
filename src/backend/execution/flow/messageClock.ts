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
): void {
  const saved = new Map(previous.filter((message) => message.id && isClockLine(message.clock)).map((message) => [message.id, message.clock]));
  const known = new Set(previous.map((message) => message.id));
  let newest: FlujoChatMessage | undefined;
  for (const message of incoming) {
    if (!isClockLine(message.clock)) delete message.clock;
    const kept = message.id ? saved.get(message.id) : undefined;
    if (kept) message.clock = kept;
    if (message.role === 'user' && !known.has(message.id)) newest = message;
  }
  if (newest && !newest.clock) {
    newest.clock = clockLine(now);
    if (previous.findLast((message) => message.role === 'assistant')?.cutOff === 'length') newest.afterCutOff = true;
  }
}

const FOLDER_LINE = '[FLUJO] Working folder: ';

/**
 * Writes the chat's folder on the message sent now: the last one, when nothing answered it
 * yet. The others keep the folder `previous` has for them, like their time.
 */
export function stampWorkingFolder(
  messages: readonly FlujoChatMessage[],
  previous: readonly FlujoChatMessage[],
  folder: string | undefined,
): void {
  const told = new Map(previous.map((message) => [message.id, message.workingFolder]));
  for (const message of messages) {
    const saved = told.get(message.id);
    if (saved === undefined) delete message.workingFolder;
    else message.workingFolder = saved;
  }
  const sentNow = messages.at(-1);
  if (sentNow?.role !== 'user') return;
  if (folder) sentNow.workingFolder = folder;
  else if (messages.some((message) => message.workingFolder)) sentNow.workingFolder = '';
}

export const isFolderLine = (line: string): boolean => line.startsWith(FOLDER_LINE);

/** Sent before the time line of the message that follows a cut-off reply. */
export const AFTER_CUT_OFF_LINE = '[FLUJO] Your previous reply reached its output limit and was cut off. '
  + 'If it was writing a tool call, that call did not run.';

/** A message that arrives while a run is working (a correction, an event) gets its line when it arrives. */
export function stampArrival(message: FlujoChatMessage, now: Date = new Date(Date.now())): FlujoChatMessage {
  if (message.role === 'user' && !isClockLine(message.clock)) message.clock = clockLine(now);
  return message;
}

/** A user message's content as the model gets it: its own text, then FLUJO's lines. */
export function withFlujoLines(
  content: OpenAI.ChatCompletionUserMessageParam['content'],
  { clock, afterCutOff, workingFolder }: Pick<FlujoChatMessage, 'clock' | 'afterCutOff' | 'workingFolder'>,
): OpenAI.ChatCompletionUserMessageParam['content'] {
  const lines = [
    afterCutOff ? AFTER_CUT_OFF_LINE : undefined,
    isClockLine(clock) ? clock : undefined,
    workingFolder === undefined ? undefined : `${FOLDER_LINE}${workingFolder || 'none'}`,
  ].filter(Boolean).join('\n');
  if (!lines) return content;
  if (typeof content === 'string') return content ? `${content}\n\n${lines}` : lines;
  return [...content, { type: 'text', text: lines }];
}

/** The time and folder of the newest user message that has them: an isolated step's brief was sent then. */
export function latestFlujoLines(messages: readonly FlujoChatMessage[]): Pick<FlujoChatMessage, 'clock' | 'workingFolder'> {
  const newest = messages.findLast((message) => message.role === 'user' && isClockLine(message.clock));
  return { clock: newest?.clock, workingFolder: newest?.workingFolder };
}
