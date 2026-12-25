'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { McpAppFrameProps } from '@/frontend/components/Chat/McpAppFrame';
import type { MeetingRecord } from '@/shared/types/meeting';
import { createChatStore, type ChatStore } from '.';
import { createAsking } from './asking';
import { uploadedShare, type ChatPageState, type ChatWork, type OwnMessage } from './state';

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

const askingElsewhere = createAsking();

/** Asks until there is an answer. Parts of the chat page that other pages use as well have no store there. */
export const useAsk = () => useContext(ChatStoreContext)?.ask ?? askingElsewhere.ask;

/** What a part shows. It is painted again only when this changes; a list or object of values is compared by its values. */
export function useChatStore<Value>(select: (state: ChatPageState) => Value): Value {
  return useStore(useChatActions(), useShallow(select));
}

/** What works beside the talk of this chat. Several parts that show it cost one reading. */
export function useChatWork<Topic extends keyof ChatWork>(chatId: string | undefined, topic: Topic): ChatWork[Topic] {
  const { followWork } = useChatActions();
  useEffect(() => chatId === undefined ? undefined : followWork(chatId, topic), [followWork, chatId, topic]);
  return useChatStore(state => chatId === undefined ? undefined : state.work.get(chatId)?.[topic]);
}

/** How the meeting stands that this chat is. Nothing for every other chat, and until the server says it. */
export function useMeeting(chatId: string): MeetingRecord | undefined {
  const hasBegun = useChatStore(({ chats }) => {
    const chat = chats.get(chatId);
    return chat?.setup?.answerer.kind === 'meeting' && chat.pages.some(({ messages }) => messages.length > 0);
  });
  return useChatWork(hasBegun ? chatId : undefined, 'meeting');
}

/** These messages, with how far their files are. */
export function useWithUploads(messages: readonly OwnMessage[]): readonly OwnMessage[] {
  const shares = useChatStore(({ uploads }) => messages.map(message => uploadedShare(message, uploads)));
  return useMemo(
    () => messages.map((message, index) => shares[index] === undefined ? message : { ...message, uploaded: shares[index] }),
    [messages, shares],
  );
}

/** What the view of an app may do in its chat: write for the person, and tell the AI something with the next message. */
export function useAppVoice(chatId: string): Pick<McpAppFrameProps, 'onAppMessage' | 'onUpdateModelContext'> {
  const { sendBeside, setAppContext } = useChatActions();
  return useMemo(() => ({
    onAppMessage(text) {
      sendBeside(chatId, { text, when: 'now' });
      return true;
    },
    onUpdateModelContext(app, context) {
      setAppContext(chatId, app, context);
      return true;
    },
  }), [sendBeside, setAppContext, chatId]);
}
