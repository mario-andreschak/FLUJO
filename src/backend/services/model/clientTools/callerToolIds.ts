import { randomBytes } from 'node:crypto';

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

export function isCallerToolId(value: unknown): value is string {
  return typeof value === 'string' && CALLER_TOOL_ID.test(value);
}
