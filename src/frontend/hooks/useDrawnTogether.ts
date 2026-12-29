import { useState } from 'react';
import { useTimeout } from './timing';

/** Nobody notices so short a wait, but everybody sees a page that jumps. */
const SOON_MS = 400;

/**
 * Whether a page may be drawn. What stands in its rows often comes a moment after the rows themselves and would push
 * them around, so both are drawn together. After that moment the page is there with what is known.
 */
export function useDrawnTogether(isFirstThere: boolean, areOthersThere: boolean): boolean {
  const [isDrawn, setIsDrawn] = useState(false);
  const draws = isDrawn || (isFirstThere && areOthersThere);
  if (draws && !isDrawn) setIsDrawn(true);
  useTimeout(() => setIsDrawn(true), isFirstThere && !draws ? SOON_MS : null);
  return draws;
}
