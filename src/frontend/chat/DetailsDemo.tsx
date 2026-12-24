'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ChatPageApi } from '@/frontend/chat/api';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatHelper } from '@/shared/types/chatPage';
import type { TodoEventItem } from '@/shared/types/execution/events';
import { ChatWithDetails } from './ChatWithDetails';
import { DetailsButton } from './details/Details';
import { useDetails } from './details/place';
import { createChatStore } from './store';
import { ChatStoreProvider, useChatActions, useChatStore } from './store/react';
import { createDemoServer, pause, type DemoMessage } from './talk/demo/demoServer';
import styles from './talk/demo/TalkDemo.module.css';
import { TalkOfChat } from './talk/TalkOfChat';

const CHAT = 'details';
const MINUTE = 60_000;

const call = (id: string, name: string, args: object) =>
  ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });

function demoTalk(now: number): DemoMessage[] {
  const at = now - 21 * MINUTE;
  const earlier = Array.from({ length: 14 }, (_, index): DemoMessage[] => [
    { role: 'user', content: `Look at page ${index + 1} of the site.`, timestamp: at - (40 - 2 * index) * MINUTE },
    {
      role: 'assistant', content: '', timestamp: at - (39 - 2 * index) * MINUTE - 30_000,
      tool_calls: [call(`look-${index}`, 'read_file', { path: `pages/${index + 1}.tsx` })],
    },
    { role: 'tool', tool_call_id: `look-${index}`, content: 'export default Page', timestamp: at - (39 - 2 * index) * MINUTE - 20_000 },
    {
      role: 'assistant', timestamp: at - (39 - 2 * index) * MINUTE,
      content: `Page ${index + 1} loads three pictures that nobody sees at first. They can wait until somebody scrolls to them.`,
    },
  ]).flat();
  return [
    ...earlier,
    { role: 'user', content: 'Make the start page faster. A phone should show it in under two seconds.', timestamp: at },
    {
      role: 'assistant', content: 'I measure first.', timestamp: at + 4_000,
      tool_calls: [call('measure', 'run_command', { command: 'npm run measure -- --page start' })],
    },
    {
      role: 'tool', tool_call_id: 'measure', content: 'First view after 4.8 s', timestamp: at + 72_000,
      ui: { uri: 'ui://measure/chart', serverName: 'measure', toolName: 'chart' },
    },
    {
      role: 'assistant', content: 'The pictures are too large. Two helpers look at them and at the scripts.', timestamp: at + 80_000,
      tool_calls: [
        call('pictures', 'call_subflow_pictures', { prompt: 'Make the pictures smaller' }),
        call('scripts', 'call_subflow_scripts', { prompt: 'Find scripts that can wait' }),
      ],
    },
    {
      role: 'tool', tool_call_id: 'pictures', timestamp: at + 6 * MINUTE,
      content: JSON.stringify({ success: true, lanes: [{ subflowName: 'Pictures', conversationId: 'pictures' }] }),
    },
    {
      role: 'tool', tool_call_id: 'scripts', timestamp: at + 7 * MINUTE,
      content: JSON.stringify({ success: true, lanes: [{ subflowName: 'Scripts', conversationId: 'scripts' }] }),
    },
    { role: 'assistant', content: 'The pictures are small now. I load the scripts later and measure again.', timestamp: at + 8 * MINUTE },
  ];
}

const talkOfHelper = (chatId: string, asked: string, at: number): FlujoChatMessage[] => ([
  { role: 'user', content: asked, timestamp: at },
  {
    role: 'assistant', content: '', timestamp: at + 5_000,
    tool_calls: [call(`${chatId}-look`, 'search_files', { query: chatId }), call(`${chatId}-change`, 'edit_file', { path: `app/${chatId}.ts` })],
  },
  { role: 'tool', tool_call_id: `${chatId}-look`, content: '14 files', timestamp: at + 8_000 },
  { role: 'tool', tool_call_id: `${chatId}-change`, content: 'done', timestamp: at + 40_000 },
  { role: 'assistant', content: 'Done. Everything is smaller now, and the page looks the same.', timestamp: at + 60_000 },
] satisfies DemoMessage[]).map((message, index) => ({ ...message, id: `${chatId}-${index}` }) as FlujoChatMessage);

const todos = (done: number): TodoEventItem[] => [
  'Measure the start page', 'Make the pictures smaller', 'Load scripts later', 'Measure again', 'Write down what changed',
].map((content, index) => ({
  id: `todo-${index}`, content, createdAt: 0, updatedAt: 0,
  status: index < done ? 'done' : index === done ? 'in_progress' : 'pending',
}));

