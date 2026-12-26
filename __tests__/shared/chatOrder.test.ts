/** The order of the chat list: one by one on the page, all at once on the server. */
import { chatGroupOf, compareChats, groupChats, isInChatList, type ConversationListItem } from '@/shared/types/chatPage';

const kinds: Array<Partial<ConversationListItem>> = [
  { status: 'completed' }, { status: 'completed', pinned: true }, { status: 'running' }, { status: 'error', finishedAt: 7 },
  { status: 'completed', waitingFor: 'question', waitingSince: 5 }, { status: 'paused_debug' }, { status: 'error', waitingFor: 'form' },
  { status: 'completed', waitingFor: 'note', waitingSince: 1 },
];
const rows = Array.from({ length: 140 }, (_, at): ConversationListItem => ({
  id: `chat-${(at * 37) % 140}`, title: '', flowId: null, createdAt: 0, updatedAt: (at * 13) % 9,
  ...(at % 3 ? { lastUserMessageAt: (at * 7) % 11 } : {}), ...kinds[at % kinds.length],
}));

it('is the same both ways', () => {
  const groups = groupChats(rows);
  expect(Object.values(groups).flat().map(({ id }) => id)).toEqual([...rows].sort(compareChats).map(({ id }) => id));
  const notes = groups['needs-you'].map(({ waitingFor }) => waitingFor === 'note');
  expect(notes).toEqual([...notes].sort());
  expect(groups.pinned.every(({ pinned }) => pinned)).toBe(true);
});

const chat = (id: string, more: Partial<ConversationListItem>): ConversationListItem => ({ id, title: id, flowId: null, createdAt: 0, updatedAt: 0, ...more });
const inOrder = (...chats: ConversationListItem[]) => [...chats].sort(compareChats).map(({ id }) => id);
const failed = { status: 'error', source: 'chat', waitingFor: 'decision' } as const;

it('begins with what waits for an answer, then what could not finish, the newest first in both', () => {
  expect(inOrder(
    chat('done', { status: 'completed', updatedAt: 99 }),
    chat('failed long ago', { ...failed, waitingSince: 10 }),
    chat('asked long ago', { waitingFor: 'question', waitingSince: 5 }),
    chat('failed now', { ...failed, waitingSince: 90 }),
    chat('asked now', { waitingFor: 'approval', waitingSince: 60 }),
    chat('did it happen?', { status: 'awaiting_tool_approval', waitingFor: 'decision', waitingSince: 20, recovery: { classification: 'interrupted', manualActionRequired: true } as never }),
  )).toEqual(['asked now', 'did it happen?', 'asked long ago', 'failed now', 'failed long ago', 'done']);
});

it('has what works before what is paused', () => {
  expect(inOrder(chat('paused', { status: 'paused_debug', updatedAt: 9 }), chat('works', { status: 'running', updatedAt: 1 }))).toEqual(['works', 'paused']);
});

it('lets a failure step back once it was seen, wherever it comes from, but never a question', () => {
  for (const source of ['chat', 'schedule', 'api'] as const) {
    const run = chat('run', { status: 'error', source, finishedAt: 10 });
    expect(chatGroupOf(run)).toBe('needs-you');
    expect(chatGroupOf({ ...run, seenAt: 10 })).toBe('others');
    expect(chatGroupOf({ ...run, seenAt: 10, pinned: true })).toBe('pinned');
    expect(chatGroupOf({ ...run, seenAt: 10, finishedAt: 11 })).toBe('needs-you');
  }
  expect(chatGroupOf(chat('asks', { waitingFor: 'form', waitingSince: 5, seenAt: 9 }))).toBe('needs-you');
});

it('has the same chats under the filter "Needs you" as in the group, and under "Failed" also those that were seen', () => {
  const chats = [chat('asks', { waitingFor: 'question' }), chat('new', { ...failed, waitingSince: 5 }), chat('seen', { ...failed, waitingSince: 5, seenAt: 5 })];
  const under = (state: 'needs-you' | 'failed') => chats.filter(row => isInChatList(row, { state })).map(({ id }) => id);
  expect(under('needs-you')).toEqual(['asks', 'new']);
  expect(under('failed')).toEqual(['new', 'seen']);
});
