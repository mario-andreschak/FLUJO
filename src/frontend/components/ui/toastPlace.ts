import { useSyncExternalStore } from 'react';

let places: HTMLElement[] = [];
const watchers = new Set<() => void>();

function setPlaces(next: HTMLElement[]) {
  places = next;
  watchers.forEach((tell) => tell());
}

function watch(tell: () => void) {
  watchers.add(tell);
  return () => { watchers.delete(tell); };
}

/** Ref of an element inside a sheet: messages go there while it is on the page. */
export function offerToastPlace(element: HTMLElement | null) {
  if (!element) return undefined;
  setPlaces([...places, element]);
  return () => setPlaces(places.filter((place) => place !== element));
}

/** Where a message is seen, read out and reached by keyboard: in the open sheet, else on the page. */
export function useToastPlace(): HTMLElement | null {
  return useSyncExternalStore(watch, () => places.at(-1) ?? document.body, () => null);
}
