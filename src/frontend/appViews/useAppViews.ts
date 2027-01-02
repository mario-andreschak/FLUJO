'use client';

import { useRef } from 'react';
import { useStore } from 'zustand';
import { shallow } from 'zustand/shallow';
import { appViews, type AppViews } from './views';

/** What a part shows of the views. It is painted again only when this changes; a list is compared by what is in it. */
export function useAppViews<Value>(select: (state: AppViews) => Value): Value {
  const shown = useRef<Value>(undefined);
  return useStore(appViews, state => {
    const value = select(state);
    if (!shallow(shown.current, value)) shown.current = value;
    return shown.current as Value;
  });
}
