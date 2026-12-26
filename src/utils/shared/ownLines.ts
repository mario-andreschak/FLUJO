export const AFTER_CUT_OFF_LINE = '[FLUJO] Your previous reply reached its output limit and was cut off. '
  + 'If it was writing a tool call, that call did not run.';
export const FOLDER_LINE = '[FLUJO] Working folder: ';

const clock = String.raw`\[FLUJO\] Sent (?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(UTC[+-]\d{2}:\d{2}\)`;
const literally = (text: string) => text.replace(/[.[\]]/g, String.raw`\$&`);
const line = `(?:${clock}|${literally(FOLDER_LINE)}[^\\n]+|${literally(AFTER_CUT_OFF_LINE)})`;

export const CLOCK_LINE = new RegExp(`^${clock}$`);

/** The lines FLUJO writes behind a message for the AI (messageClock.ts), as the end of the message's text. */
export const OWN_LINES = new RegExp(String.raw`(?:^|\n\n)${line}(?:\n${line})*\s*$`);

export const withoutOwnLines = (text: string): string => text.replace(OWN_LINES, '');
