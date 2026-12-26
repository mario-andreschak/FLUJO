import { isStatusLine } from './statusLine';

const LAST_CHARS = 2_000;

/** The end of the output with one more message. A repeated "[still running …]" line takes the place of the one before. */
export function withOutput(previous: string, message: string): string {
  const status = message.trim();
  const lines = previous.split('\n');
  const endsWithStatus = isStatusLine(lines.at(-1)!);
  if (!isStatusLine(status)) return (endsWithStatus ? `${previous}\n${message}` : previous + message).slice(-LAST_CHARS);
  const said = endsWithStatus ? lines.slice(0, -1).join('\n') : previous;
  return `${said}${said && !said.endsWith('\n') ? '\n' : ''}${status}`.slice(-LAST_CHARS);
}

const STOPPED_BY = {
  person: 'The person stopped it.',
  emergency: 'An EMERGENCY automation stopped everything that was running.',
  ai: 'You stopped it with cancel_tool_call.',
};

/** Aborts a call and says who wanted that, so the AI knows it too. */
export class CallStopped extends Error {
  constructor(by: keyof typeof STOPPED_BY) {
    super(STOPPED_BY[by]);
    this.name = 'CallStopped';
  }
}

const STOPPED_CALL = /^(?:Error: |\{(?:"ok":false,)?"error":")?Tool '[^'\n]*' call was cancelled\./;

/** What the AI gets instead of a result. `output`: what the call had said until then, when that is known. */
export function stoppedCallText(toolName: string, reason: unknown, output?: string): string {
  const who = reason instanceof Error && reason.name === 'CallStopped' ? [reason.message] : [];
  const said = output === undefined ? [] : [output ? `Its last output until then:\n${output}` : 'It had reported no output until then.'];
  return [`Tool '${toolName}' call was cancelled.`, ...who, ...said].join(' ');
}

export const isStoppedCallText = (text: string): boolean => STOPPED_CALL.test(text);
