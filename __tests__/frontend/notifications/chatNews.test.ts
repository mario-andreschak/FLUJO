import { createChatNews } from '@/frontend/notifications/chatNews';
import { newsOf } from '@/shared/chat/chatNews';
import type { ConversationListItem } from '@/shared/types/chatPage';

const row = (id: string, finishedAt: number, more: Partial<ConversationListItem> = {}): ConversationListItem => (
  { id, title: `Title of ${id}`, flowId: null, status: 'completed', createdAt: 1, updatedAt: finishedAt, finishedAt, ...more }
);

it('says nothing about what was so before, and tells once about what is new', () => {
  const news = createChatNews();
  expect(news([row('old', 10)])).toEqual([]);
  expect(news([row('old', 10), row('new', 11)])).toEqual([{ state: 'done', at: 11, row: row('new', 11), key: 'new' }]);
  expect(news([row('old', 10), row('new', 11)])).toEqual([]);
  expect(news([row('old', 12), row('new', 11)])).toMatchObject([{ row: { id: 'old' } }]);
});

it('tells of the answers of an automation as the person wants it, and of one that starts often once until they have looked', () => {
  const news = createChatNews();
  news([]);
  const answer = (id: string, finishedAt: number, more: Partial<ConversationListItem> = {}, automation = {}) => row(id, finishedAt, {
    source: 'schedule', plannedExecutionId: 'invoices', automation: { tell: 'always', newest: id, ...automation }, ...more,
  });
  const often = { isFrequent: true } as const;
  expect(news([answer('daily', 5)])).toMatchObject([{ key: 'automation invoices' }]);
  expect(news([answer('next day', 6)])).toHaveLength(1);
  expect(news([answer('quiet', 7, {}, { tell: 'problems' })])).toEqual([]);
  expect(news([answer('trouble', 8, {}, { tell: 'problems', hasTrouble: true })])).toHaveLength(1);
  expect(news([answer('silent', 9, { status: 'error' }, { tell: 'never' })])).toEqual([]);
  expect(news([answer('10:00', 10, {}, often)])).toHaveLength(1);
  expect(news([answer('10:05', 11, {}, often)])).toEqual([]);
  expect(news([answer('10:10', 12, { status: 'error' }, often)])).toMatchObject([{ state: 'failed' }]);
  expect(news([answer('10:15', 13, { seenAt: 14 }, often)])).toEqual([]);
  expect(news([answer('10:20', 15, {}, often)])).toHaveLength(1);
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
  expect(news([waiting])).toEqual([{ state: 'needs-you', at: 6, row: waiting, key: 'automation' }]);
});

it('tells of the answer, and not once more of what the agent wants to remember of it', () => {
  const news = createChatNews();
  news([]);
  const done = row('talk', 5, { waitingFor: 'note', waitingSince: 4 });
  expect(news([done])).toMatchObject([{ row: { id: 'talk' }, state: 'done' }]);
  expect(news([{ ...done, waitingSince: 6 }, row('upkeep', 7, { isMemoryUpkeep: true })])).toEqual([]);
});

it('keeps what it said about an answer as it was while the agent asks to remember something, until the person saw the answer', () => {
  const done = row('talk', 5);
  const asks = { ...done, waitingFor: 'note' as const, waitingSince: 6 };
  expect(newsOf(asks)).toEqual({ ...newsOf(done), row: asks });
  expect(newsOf({ ...asks, seenAt: 5 })).toBeUndefined();
  expect(newsOf(row('put away', 5, { archivedAt: 6 }))).toBeUndefined();
});
