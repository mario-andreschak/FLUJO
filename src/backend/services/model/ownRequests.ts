// An AI whose address leads back to this FLUJO: what such a request says about the work it comes from.
import { AsyncLocalStorage } from 'node:async_hooks';
import { callsGoInACircle } from '@/backend/execution/flow/flowCallChain';
import { PASS_HEADER, passOfThisWork } from '@/backend/execution/flow/runBarrier';
import { isOwnAddress } from '@/backend/services/fleet/localOrigin';

/** The names this FLUJO was asked for, one inside the other, until it came to this request. */
export const ASKED_BEFORE_HEADER = 'x-flujo-asked-before';

interface Asked {
  before: readonly string[];
  /** What this request asks for. Work that goes on after it in the same place replaces it. */
  now?: string;
}

const host = globalThis as typeof globalThis & { __flujoAsked?: AsyncLocalStorage<Asked> };
const asked = host.__flujoAsked ??= new AsyncLocalStorage();
const namesOf = ({ before, now }: Asked): readonly string[] => (now === undefined ? before : [...before, now]);

export function headersToOwnAddress(address: string | null | undefined): Record<string, string> | undefined {
  if (!isOwnAddress(address ?? undefined)) return undefined;
  const pass = passOfThisWork();
  const names = namesOf(asked.getStore() ?? { before: [] });
  return {
    ...(pass ? { [PASS_HEADER]: pass } : {}),
    ...(names.length ? { [ASKED_BEFORE_HEADER]: names.map(encodeURIComponent).join(',') } : {}),
  };
}

export function runAskedBefore<T>(header: string | null, work: () => T): T {
  if (!header) return work();
  return asked.run({ before: header.split(',').flatMap((name) => { try { return decodeURIComponent(name); } catch { return []; } }) }, work);
}

/** Does the work for the AI or agent that is asked for, unless they ask each other in a circle. */
export function runAskedFor<T>(name: string, work: () => T): T | undefined {
  const request = { before: asked.getStore()?.before ?? [], now: name };
  return callsGoInACircle(namesOf(request)) ? undefined : asked.run(request, work);
}

export const ASKS_ITSELF = {
  code: 'asks_itself',
  message: 'This AI asks itself: its address leads back to this FLUJO, which asks the same AI again. Give the AI another address, or use another AI.',
} as const;
