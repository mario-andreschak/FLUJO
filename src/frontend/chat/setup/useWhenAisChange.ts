'use client';

import { useEffect } from 'react';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';

/** Calls when there may be another AI: one connected here, also after the person went on, or in another window. */
export function useWhenAisChange(onChange: () => void, isWanted = true): void {
  useEffect(() => {
    if (!isWanted) return undefined;
    const onReturn = () => { if (document.visibilityState === 'visible') onChange(); };
    window.addEventListener(MODEL_CATALOG_CHANGED_EVENT, onChange);
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener(MODEL_CATALOG_CHANGED_EVENT, onChange);
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [onChange, isWanted]);
}
