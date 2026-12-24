import type { ChatSetup, ConversationListItem, Matter } from '@/shared/types/chatPage';
import type { DemoStart } from './demoServer';

const NOW = Date.UTC(2026, 11, 1, 9);

const row = (id: string, title: string, more: Partial<ConversationListItem> = {}): ConversationListItem => ({
  id, title, flowId: null, createdAt: NOW, updatedAt: NOW, lastUserMessageAt: NOW, status: 'completed', ...more,
});

const matter = (chat: string, title: string, text: string): Matter => ({
  id: `matter-${chat}`, kind: 'question', source: 'chat', chat, title, text, actions: ['answer'], askedAt: NOW,
});

const setup: ChatSetup = {
  answerer: { kind: 'ai', id: 'claude', name: 'Claude Sonnet' },
  apps: [{ server: 'files', tools: ['search_files', 'read_file'] }],
  folder: { path: '/home/person/projects/website', name: 'website', branch: 'main' },
  level: 'matters',
  instructions: 'Keep your answers short.',
};

/** `chat` opens this chat at once instead of Start. */
export const startDemos = {
  start: {
    rows: [
      row('trip', 'Trip to Lisbon', { status: 'running', waitingFor: 'question', waitingSince: NOW, waitingText: 'Which hotel?' }),
      row('photos', 'Sort the photos', { status: 'running', activity: 'Reads 48 pictures' }),
      row('taxes', 'Taxes', { status: 'running', activity: 'Adds up the receipts' }),
      row('letter', 'Letter to the landlord', { status: 'running', activity: 'Writes' }),
      row('old', 'Recipes'),
    ],
    matters: [matter('trip', 'Trip to Lisbon', 'Which hotel should I book, the one at the river or the one in the old town?')],
    setup,
  },
  first: { rows: [], matters: [], setup },
  setup: { rows: [row('website', 'Website', { status: 'completed' })], matters: [], setup, chat: 'website' },
  agent: {
    rows: [row('mail', 'Mail of today', { status: 'running' })],
    matters: [],
    setup: { ...setup, answerer: { kind: 'agent', id: 'agent-mail', name: 'Mail helper', version: '3' }, newerVersion: true },
    chat: 'mail',
  },
} satisfies Record<string, DemoStart & { chat?: string }>;

export type StartDemoName = keyof typeof startDemos;

export const isStartDemoName = (name: string): name is StartDemoName => Object.hasOwn(startDemos, name);
