import { setImmediate as nextTurn } from 'node:timers/promises';

const TURN_MS = 8;
let since = 0;
let isGoingOn = false;
let waiting: Promise<void> = Promise.resolve();

/**
 * For long work made of small steps. Wait for this before each step, and FLUJO answers others in between. All long work
 * shares the same turns, so several at once do not add up to a long one: one goes on at once, and each of the others
 * waits for a turn of its own.
 */
export function shortTurn(): Promise<void> | undefined {
  if (!isGoingOn && performance.now() - since < TURN_MS) {
    isGoingOn = true;
    queueMicrotask(() => { isGoingOn = false; });
    return undefined;
  }
  waiting = waiting.then(() => nextTurn()).then(() => { since = performance.now(); });
  return waiting;
}

/** Goes through a long list in short turns. */
export async function inShortTurns<T>(items: readonly T[], step: (item: T, index: number) => void): Promise<void> {
  let begun = -Infinity;
  for (let index = 0; index < items.length; index++) {
    if (performance.now() - begun >= TURN_MS) {
      await shortTurn();
      begun = performance.now();
    }
    step(items[index], index);
  }
}

let line: Promise<void> = Promise.resolve();

/** For many calls that nobody waits for: each starts in a turn of its own, so what somebody waits for goes on in between. */
export function inTurn<T>(start: () => Promise<T>): Promise<T> {
  line = line.then(() => nextTurn());
  return line.then(start);
}
