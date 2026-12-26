import { useSyncExternalStore } from 'react';
import { createLater } from './timing';
import { onReturn } from './useOnReturn';

/** Somebody who only reads touches the page this often at least. A window that was left open is not looked at. */
const HERE_WITHOUT_TOUCH_MS = 2 * 60_000;
const TOUCHES = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchmove'] as const;

let touchedAt = -Infinity;
let isHere = false;
let stop: (() => void) | undefined;
const followers = new Set<() => void>();
const later = createLater();

function look(): void {
  later.cancel();
  const restMs = touchedAt + HERE_WITHOUT_TOUCH_MS - Date.now();
  const now = restMs > 0 && document.visibilityState === 'visible' && document.hasFocus();
  if (now) later(look, restMs);
  if (now === isHere) return;
  isHere = now;
  followers.forEach(follower => follower());
}

function touched(): void {
  touchedAt = Date.now();
  if (!isHere) look();
}

function start(): () => void {
  touched();
  const stopReturns = onReturn(touched);
  for (const touch of TOUCHES) window.addEventListener(touch, touched, { passive: true, capture: true });
  window.addEventListener('blur', look);
  document.addEventListener('visibilitychange', look);
  return () => {
    stopReturns();
    for (const touch of TOUCHES) window.removeEventListener(touch, touched, { capture: true });
    window.removeEventListener('blur', look);
    document.removeEventListener('visibilitychange', look);
    later.cancel();
    isHere = false;
  };
}

/** Calls each time somebody comes to this window or is gone, until the returned function is called. */
export function followPersonHere(follower: () => void): () => void {
  followers.add(follower);
  stop ??= start();
  return () => {
    followers.delete(follower);
    if (followers.size > 0) return;
    stop?.();
    stop = undefined;
  };
}

export const isPersonHere = (): boolean => isHere;

/** When somebody last touched this window. */
export const lastTouchAt = (): number => touchedAt;

/** Whether somebody looks at this window now: it is in front, and it was touched a short time ago. */
export const useIsPersonHere = (): boolean => useSyncExternalStore(followPersonHere, isPersonHere, () => false);
