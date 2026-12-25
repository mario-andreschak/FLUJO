"use client";

import { useEffect, useRef, type RefObject } from 'react';

/** Whether this part still stands on the page, for an answer that comes after the person closed it. */
export function useIsShown(): Readonly<RefObject<boolean>> {
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    return () => { isShown.current = false; };
  }, []);
  return isShown;
}
