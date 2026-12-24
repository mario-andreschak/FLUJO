import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MessageBox, type MessageBoxProps } from '@/frontend/chat/box/MessageBox';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { StandInDevice, StandInNetwork, StandInServer } from '../../chat/standInServer';

const answers: Record<string, unknown> = {
  '/api/model': [
    { id: 'model-1', name: 'claude', displayName: 'Claude' },
    { id: 'model-2', name: 'gpt', displayName: 'GPT' },
  ],
  '/api/flow': [{ id: 'flow-1', name: 'Sales agent', description: 'Writes offers', nodes: [], edges: [] }],
  '/v1/personas': [],
  '/api/mcp/servers': [{ name: 'calendar' }],
  '/api/projects': { projects: [{ path: 'C:/work/shop', name: 'shop' }] },
  '/api/workflow-commands': { commands: [] },
  '/api/reference-search/files': (query: URLSearchParams) => ({
    items: [{ path: 'C:/work/shop/src/cart.ts', name: 'cart.ts', isDirectory: false }].filter(({ path }) => path.includes(query.get('q')!)),
  }),
};

/** Everything the box asks other parts of FLUJO for. `asked` gets what it changes there. */
export function answerRequests(asked: Array<{ path: string; body: unknown }> = [], own: Record<string, unknown> = {}) {
  const known = { ...answers, ...own };
  global.fetch = jest.fn(async (address: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(address), 'http://localhost');
    if (init?.method && init.method !== 'GET') asked.push({ path: pathname, body: JSON.parse(String(init.body ?? 'null')) });
    const given = Object.entries(known).find(([path]) => pathname.endsWith(path))?.[1];
    const answer = typeof given === 'function' ? given(searchParams) : given;
    const body = answer ?? { error: 'Nothing here' };
    return {
      ok: answer !== undefined, status: answer === undefined ? 404 : 200, headers: new Map([['content-type', 'application/json']]), json: async () => body, text: async () => JSON.stringify(body),
    } as unknown as Response;
  }) as typeof fetch;
}

export const messageField = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });

/** What a person does, as far as a page without a layout can tell. */
export const user = {
  async type(text: string) {
    const field = messageField();
    act(() => field.focus());
    const { value, selectionStart, selectionEnd } = field;
    fireEvent.change(field, { target: { value: value.slice(0, selectionStart) + text + value.slice(selectionEnd) } });
    await act(async () => {});
  },
  async press(key: string, more: object = {}) {
    fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });
    await act(async () => {});
  },
  async click(element: HTMLElement, detail = 1) {
    if (fireEvent.pointerDown(element) && fireEvent.mouseDown(element)) act(() => element.focus());
    fireEvent.click(element, { detail });
    await act(async () => {});
  },
};

export async function openBox({ server = new StandInServer(), chat, device = new StandInDevice(), prepare, ...props }: {
  server?: StandInServer;
  chat?: string;
  device?: StandInDevice;
  prepare?: (parts: { network: StandInNetwork }) => void;
} & Omit<MessageBoxProps, 'chatId'> = {}) {
  const network = new StandInNetwork(server);
  prepare?.({ network });
  const store: ChatStore = createChatStore(network.api(), device.storage());
  if (chat !== undefined) store.openChat(chat);
  const started: string[] = [];
  function Box() {
    const [chatId, setChatId] = useState(chat);
    return (
      <MessageBox
        {...props}
        chatId={chatId}
        onStarted={next => {
          started.push(next);
          setChatId(next);
          store.openChat(next);
        }}
      />
    );
  }
  const view = render(<ChatStoreProvider create={() => store}><Box /></ChatStoreProvider>);
  if (chat !== undefined && !network.held) await waitFor(() => expect(store.getState().chats.get(chat)?.setup).toBeDefined());
  else await act(async () => {});
  const talkOf = (id = chat ?? started[0]) => server.talk(id);
  return { server, network, device, store, started, talkOf, ...view };
}
