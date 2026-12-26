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

/** How far the clocks of a time zone are ahead of UTC then, in minutes. */
function offsetIn(timeZone: string, date: Date): number {
  const [, sign, hours = '0', minutes = '0'] = /GMT(?:([+-])(\d{2}):(\d{2}))?/.exec(
    new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' }).format(date)) ?? [];
  return (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
}

/** `[FLUJO] Sent Thu 2026-12-11 14:03 (UTC-06:00)`, on the clock of who wrote it, or on that of this computer. */
export function clockLine(date: Date = new Date(Date.now()), timeZone?: string): string {
  const offset = timeZone ? offsetIn(timeZone, date) : -date.getTimezoneOffset();
  const there = new Date(date.getTime() + offset * 60_000);
  const sign = offset < 0 ? '-' : '+';
  const zone = `UTC${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  return `[FLUJO] Sent ${WEEKDAYS[there.getUTCDay()]} ${there.getUTCFullYear()}-${pad(there.getUTCMonth() + 1)}-${pad(there.getUTCDate())} `
    + `${pad(there.getUTCHours())}:${pad(there.getUTCMinutes())} (${zone})`;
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
  const ids = new Set(incoming.map((message) => message.id));
  const known = new Map(previous.filter((message) => ids.has(message.id)).map((message) => [message.id, message.clock]));
  let newest = -1;
  for (let index = 0; index < incoming.length; index++) {
    const message = incoming[index];
    const { clock: suppliedClock, ...fields } = message;
    const kept = message.id ? known.get(message.id) : undefined;
    const next = isClockLine(kept) ? { ...fields, clock: kept } : isClockLine(suppliedClock) ? message : fields as FlujoChatMessage;
    incoming[index] = next;
    if (next.role === 'user' && !known.has(next.id)) newest = index;
  }
  if (newest >= 0 && !incoming[newest].clock) {
    incoming[newest] = {
      ...incoming[newest],
      clock: clockLine(now, incoming[newest].timeZone),
      ...(previous.findLast((message) => message.role === 'assistant')?.cutOff === 'length'
        ? { afterCutOff: true as const } : {}),
    };
  }
  return incoming;
}

const FOLDER_LINE = '[FLUJO] Working folder: ';

/**
 * Writes the chat's folder on the message sent now: the last one, when nothing answered it
 * yet. The others keep the folder `previous` has for them, like their time.
 */
export function stampWorkingFolder(
  messages: FlujoChatMessage[],
  previous: readonly FlujoChatMessage[],
  folder: string | undefined,
): FlujoChatMessage[] {
  const last = messages.length - 1;
  const changed = messages.findIndex((message, index) => message !== previous[index]);
  const unchanged = changed < 0 ? last : changed;
  const told = new Map(previous.slice(unchanged).map((message) => [message.id, message.workingFolder]));
  const lost = folder === undefined && previous.some((message) => message.workingFolder) ? '' : undefined;
  for (let index = Math.max(0, unchanged); index <= last; index++) {
    const { workingFolder, ...message } = messages[index];
    const saved = told.get(message.id);
    const now = index === last && message.role === 'user' ? folder ?? lost ?? saved : saved;
    if (now !== workingFolder) {
      messages[index] = { ...message, ...(now === undefined ? {} : { workingFolder: now }) } as FlujoChatMessage;
    }
  }
  return messages;
}

/** For an outside agent, which gets none of this computer's tools. */
export function withoutWorkingFolder(messages: readonly FlujoChatMessage[]): FlujoChatMessage[] {
  return messages.map((message) => ({ ...message, workingFolder: undefined }));
}

const FOLDER_THERE_LINE = '[FLUJO] The person chats from ';

/** For an AI on another machine: the folder is on this one, where only the tools of this one reach it. */
export function withFolderOnMachine(messages: readonly FlujoChatMessage[], machine: string): FlujoChatMessage[] {
  return messages.map(({ workingFolder, ...message }) => (workingFolder === undefined ? message : {
    ...message,
    folderThere: `${FOLDER_THERE_LINE}${machine}. ${workingFolder
      ? `This chat works there in the folder ${workingFolder}. Only tools that run on ${machine} reach it.`
      : 'This chat works in no folder there now.'}`,
  }));
}

export const isFolderLine = (line: string): boolean => line.startsWith(FOLDER_LINE);
export const isFolderThereLine = (line: string): boolean => line.startsWith(FOLDER_THERE_LINE);

/** Sent before the time line of the message that follows a cut-off reply. */
export const AFTER_CUT_OFF_LINE = '[FLUJO] Your previous reply reached its output limit and was cut off. '
  + 'If it was writing a tool call, that call did not run.';

/** A message that arrives while a run is working (a correction, an event) gets its line when it arrives. */
export function stampArrival(message: FlujoChatMessage, now: Date = new Date(Date.now())): FlujoChatMessage {
  return message.role === 'user' && !isClockLine(message.clock)
    ? { ...message, clock: clockLine(now, message.timeZone) }
    : message;
}

/**
 * A user message's content as the model gets it: its own text, then FLUJO's lines. Where several took part in a
 * meeting, each of their messages says whose it is.
 */
export function withFlujoLines(
  said: OpenAI.ChatCompletionUserMessageParam['content'],
  { clock, afterCutOff, workingFolder, folderThere, agentMessage }: Pick<FlujoChatMessage, 'clock' | 'afterCutOff' | 'workingFolder' | 'folderThere' | 'agentMessage'>,
): OpenAI.ChatCompletionUserMessageParam['content'] {
  const content = agentMessage?.kind === 'voice' && typeof said === 'string' ? `[${agentMessage.senderName} in the meeting]\n${said}` : said;
  const lines = [
    afterCutOff ? AFTER_CUT_OFF_LINE : undefined,
    isClockLine(clock) ? clock : undefined,
    folderThere,
    workingFolder === undefined ? undefined : `${FOLDER_LINE}${workingFolder || 'none'}`,
  ].filter(Boolean).join('\n');
  if (!lines) return content;
  if (typeof content === 'string') return content ? `${content}\n\n${lines}` : lines;
  return [...content, { type: 'text', text: lines }];
}

const FLUJO_LINES_AT_END = /(?:^|\n\n)((?:\[FLUJO\] [^\n]*\n)*\[FLUJO\] [^\n]*)$/;

/** A message as another FLUJO sent it, with the lines that FLUJO wrote below it in fields of their own again. */
export function withLinesInFields(message: OpenAI.ChatCompletionUserMessageParam): OpenAI.ChatCompletionUserMessageParam & Pick<FlujoChatMessage, 'clock' | 'afterCutOff' | 'folderThere'> {
  const { content } = message;
  const last = typeof content === 'string' ? undefined : content.at(-1);
  const text = typeof content === 'string' ? content : last?.type === 'text' ? last.text : '';
  const found = FLUJO_LINES_AT_END.exec(text);
  const lines = found?.[1].split('\n') ?? [];
  if (!found || !lines.every((line) => isClockLine(line) || isFolderThereLine(line) || line === AFTER_CUT_OFF_LINE)) return message;
  const clock = lines.find(isClockLine);
  const folderThere = lines.find(isFolderThereLine);
  const said = text.slice(0, found.index);
  return {
    ...message,
    content: typeof content === 'string' ? said : [...content.slice(0, -1), ...(said ? [{ type: 'text' as const, text: said }] : [])],
    ...(clock ? { clock } : {}),
    ...(folderThere ? { folderThere } : {}),
    ...(lines.includes(AFTER_CUT_OFF_LINE) ? { afterCutOff: true as const } : {}),
  };
}

/** The time and folder of the newest user message that has them: an isolated step's brief was sent then. */
export function latestFlujoLines(messages: readonly FlujoChatMessage[]): Pick<FlujoChatMessage, 'clock' | 'workingFolder' | 'folderThere'> {
  const newest = messages.findLast((message) => message.role === 'user' && isClockLine(message.clock));
  return { clock: newest?.clock, workingFolder: newest?.workingFolder, folderThere: newest?.folderThere };
}
