"use client";

import { useCallback, useRef } from 'react';

/**
 * For answers that may overtake each other. Call it when asking, and what it gives back once the answer is there:
 * `false` means that the answer of a later question was shown already, so this one is out of date.
 */
export function useInOrder(): () => () => boolean {
  const asked = useRef(0);
  const shown = useRef(0);
  return useCallback(() => {
    const id = ++asked.current;
    return () => {
      if (id < shown.current) return false;
      shown.current = id;
      return true;
    };
  }, []);
}
