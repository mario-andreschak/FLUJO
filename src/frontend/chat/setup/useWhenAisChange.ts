'use client';

import { useEffect } from 'react';
import { onReturn } from '@/frontend/hooks/useOnReturn';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';

/** Calls when there may be another AI: one connected here, also after the person went on, or in another window. */
export function useWhenAisChange(onChange: () => void, isWanted = true): void {
  useEffect(() => {
    if (!isWanted) return undefined;
    window.addEventListener(MODEL_CATALOG_CHANGED_EVENT, onChange);
    const stopReturns = onReturn(onChange);
    return () => {
      window.removeEventListener(MODEL_CATALOG_CHANGED_EVENT, onChange);
      stopReturns();
    };
  }, [onChange, isWanted]);
}
