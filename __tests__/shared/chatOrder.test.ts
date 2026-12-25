/** The order of the chat list: one by one on the page, all at once on the server. */
import { compareChats, groupChats, type ConversationListItem } from '@/shared/types/chatPage';

const kinds: Array<Partial<ConversationListItem>> = [
  { status: 'completed' }, { status: 'completed', pinned: true }, { status: 'running' }, { status: 'error' },
  { status: 'completed', waitingFor: 'question', waitingSince: 5 }, { status: 'paused_debug' }, { status: 'error', waitingFor: 'form' },
];
const rows = Array.from({ length: 140 }, (_, at): ConversationListItem => ({
  id: `chat-${(at * 37) % 140}`, title: '', flowId: null, createdAt: 0, updatedAt: (at * 13) % 9,
  ...(at % 3 ? { lastUserMessageAt: (at * 7) % 11 } : {}), ...kinds[at % kinds.length],
}));

it('is the same both ways', () => {
  const groups = groupChats(rows);
  expect(Object.values(groups).flat().map(({ id }) => id)).toEqual([...rows].sort(compareChats).map(({ id }) => id));
  expect(groups['needs-you'].every(({ waitingFor }) => waitingFor)).toBe(true);
  expect(groups.pinned.every(({ pinned }) => pinned)).toBe(true);
});
