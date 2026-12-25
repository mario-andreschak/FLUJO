import { setImmediate as nextTurn } from 'node:timers/promises';

const TURN_MS = 8;

/** For long work made of small steps. Wait for the returned function after each step, and FLUJO answers others in between. */
export function shortTurns(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => performance.now() - since < TURN_MS ? undefined : nextTurn().then(() => { since = performance.now(); });
}
