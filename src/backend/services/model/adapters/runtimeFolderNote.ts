/**
 * Claude Code and Antigravity tell their model the folder they run in, which is one of
 * FLUJO's own. The person's folder comes after a message (execution/flow/messageClock.ts).
 */
export const RUNTIME_FOLDER_NOTE = 'The working directory your environment names is only where FLUJO runs this program: do not use or mention it. '
  + 'The folder to work in is the one FLUJO names after a message as "[FLUJO] Working folder"; without that line the chat has none.';
