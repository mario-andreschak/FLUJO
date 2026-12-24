import { useState } from 'react';
import type { ChatStore } from '../../store';
import { useChatActions } from '../../store/react';

const keptFor = new WeakMap<ChatStore, Map<string, unknown>>();

/** What the person typed into a card is still there when they come back from another chat, or when the server said no. */
export function useKept<Value>(id: string, first: () => Value): [Value, (next: Value) => void] {
  const store = useChatActions();
  const [value, setValue] = useState(() => {
    const kept = keptFor.get(store);
    return kept?.has(id) ? kept.get(id) as Value : first();
  });
  return [value, next => {
    keptFor.set(store, (keptFor.get(store) ?? new Map<string, unknown>()).set(id, next));
    setValue(next);
  }];
}
