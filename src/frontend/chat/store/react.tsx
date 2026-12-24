'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { createChatStore, type ChatStore } from '.';
import type { ChatPageState } from './state';

const ChatStoreContext = createContext<ChatStore | undefined>(undefined);

export function ChatStoreProvider({ children, create = createChatStore }: {
  children: ReactNode;
  create?: () => ChatStore;
}) {
  const [store] = useState(() => create());
  useEffect(() => store.start(), [store]);
  return <ChatStoreContext value={store}>{children}</ChatStoreContext>;
}

/** The store with its actions. It is the same object all the time, so using it never paints a part again. */
export function useChatActions(): ChatStore {
  const store = useContext(ChatStoreContext);
  if (!store) throw new Error('This part of the chat page needs a ChatStoreProvider around it.');
  return store;
}

/** What a part shows. It is painted again only when this changes; a list or object of values is compared by its values. */
export function useChatStore<Value>(select: (state: ChatPageState) => Value): Value {
  return useStore(useChatActions(), useShallow(select));
}
