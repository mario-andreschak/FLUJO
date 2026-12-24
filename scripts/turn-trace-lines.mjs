import { readFile } from 'node:fs/promises';

/**
 * FLUJO appends its turn trace (FLUJO_TURN_TRACE_FILE, src/backend/execution/flow/turnTrace.ts) one JSON line at a
 * time while scripts read it. Only lines that already end in a line break are finished; the line FLUJO is still
 * writing is left for the next read.
 */
export const finishedLines = (text) => text.slice(0, text.lastIndexOf('\n') + 1).split(/\r?\n/).filter(Boolean);

/** The finished lines of a trace, with those in `<file>.1`, where FLUJO puts a full file. */
export async function readTraceLines(file) {
  const [before, current] = await Promise.all([`${file}.1`, file].map(name => readFile(name, 'utf8').catch(() => '')));
  return [...finishedLines(before), ...finishedLines(current)];
}
