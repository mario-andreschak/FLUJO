"use client";

import { useEffect, useRef, type RefObject } from 'react';

/** Whether this part still stands on the page and is open, for an answer that comes after the person closed it. */
export function useIsShown(isOpen = true): Readonly<RefObject<boolean>> {
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = isOpen;
    return () => { isShown.current = false; };
  }, [isOpen]);
  return isShown;
}
