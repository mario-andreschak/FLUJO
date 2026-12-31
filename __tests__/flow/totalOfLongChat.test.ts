import { removeFromChat } from '@/backend/execution/flow/removeFromChat';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';

const used = (tokens: number) => ({ promptTokens: tokens, completionTokens: 0, totalTokens: tokens, costUsd: 0 });
const answer = (id: string, tokens: number): FlujoChatMessage => ({
  id, role: 'assistant', content: id, timestamp: 1, processNodeId: 'step',
  usage: { promptTokens: tokens, completionTokens: 0, totalTokens: tokens },
} as FlujoChatMessage);

it('takes only what is taken out off the total of a long chat, whose older part is not at hand', () => {
  const [kept, gone] = [answer('kept', 300), answer('gone', 200)];
  const state = { messages: [kept, gone], usage: { ...used(5_000_000), byNode: { step: used(5_000_000) } } } as unknown as SharedState;
  removeFromChat(state, [kept], [gone]);
  expect(state.usage).toMatchObject({ totalTokens: 4_999_800, byNode: { step: { totalTokens: 4_999_800 } } });
});
