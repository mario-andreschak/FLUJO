import type { ChatPageApi, ChatPageStreamHandlers } from '@/frontend/chat/api';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatSetup, ConversationListItem, Matter, OutboxEntry, Positions } from '@/shared/types/chatPage';
import type { ExecutionEvent } from '@/shared/types/execution/events';

interface DemoTalk {
  row: ConversationListItem;
  setup: ChatSetup;
  messages: FlujoChatMessage[];
  seq: number;
}

export interface DemoStart {
  rows: ConversationListItem[];
  matters: Matter[];
  /** What every chat of `rows` is set to. */
  setup: ChatSetup;
}

const byGroup = (rows: readonly ConversationListItem[], isIn: (row: ConversationListItem) => boolean) => rows.filter(isIn);

/** A server with a few chats that answers every message at once, for looking at Start and the setup of a chat. */
export function createDemoServer({ rows, matters, setup }: DemoStart): ChatPageApi {
  const talks = new Map<string, DemoTalk>(rows.map(row => [row.id, { row, setup, messages: [], seq: 0 }]));
  let open: { chat?: string; handlers: ChatPageStreamHandlers } | undefined;

  const at = (chat = 0): Required<Positions> => ({ list: 0, matters: 0, chat });
  const say = (chatId: string, message: Partial<FlujoChatMessage>) => {
    const talk = talks.get(chatId);
    if (!talk) return;
    const full = { timestamp: Date.now(), ...message } as FlujoChatMessage;
    talk.messages.push(full);
    talk.seq += 1;
    const event = { type: 'message', conversationId: chatId, timestamp: full.timestamp, seq: talk.seq, message: full } as ExecutionEvent;
    if (open?.chat === chatId) open.handlers.onWord({ type: 'chat', data: { from: talk.seq - 1, event } });
  };

  const api: Partial<ChatPageApi> = {
    async list() {
      const needsYou = byGroup(rows, row => row.waitingFor !== undefined);
      const working = byGroup(rows, row => row.waitingFor === undefined && row.status === 'running');
      return {
        groups: { needsYou, working },
        rows: byGroup(rows, row => !needsYou.includes(row) && !working.includes(row)),
        total: rows.length,
        version: 0,
      };
    },
    needsYou: async () => ({ version: 0, matters }),
    async openChat(chatId) {
      const { messages, seq, ...talk } = talks.get(chatId)!;
      return { ...talk, messages: [...messages], seq, at: at(seq), outbox: [], matters: [] };
    },
    async messages(chatId) {
      const { messages, seq } = talks.get(chatId)!;
      return { messages: [...messages], seq };
    },
    async sendMessage(chatId, { clientId, text, when, setup: own }) {
      if (!talks.has(chatId)) {
        const now = Date.now();
        const row: ConversationListItem = {
          id: chatId, title: text, flowId: null, createdAt: now, updatedAt: now, lastUserMessageAt: now, status: 'completed',
        };
        talks.set(chatId, { row, setup: own ?? setup, messages: [], seq: 0 });
      }
      say(chatId, { id: clientId, role: 'user', content: text });
      say(chatId, { id: `answer-${clientId}`, role: 'assistant', content: `${talks.get(chatId)!.setup.answerer.name}: ${text}` });
      const entry: OutboxEntry = { clientId, text, when, state: 'delivered', acceptedAt: Date.now() };
      return { at: { chat: talks.get(chatId)!.seq }, entry };
    },
    async changeSetup(chatId, next) {
      const talk = talks.get(chatId)!;
      talk.setup = next;
      talk.seq += 1;
      open?.handlers.onWord({ type: 'setup', data: { chat: chatId, from: talk.seq - 1, seq: talk.seq, setup: next } });
      return { at: { chat: talk.seq } };
    },
    stream({ chat }, handlers) {
      const own = { chat, handlers };
      open = own;
      void Promise.resolve().then(() => handlers.onWord({
        type: 'hello',
        data: { life: 'demo', pingEvery: 0, now: Date.now(), from: at(chat === undefined ? 0 : talks.get(chat)?.seq) },
      }));
      return () => { if (open === own) open = undefined; };
    },
  };
  return api as ChatPageApi;
}
