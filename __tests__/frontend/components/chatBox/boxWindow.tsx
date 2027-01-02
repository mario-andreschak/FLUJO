import React, { Profiler, useState, type ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MessageBox, type MessageBoxProps } from '@/frontend/chat/box/MessageBox';
import { ChoicesOfBox } from '@/frontend/chat/ChoicesOfBox';
import { useSetupOfChat, useSetupOfNewChat, type SetupInHand } from '@/frontend/chat/setup/useSetup';
import type { Answerer } from '@/frontend/chat/setup/answerers';
import type { Folder } from '@/frontend/chat/setup/folders';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import StorageContext from '@/frontend/contexts/StorageContext';
import LookOnly from '@/frontend/access/LookOnly';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { AppPart, ReferenceFile } from '@/shared/types/referenceSearch';
import { StandInDevice, StandInNetwork, StandInServer, standInSetup } from '../../chat/standInServer';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';

type Installation = ComponentProps<typeof StorageContext.Provider>['value'];

/** What a browser has and jsdom does not. */
export function completeWindow() {
  window.matchMedia = jest.fn(query => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() }) as never);
  URL.createObjectURL = jest.fn(() => 'blob:picture');
  URL.revokeObjectURL = jest.fn();
  letTheBrowserMeasure();
}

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
  '/v1/chat/new-chat': ({ answerer, folder }: { answerer?: Answerer; folder?: Folder }) => ({
    answerer: answerer && answerer.id !== 'removed' ? answerer : { kind: 'ai', id: 'model-1', name: 'Claude' }, level: 'matters', ...(folder ? { folder } : {}),
  }),
};
const appParts: AppPart[] = [
  { kind: 'tool', id: 'add_event', name: 'add_event', about: 'Writes a meeting into the calendar' },
  { kind: 'resource', id: 'cal://team', name: 'Team holidays' },
];
const files = ['src/cart.ts', 'docs/cart.md'].map(path => ({ path: `C:/work/shop/${path}`, name: path.split('/')[1], isDirectory: false }));

/** The file search answers line by line, and each line replaces the one before it. The last one comes after `rest`. */
function foundFiles(query: string, rest: unknown) {
  const items = files.filter(({ path }) => path.includes(query));
  return linesOf([{ items: items.slice(0, 1), more: items.length > 1, done: false }, { items, more: false, done: true }], rest);
}

function linesOf(told: object[], rest?: unknown) {
  const lines = told.map(line => new TextEncoder().encode(`${JSON.stringify(line)}\n`));
  return { ok: true, status: 200, body: { getReader: () => ({
    read: async () => {
      if (lines.length === 1) await rest;
      return { value: lines[0], done: !lines.shift() };
    },
    releaseLock: () => undefined,
  }) } } as unknown as Response;
}

const sentWith = ({ body }: RequestInit) => (body instanceof FormData ? Object.fromEntries(body) : JSON.parse(String(body ?? 'null')));

/**
 * Everything the box asks other parts of FLUJO for. `asked` gets what it changes there. An Error is a server that is
 * away, and only a `status` one that breaks down.
 */
export function answerRequests(asked: Array<{ path: string; body: unknown }> = [], own: Record<string, unknown> & { parts?: AppPart[]; files?: ReferenceFile[] } = {}) {
  const known: typeof own = { ...answers, ...own };
  global.fetch = jest.fn(async (address: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(address), 'http://localhost');
    if (init?.method && init.method !== 'GET') asked.push({ path: pathname, body: sentWith(init) });
    if (pathname === '/api/reference-search/apps') return linesOf([{ app: 'calendar', parts: known.parts ?? appParts }]);
    if (pathname === '/api/reference-search/files') return known.files ? linesOf([{ items: known.files, more: false, done: true }]) : foundFiles(searchParams.get('q')!, known[pathname]);
    const answer = Object.entries(known).find(([path]) => pathname.endsWith(path))?.[1];
    if (answer instanceof Error) throw answer;
    const body = (typeof answer === 'function' ? answer(sentWith(init ?? {}) ?? {}) : answer) ?? { error: 'Nothing here' };
    const { status = answer === undefined ? 404 : 200 } = body as { status?: number };
    return {
      ok: status === 200, status, headers: new Map([['content-type', 'application/json']]), json: async () => body, text: async () => JSON.stringify(body),
    } as unknown as Response;
  }) as typeof fetch;
}

export function openedChat(setup: Partial<ChatSetup> = {}, working = false) {
  const server = new StandInServer();
  server.addChat({ id: 'a', title: 'A chat', setup: { ...standInSetup, ...setup } });
  if (working) server.startRun('a');
  return server;
}
export const said = (server: StandInServer) => server.talk('a').messages.map(message => message.content);
export const option = (name: RegExp) => screen.findByRole('option', { name });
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

const boxOf = (inHand: SetupInHand | undefined) => ({
  setup: inHand?.setup,
  onChange: (change: Partial<ChatSetup>) => void inHand?.change(change),
  renderChoices: ((choice, onDone) => inHand && (
    <ChoicesOfBox choice={choice} inHand={inHand} onDone={onDone} onOpenSetup={() => undefined} />
  )) satisfies MessageBoxProps['renderChoices'],
});

export async function openBox({ server = new StandInServer(), chat, device = new StandInDevice(), prepare, variables = {}, speech = { enabled: true }, onRender = () => undefined, ...props }: {
  server?: StandInServer;
  chat?: string;
  device?: StandInDevice;
  prepare?: (parts: { network: StandInNetwork }) => void;
  variables?: Installation['globalEnvVars'];
  speech?: Installation['settings']['speech'];
  onRender?: () => void;
} & Partial<Omit<MessageBoxProps, 'chatId'>> = {}) {
  const network = new StandInNetwork(server);
  prepare?.({ network });
  const store: ChatStore = createChatStore(network.api(), device.storage());
  if (chat !== undefined) store.openChat(chat);
  const started: string[] = [];
  let show: (chatId: string) => void;
  function BoxOfNewChat() {
    const inHand = useSetupOfNewChat();
    return (
      <MessageBox
        onStarted={next => {
          started.push(next);
          show(next);
        }}
        {...boxOf(inHand)}
        isLooking={inHand.isLooking}
        {...props}
      />
    );
  }
  function BoxOfChat({ chatId }: { chatId: string }) {
    const inHand = useSetupOfChat(chatId);
    return <MessageBox chatId={chatId} {...boxOf(inHand)} {...props} />;
  }
  function Box() {
    const [chatId, setChatId] = useState(chat);
    show = next => {
      setChatId(next);
      store.openChat(next);
    };
    return chatId === undefined ? <BoxOfNewChat /> : <BoxOfChat chatId={chatId} />;
  }
  const view = render(
    <StorageContext.Provider value={{ globalEnvVars: variables, settings: { speech } } as Installation}>
      <LookOnly><ChatStoreProvider create={() => store}><Profiler id="box" onRender={onRender}><Box /></Profiler></ChatStoreProvider></LookOnly>
    </StorageContext.Provider>,
  );
  if (chat !== undefined && !network.held) await waitFor(() => expect(store.getState().chats.get(chat)?.setup).toBeDefined());
  else await act(async () => {});
  const talkOf = (id = chat ?? started[0]) => server.talk(id);
  const switchTo = (next: string) => act(async () => show(next));
  return { server, network, device, store, started, talkOf, switchTo, ...view };
}
