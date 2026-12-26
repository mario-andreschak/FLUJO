import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';

export const AFTER_CUT_OFF_LINE = '[FLUJO] Your previous reply reached its output limit and was cut off. '
  + 'If it was writing a tool call, that call did not run.';
export const FOLDER_LINE = '[FLUJO] Working folder: ';
export const FOLDER_THERE_LINE = '[FLUJO] The person chats from ';

const clock = String.raw`\[FLUJO\] Sent (?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(UTC[+-]\d{2}:\d{2}\)`;
const literally = (text: string) => text.replace(/[.[\]]/g, String.raw`\$&`);
const line = `(?:${clock}|(?:${literally(FOLDER_LINE)}|${literally(FOLDER_THERE_LINE)})[^\\n]+|${literally(AFTER_CUT_OFF_LINE)})`;

const CLOCK_LINE = new RegExp(`^${clock}$`);

/** The lines FLUJO writes behind a message for the AI (messageClock.ts), as the end of the message's text. */
export const OWN_LINES = new RegExp(String.raw`(?:^|\n\n)${line}(?:\n${line})*\s*$`);

export const withoutOwnLines = (text: string): string => text.replace(OWN_LINES, '');

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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
