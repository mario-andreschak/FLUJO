'use client';

import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { ChatStore, ChatStoreState } from './index';

export function useChatStore<Value>(
  store: ChatStore,
  selector: (state: ChatStoreState) => Value,
  same: (left: Value, right: Value) => boolean = Object.is,
): Value {
  const cached = useRef<{ state: ChatStoreState; value: Value } | undefined>(undefined);
  const snapshot = useCallback(() => {
    const state = store.get();
    const previous = cached.current;
    if (previous?.state === state) return previous.value;
    const value = selector(state);
    if (previous && same(previous.value, value)) {
      cached.current = { state, value: previous.value };
      return previous.value;
    }
    cached.current = { state, value };
    return value;
  }, [same, selector, store]);
  return useSyncExternalStore(store.subscribe, snapshot, snapshot);
}
