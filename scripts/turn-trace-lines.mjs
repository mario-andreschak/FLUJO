/**
 * FLUJO appends its turn trace (FLUJO_TURN_TRACE_FILE, src/backend/execution/flow/turnTrace.ts) one JSON line at a
 * time while scripts read it. Only lines that already end in a line break are finished; the line FLUJO is still
 * writing is left for the next read.
 */
export const finishedLines = (text) => text.slice(0, text.lastIndexOf('\n') + 1).split(/\r?\n/).filter(Boolean);
