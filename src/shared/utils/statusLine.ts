/** What a tool only says so that others know it still works: "[command still running: 10s]". For the AI, not for a person. */
export const isStatusLine = (line: string): boolean => /^\[[^\n]*\]$/.test(line);
