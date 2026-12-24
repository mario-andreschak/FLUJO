"use client";

import { useEffect } from 'react';

/** Brings the part of the page an address names into view, once what stands above it is there. */
export function useShownSection(section: string | undefined, ready = true): void {
  useEffect(() => {
    if (!section || !ready) return;
    const part = document.getElementById(section);
    part?.scrollIntoView({ block: 'start' });
    part?.focus({ preventScroll: true });
  }, [ready, section]);
}
