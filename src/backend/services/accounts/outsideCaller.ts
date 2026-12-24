import { AsyncLocalStorage } from 'node:async_hooks';
import { assertLocalRequest } from '@/utils/http/localRequest';

/**
 * Whether the current work began with a request that did not come from this computer: over the network, through a
 * proxy or from a linked machine. The mark only takes power away; work FLUJO starts by itself carries none.
 */
const host = globalThis as typeof globalThis & { __flujoOutsideCaller?: AsyncLocalStorage<boolean> };
const callers = (): AsyncLocalStorage<boolean> => (host.__flujoOutsideCaller ??= new AsyncLocalStorage<boolean>());

export function runForCallerOf<T>(request: Request, linked: boolean, work: () => T): T {
  return callers().run(linked || assertLocalRequest(request, { strictLoopback: true }) !== null, work);
}

export function calledFromOutside(): boolean {
  return callers().getStore() === true;
}
