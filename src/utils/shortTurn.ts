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
export async function inShortTurns<T>(items: Iterable<T>, step: (item: T, index: number) => void): Promise<void> {
  let begun = -Infinity;
  let index = 0;
  for (const item of items) {
    if (performance.now() - begun >= TURN_MS) {
      await shortTurn();
      begun = performance.now();
    }
    step(item, index);
    index += 1;
  }
}

/** Sorts a long list without keeping the main thread until the whole sort is over. */
export async function sortInShortTurns<T>(items: readonly T[], compare: (left: T, right: T) => number): Promise<T[]> {
  let source = [...items];
  let target = new Array<T>(source.length);
  for (let width = 1; width < source.length; width *= 2) {
    let [start, left, right] = [0, 0, Math.min(width, source.length)];
    let [middle, end] = [right, Math.min(width * 2, source.length)];
    await inShortTurns(source, (_item, index) => {
      if (index === end) {
        start = end;
        left = start;
        middle = Math.min(start + width, source.length);
        right = middle;
        end = Math.min(start + width * 2, source.length);
      }
      if (left < middle && (right >= end || compare(source[left], source[right]) <= 0)) target[index] = source[left++];
      else target[index] = source[right++];
    });
    [source, target] = [target, source];
  }
  return source;
}

let line: Promise<void> = Promise.resolve();

/** For many calls that nobody waits for: each starts in a turn of its own, so what somebody waits for goes on in between. */
export function inTurn<T>(start: () => Promise<T>): Promise<T> {
  line = line.then(() => nextTurn());
  return line.then(start);
}
