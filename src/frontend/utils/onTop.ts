import { v4 as uuid } from 'uuid';

/**
 * What lies over a page has a step of its own in the history of the browser, so Back, and the gesture for it, closes the
 * topmost one and only then leaves the page. All of them share one row of steps: `depth` counts them from the page up.
 *
 * A step stays when its layer was closed in another way, because going back by itself would undo a page that is just
 * being opened. The next layer uses it again, and Back passes over it.
 */
interface Place {
  row: string;
  depth: number;
  /** How many steps of layers each step of the page before this one had, the newest last. */
  under?: number[];
}

interface Layer {
  close: () => void;
}

const NAME = 'flujoOnTop';
/** What did not close by now asks first, or cannot be closed now, so it gets its step back. */
const CLOSES_WITHIN_MS = 400;

const layers: Layer[] = [];
let last: Place | undefined;
/** Addresses that were exchanged while something lay over the page, by row: the steps below still have the one from before. */
const exchanged = new Map<string, { address: string; state: Record<string, unknown> }>();
/** What Back closes at this moment. */
let closing: Layer[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

const here = (): Place | undefined => (window.history.state as Record<string, Place | undefined> | null)?.[NAME];

function remember(place: Place, how: 'pushState' | 'replaceState'): void {
  window.history[how]({ ...window.history.state, [NAME]: place }, '');
  last = place;
}

function haveSteps(): void {
  if (!here()) remember({ row: uuid(), depth: 0 }, 'replaceState');
  for (let place = here()!; place.depth < layers.length; place = here()!) remember({ ...place, depth: place.depth + 1 }, 'pushState');
}

function onStep(): void {
  const from = last;
  const place = last = here();
  const now = place && exchanged.get(place.row);
  if (now) window.history.replaceState({ ...now.state, [NAME]: place }, '', now.address);
  if (!from || !place || from.row !== place.row || from.depth === place.depth) return;
  if (place.depth > from.depth) {
    haveSteps();
    return;
  }
  closing = layers.slice(place.depth).reverse();
  if (closing.length === 0) {
    window.history.back();
    return;
  }
  clearTimeout(timer);
  timer = setTimeout(() => {
    closing = [];
    window.history.go(from.depth - place.depth);
  }, CLOSES_WITHIN_MS);
  for (const { close } of [...closing]) close();
}

function closed(layer: Layer): void {
  layers.splice(layers.indexOf(layer), 1);
  if (!closing.includes(layer)) return;
  closing = closing.filter(other => other !== layer);
  if (closing.length > 0) return;
  clearTimeout(timer);
  if (layers.length > 0) haveSteps();
}

/** From the beginning, so that the address is right before Next and the page read it: a window calls its listeners in their order. */
if (typeof window !== 'undefined') {
  last = here();
  window.addEventListener('popstate', onStep);
}

/** Something lies over the page now. Returns the function to call when it is gone. */
export function layOnTop(close: () => void): () => void {
  last = here();
  const layer = { close };
  layers.push(layer);
  if (closing.length === 0) haveSteps();
  return () => closed(layer);
}

/**
 * Goes back this many steps of the page itself, however much lies or lay over it, and with `isBare` also below what lay
 * over the one it comes to. Tells whether there was anything to go back.
 */
export function stepBack(steps = 1, isBare = false): boolean {
  const { depth = 0, under = [] } = here() ?? {};
  const passed = under.slice(Math.max(0, under.length - steps + (isBare ? 0 : 1)));
  const all = passed.reduce((sum, layersThere) => sum + layersThere, steps + depth);
  if (all === 0) return false;
  clearTimeout(timer);
  closing = [];
  window.history.go(-all);
  last = undefined;
  return true;
}

/** What a new step of the page has to know about the ones before it. */
export const nextPlace = (): Record<string, Place> => {
  const place = here();
  return place ? { [NAME]: { row: uuid(), depth: 0, under: [...(place.under ?? []), place.depth] } } : {};
};

/** The page has another address from now on, without a step. */
export function exchangeAddress(address: string, state: Record<string, unknown>): void {
  const place = here();
  window.history.replaceState(place ? { ...state, [NAME]: place } : state, '', address);
  if (place && place.depth > 0) exchanged.set(place.row, { address, state });
  else if (place) exchanged.delete(place.row);
}
