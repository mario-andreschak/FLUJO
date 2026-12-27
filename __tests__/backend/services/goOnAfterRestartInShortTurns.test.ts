const mockOpenConversationIndex = jest.fn();
jest.mock('flujo-factory/team', () => ({}), { virtual: true });
jest.mock('@/backend/services/mcp', () => ({ mcpService: {} }));
jest.mock('@/backend/execution/flow/runOwner', () => ({
  ...jest.requireActual('@/backend/execution/flow/runOwner'), learnRunOwner: async () => undefined,
}));
jest.mock('@/utils/encryption/secure', () => ({
  ...jest.requireActual('@/utils/encryption/secure'), isEncryptionLocked: async () => false,
}));
jest.mock('@/backend/execution/flow/chatDelivery', () => ({
  ...jest.requireActual('@/backend/execution/flow/chatDelivery'), startChatDelivery: async () => undefined,
}));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  ...jest.requireActual('@/backend/execution/flow/conversationIndex'), openConversationIndex: () => mockOpenConversationIndex(),
}));

import { goOnAfterRestart } from '@/backend/services/pendingInputs/goOnAfterRestart';

it('looks through very many finished chats in short turns', async () => {
  let clock = performance.now();
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
  const rows = new Map(Array.from({ length: 5_000 }, (_item, index) => {
    const id = `finished-${index}`;
    return [id, { id, title: id, status: 'completed', createdAt: index, updatedAt: index }];
  }));
  mockOpenConversationIndex.mockResolvedValue({
    ids: () => rows.keys(),
    get: (id: string) => { clock += 0.02; return rows.get(id); },
  });
  let othersHadATurn = false;
  const observer = setImmediate(() => { othersHadATurn = true; });
  await goOnAfterRestart({ full: false });
  clearImmediate(observer);
  expect(othersHadATurn).toBe(true);
});
