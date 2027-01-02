import { lineOf } from './lineOf';

const LAST_CHARS = 8_000;

/** What stands in each line after a program wrote over it. */
function withoutOverwritten(text: string): string {
  return text.replace(/\r\n/g, '\n').split('\n')
    .map(line => line.slice(line.lastIndexOf('\r', line.length - 2) + 1)).join('\n');
}

/** What a tool wrote so far, with what it writes now. A word without a line break is a line of its own, and what a program wrote over is gone. */
export function withLiveOutput(before: string, message: string): string {
  const isOwnLine = /[^\r\n]$/.test(before) && !/^\r|\n/.test(message);
  return withoutOverwritten(`${before}${isOwnLine ? '\n' : ''}${message.slice(-LAST_CHARS)}`).slice(-LAST_CHARS);
}

/** The newest line of what a tool writes, as long as one line can show it. */
export function newestLineOf(message = ''): string | undefined {
  return lineOf(withoutOverwritten(message.slice(-LAST_CHARS)).trimEnd().split('\n').at(-1));
}
