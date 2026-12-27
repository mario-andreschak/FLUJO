/** Tells an AI that these words are what its helper came to, and not its own. `helper`: how the note calls it. */
export const asResultOfHelper = (helper: string, result: string): string => result.trim()
  ? `[↩ Returned result from ${helper} — this is a FINISHED sub-task result handed back to you, not your own message. Use it to continue your task; do not wait for further output from it.]\n\n${result}`
  : `[↩ ${helper} finished and returned control to you with no output. Continue your task; do not wait for further output from it.]`;

/** The same words for a person, or for whoever asked the agent. */
export const withoutHelperNotes = (text: string): string => (
  text.includes('[↩ ') ? text.replace(/^\[↩ [^\n]*\](?:\n\n|$)/gm, '') : text
).trimStart();
