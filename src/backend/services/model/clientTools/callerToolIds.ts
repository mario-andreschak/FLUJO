import { createHash, randomBytes } from 'node:crypto';

/**
 * Ids FLUJO gives the calls it hands to whoever offered a tool. 128 random
 * bits: only the app that received a call can answer it, and its answer finds
 * the waiting run by this id alone.
 */
export const CALLER_TOOL_ID_PREFIX = 'call_flujo_';

const CALLER_TOOL_ID = /^call_flujo_[0-9a-f]{32}$/;

export function mintCallerToolId(): string {
  return `${CALLER_TOOL_ID_PREFIX}${randomBytes(16).toString('hex')}`;
}

/** A call of a run that a linked machine can ask after keeps its id when the run goes on after a restart. */
export function lastingCallerToolId(conversationId: string, toolCallId: string): string {
  return `${CALLER_TOOL_ID_PREFIX}${createHash('sha256').update(JSON.stringify([conversationId, toolCallId])).digest('hex').slice(0, 32)}`;
}

export function isCallerToolId(value: unknown): value is string {
  return typeof value === 'string' && CALLER_TOOL_ID.test(value);
}
