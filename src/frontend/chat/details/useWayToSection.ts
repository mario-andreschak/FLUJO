'use client';

import { useLayoutEffect } from 'react';
import { sectionId } from './pieces';
import { useDetails } from './place';

/** Something outside led to a section here. It comes into view when all of them are there. */
export function useWayToSection(isLoaded: boolean) {
  const { call } = useDetails();
  useLayoutEffect(() => {
    if (!isLoaded || !call?.section) return;
    const heading = document.getElementById(sectionId(call.section));
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }, [isLoaded, call]);
}
