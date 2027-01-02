/** Which agent with memory a question belongs to: the one in whose chat it was asked, or whose helper asked it. */
import { mattersOfPersonas } from '@/backend/services/pendingInputs/mattersOfPersonas';

const chats = new Map<string, { personaId?: string; parentConversationId?: string }>();
let asked = 0;

jest.mock('@/backend/execution/flow/conversationMarks', () => ({ loadConversationMarks: async () => ({}) }));
jest.mock('@/backend/execution/flow/conversationList', () => ({
  rowMaker: () => () => undefined,
  openChats: async () => ({
    get(id: string) {
      if ((asked += 1) > 1_000) throw new Error('This goes round and round.');
      return chats.get(id);
    },
  }),
}));
jest.mock('@/backend/services/pendingInputs/matterNews', () => ({
  followMatters: async () => ({
    all: () => [...chats.keys()].map(chat => ({ id: `question in ${chat}`, kind: 'question', chat, since: 1, questions: [] })),
  }),
}));

it('finds the agent over its helpers, and comes to an end where two chats name each other as the one that asked', async () => {
  chats.set('talk', { personaId: 'mia' });
  chats.set('helper', { parentConversationId: 'talk' });
  chats.set('helper of the helper', { parentConversationId: 'helper' });
  chats.set('left', { parentConversationId: 'right' });
  chats.set('right', { parentConversationId: 'left' });
  chats.set('itself', { parentConversationId: 'itself' });
  expect([...await mattersOfPersonas({ personas: true })]).toEqual([
    ['mia', ['question in talk', 'question in helper', 'question in helper of the helper']],
  ]);
});
