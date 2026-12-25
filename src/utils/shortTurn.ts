import { setImmediate as nextTurn } from 'node:timers/promises';

const TURN_MS = 8;
let since = 0;
let next: Promise<void> | undefined;

/**
 * For long work made of small steps. Wait for this before each step, and FLUJO answers others in between. All long work
 * shares the same turns, so several at once do not add up to a long one.
 */
export function shortTurn(): Promise<void> | undefined {
  if (performance.now() - since < TURN_MS) return undefined;
  next ??= nextTurn().then(() => {
    since = performance.now();
    next = undefined;
  });
  return next.then(shortTurn);
}

let line: Promise<void> = Promise.resolve();

/** For many calls that nobody waits for: each starts in a turn of its own, so what somebody waits for goes on in between. */
export function inTurn<T>(start: () => Promise<T>): Promise<T> {
  return new Promise((resolve) => {
    line = line.then(async () => {
      await nextTurn();
      resolve(start());
    });
  });
}
