import { useEffect } from 'react';
import { useLatest } from './useLatest';

/** The browser says twice that somebody is back: the page is seen again, and a moment later it has the keyboard. */
const SAYS_IT_TWICE_WITHIN_MS = 1_000;

/** Calls once each time the person comes back to this window, until the returned function is called. */
export function onReturn(callback: () => void): () => void {
  let cameAt = -Infinity;
  const leave = () => { cameAt = -Infinity; };
  const come = ({ timeStamp }: Event) => {
    if (document.visibilityState === 'hidden') {
      leave();
      return;
    }
    if (timeStamp - cameAt < SAYS_IT_TWICE_WITHIN_MS) return;
    cameAt = timeStamp;
    callback();
  };
  window.addEventListener('focus', come);
  window.addEventListener('blur', leave);
  document.addEventListener('visibilitychange', come);
  return () => {
    window.removeEventListener('focus', come);
    window.removeEventListener('blur', leave);
    document.removeEventListener('visibilitychange', come);
  };
}

/** Calls once each time the person comes back to this window. */
export function useOnReturn(callback: () => void): void {
  const latest = useLatest(callback);
  useEffect(() => onReturn(() => latest.current()), [latest]);
}
