// An AI whose address leads back to this FLUJO: what the work behind such a request is.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { callsGoInACircle } from '@/backend/execution/flow/flowCallChain';
import { passOfThisWork, runWithPass } from '@/backend/execution/flow/runBarrier';
import { PROVIDER_PROFILES } from '@/shared/types/model/provider';

/**
 * A number for this one request. It says nothing about FLUJO or the work: only the FLUJO that is waiting for the answer
 * knows it. So a request that comes back to it is noticed over any name, proxy or mapped port.
 */
export const CALL_HEADER = 'x-client-request-id';

interface Asked {
  /** The names this FLUJO was asked for, one inside the other, until it came to this request. */
  before: readonly string[];
  /** What this request asks for. Work that goes on after it in the same place replaces it. */
  now?: string;
}

interface OwnCall {
  asked: Asked;
  pass?: string;
}

const host = globalThis as typeof globalThis & { __flujoAsked?: AsyncLocalStorage<Asked>; __flujoOwnCalls?: Map<string, OwnCall> };
const asked = host.__flujoAsked ??= new AsyncLocalStorage();
/** The requests to AIs that wait for the beginning of their answer. */
const ownCalls = host.__flujoOwnCalls ??= new Map();
const namesOf = ({ before, now }: Asked): readonly string[] => (now === undefined ? before : [...before, now]);

/** Services everybody uses never lead back here, so they get no number. */
const SERVICES = new Set(PROVIDER_PROFILES.flatMap(({ baseUrl }) => baseUrl.startsWith('https:') ? [new URL(baseUrl).host] : []));

/** Knows a request again that leads back to this FLUJO. */
export function knowingOwnCalls(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const { host: to } = new URL(input instanceof Request ? input.url : input);
    if (SERVICES.has(to)) return send(input, init);
    const id = randomUUID();
    const headers = new Headers(init?.headers);
    headers.set(CALL_HEADER, id);
    ownCalls.set(id, { asked: asked.getStore() ?? { before: [] }, pass: passOfThisWork() });
    try {
      return await send(input, { ...init, headers });
    } finally {
      ownCalls.delete(id);
    }
  };
}

/** Does the work of a request. One that comes from this FLUJO itself belongs to the work that sent it. */
export function runAsOwnCall<T>(id: string | null, work: () => T): T {
  const own = id === null ? undefined : ownCalls.get(id);
  return own ? runWithPass(own.pass, () => asked.run({ before: namesOf(own.asked) }, work)) : work();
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