function createServer() {
  const now = Date.now();
  const talk = demoTalk(now);
  const helper = (id: string, title: string, facts: Partial<ChatHelper>): ChatHelper => ({
    id, title, flowId: null, createdAt: now - 20 * MINUTE, updatedAt: now - 14 * MINUTE, status: 'completed',
    parentConversationId: CHAT, rootConversationId: CHAT, children: [], ...facts,
  });
  const helpers = [
    helper('pictures', 'Pictures', { finishedAt: now - 15 * MINUTE }),
    helper('scripts', 'Scripts', { status: 'running', createdAt: now - 4 * MINUTE, activity: 'Reads app/scripts.ts' }),
  ];
  const talks: Record<string, FlujoChatMessage[]> = {
    pictures: talkOfHelper('pictures', 'Make the pictures smaller', now - 20 * MINUTE),
    scripts: talkOfHelper('scripts', 'Find scripts that can wait', now - 4 * MINUTE),
  };
  const server = createDemoServer(CHAT, {
    total: talk.length,
    messageAt: index => ({ ...talk[index], processNodeId: 'work' }),
    folder: '/work/site',
    async goOn(tell) {
      tell.event({ type: 'run:start', flowId: 'demo' });
      tell.event({ type: 'todo:update', todos: todos(3) } as Parameters<typeof tell.event>[0]);
      for (let count = 1; count <= 12; count += 1) {
        tell.message({ role: 'assistant', content: `I measured part ${count}. It is faster than before.` });
        await pause(120);
      }
      tell.event({ type: 'todo:update', todos: todos(5) } as Parameters<typeof tell.event>[0]);
      tell.event({ type: 'run:done', status: 'completed' });
    },
  });
  const api: ChatPageApi = {
    ...server.api,
    helpers: async () => helpers,
    async openChat(chatId, query) {
      const chat = await server.api.openChat(CHAT, query);
      if (!talks[chatId]) {
        return { ...chat, todos: todos(2), setup: { ...chat.setup, answerer: { kind: 'agent', id: 'web-pages', name: 'Web pages' } } };
      }
      const row = helpers.find(({ id }) => id === chatId)!;
      return { ...chat, row, messages: talks[chatId], before: undefined, after: undefined };
    },
  };
  return { api, goOn: server.goOn };
}

function OpenedDemo() {
  const { openChat } = useChatActions();
  useEffect(() => openChat(CHAT), [openChat]);
  const renderTalk = useCallback((chatId: string) => <TalkOfChat chatId={chatId} onAction={() => undefined} />, []);
  return (
    <ChatWithDetails chatId={CHAT} renderTalk={renderTalk}>
      <DemoHead />
      <TalkOfChat chatId={CHAT} onAction={() => undefined} />
    </ChatWithDetails>
  );
}

function DemoHead() {
  const { open, openApp } = useDetails();
  const chart = useChatStore(state =>
    state.chats.get(CHAT)?.pages.flatMap(({ messages }) => messages).find(({ ui }) => ui));
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 52, padding: '0 12px 0 40px' }}>
      {/* eslint-disable-next-line flujo/ui-text-from-catalogs -- this page is for tests and goes away with them */}
      <strong style={{ flex: 1 }}>Make the start page faster</strong>
      {/* eslint-disable-next-line flujo/ui-text-from-catalogs -- this page is for tests and goes away with them */}
      <button type="button" onClick={() => open({ part: 'progress', section: 'helpers' })}>Helpers</button>
      {/* eslint-disable-next-line flujo/ui-text-from-catalogs -- this page is for tests and goes away with them */}
      {chart?.ui && <button type="button" onClick={() => openApp({ ...chart.ui!, messageId: chart.id })}>Chart</button>}
      <DetailsButton />
    </div>
  );
}

/** A made-up chat for looking at the panel and measuring it. Goes away when the new chat page takes over. */
export function DetailsDemo() {
  const [server] = useState(createServer);
  const [createStore] = useState(() => () => createChatStore(server.api));
  return (
    <div className={styles.page}>
      {/* eslint-disable-next-line flujo/ui-text-from-catalogs -- this page is for tests and goes away with them */}
      <button type="button" className={styles.goOn} aria-label="Go on" onClick={() => void server.goOn()} />
      <ChatStoreProvider create={createStore}>
        <OpenedDemo />
      </ChatStoreProvider>
    </div>
  );
}
