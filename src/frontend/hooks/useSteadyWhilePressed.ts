"use client";

import { useState, useSyncExternalStore } from 'react';

let isPressed = false;
const listeners = new Set<() => void>();
const set = (next: boolean) => {
  if (isPressed === next) return;
  isPressed = next;
  listeners.forEach(listener => listener());
};
const press = () => set(true);
/** After the click that a release brings, so what arrives now cannot take the button away from it. */
const release = () => {
  // eslint-disable-next-line flujo/no-raw-timers -- the click comes right after the release, and no event says when none will come (the pointer left the button)
  setTimeout(() => set(false));
};
const RELEASES = ['pointerup', 'pointercancel', 'blur'] as const;

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener('pointerdown', press, true);
    RELEASES.forEach(type => window.addEventListener(type, release, true));
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener('pointerdown', press, true);
    RELEASES.forEach(type => window.removeEventListener(type, release, true));
    isPressed = false;
  };
}

/**
 * For what arrives by itself and moves the things below it: while a mouse button or finger is down, the last value stays.
 * A button that moves away between press and release gets no click, and the person's press does nothing.
 * `value` has to be the same object while nothing changed, so use it where the value arrives.
 */
export function useSteadyWhilePressed<T>(value: T): T {
  const waits = useSyncExternalStore(subscribe, () => isPressed, () => false);
  const [kept, setKept] = useState({ value });
  if (!waits && !Object.is(kept.value, value)) setKept({ value });
  return waits ? kept.value : value;
}
