import { createChatNews } from '@/frontend/notifications/chatNews';
import { newsOf } from '@/shared/chat/chatNews';
import type { ConversationListItem } from '@/shared/types/chatPage';

const row = (id: string, finishedAt: number, more: Partial<ConversationListItem> = {}): ConversationListItem => (
  { id, title: `Title of ${id}`, flowId: null, status: 'completed', createdAt: 1, updatedAt: finishedAt, finishedAt, ...more }
);

it('says nothing about what was so before, and tells once about what is new', () => {
  const news = createChatNews();
  expect(news([row('old', 10)])).toEqual([]);
  expect(news([row('old', 10), row('new', 11)])).toEqual([{ chat: 'new', title: 'Title of new', state: 'done', at: 11 }]);
  expect(news([row('old', 10), row('new', 11)])).toEqual([]);
  expect(news([row('old', 12), row('new', 11)])).toMatchObject([{ chat: 'old' }]);
});

it('says nothing about a chat the person has seen in the meantime', () => {
  const news = createChatNews();
  news([]);
  expect(news([row('seen', 5, { seenAt: 6 })])).toEqual([]);
});

it('leaves out helpers and finished automations, but tells when an automation needs the person', () => {
  const news = createChatNews();
  news([]);
  expect(news([row('helper', 5, { parentConversationId: 'main' }), row('automation', 5, { source: 'schedule' })])).toEqual([]);
  const waiting = row('automation', 5, { source: 'schedule', waitingFor: 'decision', waitingSince: 6, waitingText: 'May I send it?' });
  expect(news([waiting])).toEqual([{ chat: 'automation', title: 'Title of automation', state: 'needs-you', at: 6, asks: waiting }]);
});

it('tells of the answer, and not once more of what the agent wants to remember of it', () => {
  const news = createChatNews();
  news([]);
  const done = row('talk', 5, { waitingFor: 'note', waitingSince: 4 });
  expect(news([done])).toMatchObject([{ chat: 'talk', state: 'done' }]);
  expect(news([{ ...done, waitingSince: 6 }, row('upkeep', 7, { isMemoryUpkeep: true })])).toEqual([]);
});

it('keeps what it said about an answer as it was while the agent asks to remember something, until the person saw the answer', () => {
  const done = row('talk', 5);
  const asks = { ...done, waitingFor: 'note' as const, waitingSince: 6 };
  expect(newsOf(asks)).toEqual(newsOf(done));
  expect(newsOf({ ...asks, seenAt: 5 })).toBeUndefined();
  expect(newsOf(row('put away', 5, { archivedAt: 6 }))).toBeUndefined();
});
