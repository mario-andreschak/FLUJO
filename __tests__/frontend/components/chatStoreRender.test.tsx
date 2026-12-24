import React from 'react';
import { act, render, screen } from '@testing-library/react';
import {
  createChatStore,
  selectChatMessage,
  useChatStore,
  type ChatStore,
} from '@/frontend/chat/store';
import { StandInChatServer } from '../chat/standInServer';

function Message({
  store,
  chat,
  message,
  renders,
}: {
  store: ChatStore;
  chat: string;
  message: string;
  renders: Record<string, number>;
}) {
  const value = useChatStore(store, state => selectChatMessage(state, chat, message));
  renders[message] = (renders[message] ?? 0) + 1;
  return <span data-testid={message}>{typeof value?.content === 'string' ? value.content : ''}</span>;
}

describe('chat store rendering', () => {
  it('repaints only the message that receives a new word', async () => {
    const server = new StandInChatServer();
    server.seedChat({
      id: 'chat-1',
      messages: [{ id: 'message-1', role: 'assistant', content: 'Still', timestamp: 1 }],
    });
    server.appendAssistantWord('chat-1', 'message-2', 'New');
    const store = createChatStore({ api: server.api() });
    await store.start();
    await store.openChat('chat-1');
    const renders: Record<string, number> = {};

    render(
      <>
        <Message store={store} chat="chat-1" message="message-1" renders={renders} />
        <Message store={store} chat="chat-1" message="message-2" renders={renders} />
      </>,
    );
    expect(renders).toEqual({ 'message-1': 1, 'message-2': 1 });

    await act(async () => {
      server.appendAssistantWord('chat-1', 'message-2', ' word');
      await store.waitForIdle();
    });

    expect(screen.getByTestId('message-1')).toHaveTextContent('Still');
    expect(screen.getByTestId('message-2')).toHaveTextContent('New word');
    expect(renders).toEqual({ 'message-1': 1, 'message-2': 2 });
    store.destroy();
  });
});
