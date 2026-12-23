"use client";

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Returns a function whose promise settles once every state change made so far, also by a parent, has rendered.
 * Async code awaits it before it goes on with props that those changes bring back.
 * The promise stays open when the component leaves the page first.
 */
export function useAfterNextRender(): () => Promise<void> {
  const [requested, setRequested] = useState(0);
  const waiting = useRef<Array<() => void>>([]);
  useEffect(() => {
    for (const settle of waiting.current.splice(0)) settle();
  }, [requested]);
  return useCallback(() => new Promise<void>((settle) => {
    waiting.current.push(settle);
    setRequested((count) => count + 1);
  }), []);
}
