import { AsyncLocalStorage } from 'node:async_hooks';
import { assertLocalRequest } from '@/utils/http/localRequest';

/**
 * How the current work began: with a request from another computer (over the network, through a proxy or from a
 * linked machine), and whether that caller is a stranger, so not somebody who signed in to this FLUJO. The marks
 * only take power away; work FLUJO starts by itself carries none.
 */
interface Caller {
  readonly isAway: () => boolean;
  readonly isStranger: () => boolean;
}
const host = globalThis as typeof globalThis & { __flujoOutsideCaller?: AsyncLocalStorage<Caller> };
const callers = () => (host.__flujoOutsideCaller ??= new AsyncLocalStorage<Caller>());

export function runForCallerOf<T>(request: Request, linked: boolean, work: () => T): T {
  const asTheyCalled = AsyncLocalStorage.snapshot();
  return callers().run({
    isAway: () => linked || assertLocalRequest(request, { strictLoopback: true, thisComputerOnly: true }) !== null,
    isStranger: () => linked || asTheyCalled(() => assertLocalRequest(request, { strictLoopback: true })) !== null,
  }, work);
}

/** A program or person this FLUJO does not know: not at this computer and not signed in. */
export function calledFromOutside(): boolean {
  return callers().getStore()?.isStranger() === true;
}

/** Whoever it is, they are not at this computer, so nothing may show them its screen. */
export function calledFromAnotherComputer(): boolean {
  return callers().getStore()?.isAway() === true;
}
