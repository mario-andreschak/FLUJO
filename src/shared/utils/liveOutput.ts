const LAST_CHARS = 8_000;

/** What a tool wrote so far, with what it writes now. A word without a line break is a line of its own, and what a program wrote over is gone. */
export function withLiveOutput(before: string, message: string): string {
  const isOwnLine = /[^\r\n]$/.test(before) && !message.includes('\n');
  return `${before}${isOwnLine ? '\n' : ''}${message}`.replace(/\r\n/g, '\n').replace(/[^\n]*\r(?=[^\n])/g, '').slice(-LAST_CHARS);
}
