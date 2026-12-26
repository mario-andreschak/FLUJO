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
import { AFTER_CUT_OFF_LINE, CLOCK_LINE, FOLDER_LINE, OWN_LINES, withoutOwnLines } from '@/utils/shared/ownLines';

export { AFTER_CUT_OFF_LINE };

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

/**
 * Writes the chat's folder on the message sent now: the last one, when nothing answered it
 * yet. The others keep the folder `previous` has for them, like their time.
 */
export function stampWorkingFolder(
  messages: FlujoChatMessage[],
  previous: readonly FlujoChatMessage[],
  folder: string | undefined,
): FlujoChatMessage[] {
  const told = new Map(previous.map((message) => [message.id, message.workingFolder]));
  const last = messages.length - 1;
  const lost = folder === undefined && previous.some((message) => message.workingFolder) ? '' : undefined;
  for (let index = 0; index <= last; index++) {
    const { workingFolder, ...message } = messages[index];
    const saved = told.get(message.id);
    const now = index === last && message.role === 'user' ? folder ?? lost ?? saved : saved;
    if (now !== workingFolder) {
      messages[index] = { ...message, ...(now === undefined ? {} : { workingFolder: now }) } as FlujoChatMessage;
    }
  }
  return messages;
}

/** For a model that works on another computer, where this computer's folder does not exist. */
export function withoutWorkingFolder(messages: readonly FlujoChatMessage[]): FlujoChatMessage[] {
  return messages.map((message) => ({ ...message, workingFolder: undefined }));
}

export const isFolderLine = (line: string): boolean => line.startsWith(FOLDER_LINE);

/** A message that arrives while a run is working (a correction, an event) gets its line when it arrives. */
export function stampArrival(message: FlujoChatMessage, now: Date = new Date(Date.now())): FlujoChatMessage {
  return message.role === 'user' && !isClockLine(message.clock)
    ? { ...message, clock: clockLine(now) }
    : message;
}

/**
 * A user message's content as the model gets it: its own text, then FLUJO's lines. Where several took part in a
 * meeting, each of their messages says whose it is.
 */
export function withFlujoLines(
  said: OpenAI.ChatCompletionUserMessageParam['content'],
  { clock, afterCutOff, workingFolder, agentMessage }: Pick<FlujoChatMessage, 'clock' | 'afterCutOff' | 'workingFolder' | 'agentMessage'>,
): OpenAI.ChatCompletionUserMessageParam['content'] {
  const content = agentMessage?.kind === 'voice' && typeof said === 'string' ? `[${agentMessage.senderName} in the meeting]\n${said}` : said;
  const lines = [
    afterCutOff ? AFTER_CUT_OFF_LINE : undefined,
    isClockLine(clock) ? clock : undefined,
    workingFolder === undefined ? undefined : `${FOLDER_LINE}${workingFolder || 'none'}`,
  ].filter(Boolean).join('\n');
  if (!lines) return content;
  if (typeof content === 'string') return content ? `${content}\n\n${lines}` : lines;
  return [...content, { type: 'text', text: lines }];
}

/**
 * A message another FLUJO sent has that FLUJO's lines in its text. They go where this FLUJO keeps its own, so the AI
 * reads the same and nobody else does. The folder is one of the other computer and is not kept.
 */
export function withLinesApart<Message extends Pick<FlujoChatMessage, 'role' | 'content' | 'clock' | 'afterCutOff'>>(message: Message): Message {
  if (message.role !== 'user') return message;
  const { content } = message;
  const text = typeof content === 'string' ? content : content?.at(-1);
  const end = typeof text === 'string' ? text : text?.type === 'text' ? text.text : '';
  const lines = OWN_LINES.exec(end)?.[0].trim().split('\n');
  if (!lines) return message;
  const said = withoutOwnLines(end);
  return {
    ...message,
    content: typeof content === 'string' ? said : [...content!.slice(0, -1), ...(said ? [{ type: 'text', text: said }] : [])],
    clock: message.clock ?? lines.find(isClockLine),
    ...(lines.includes(AFTER_CUT_OFF_LINE) ? { afterCutOff: true } : {}),
  };
}

/** The time and folder of the newest user message that has them: an isolated step's brief was sent then. */
export function latestFlujoLines(messages: readonly FlujoChatMessage[]): Pick<FlujoChatMessage, 'clock' | 'workingFolder'> {
  const newest = messages.findLast((message) => message.role === 'user' && isClockLine(message.clock));
  return { clock: newest?.clock, workingFolder: newest?.workingFolder };
}
