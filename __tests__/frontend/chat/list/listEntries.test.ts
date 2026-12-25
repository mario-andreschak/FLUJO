import { entriesOf, heldEntries, type GroupBy, type ListEntry } from '@/frontend/chat/list/listEntries';
import { layoutOf, rowsBetween, shiftOf } from '@/frontend/chat/list/listLayout';
import { compareChats, type ChatHelper, type ConversationListItem } from '@/shared/types/chatPage';

const now = new Date(2026, 11, 23, 15).getTime();
const today = new Date(2026, 11, 23).getTime();
const chat = (id: string, at: number, more: Partial<ConversationListItem> = {}): ConversationListItem => ({
  id, title: id, flowId: null, status: 'completed', createdAt: at, updatedAt: at, ...more,
});

function groups(chats: ConversationListItem[], by: GroupBy = 'day') {
  const rows = new Map(chats.map(row => [row.id, row]));
  const order = [...chats].sort(compareChats).map(row => row.id);
  const entries = entriesOf({ order, foundIn: [], rows, by, startOfToday: today, hasTwoLines: () => false });
  const found: Array<[string, string[]]> = [];
  for (const { id, group } of entries) {
    if (found.at(-1)?.[0] !== group.key) found.push([group.key, []]);
    found.at(-1)![1].push(id);
  }
  return found;
}

describe('the groups of the list', () => {
  it('are what needs you, what works, what is pinned, then the days and the months', () => {
    expect(groups([
      chat('last year', new Date(2025, 11, 30).getTime()),
      chat('november 1', new Date(2026, 10, 1).getTime()),
      chat('november 30', new Date(2026, 10, 30).getTime()),
      chat('this week', new Date(2026, 11, 17, 1).getTime()),
      chat('yesterday', new Date(2026, 11, 22, 23, 59).getTime()),
      chat('midnight', today),
      chat('pinned', new Date(2020, 1, 1).getTime(), { pinned: true }),
      chat('works', now, { status: 'running' }),
      chat('asks', now, { waitingFor: 'question' }),
    ])).toEqual([
      ['needs-you', ['asks']],
      ['working', ['works']],
      ['pinned', ['pinned']],
      ['today', ['midnight']],
      ['yesterday', ['yesterday']],
      ['week', ['this week']],
      ['month 2026-10', ['november 30', 'november 1']],
      ['month 2025-11', ['last year']],
    ]);
  });

  it('by folder stand in the order of their newest chat, with the chats without a folder at the end', () => {
    const folder = (name: string) => ({ folder: { name, path: `/work/${name}` } });
    expect(groups([
      chat('a1', now - 1, folder('a')), chat('b', now - 2, folder('b')), chat('none', now),
      chat('a2', now - 3, folder('a')), chat('asks', now - 9, { ...folder('b'), waitingFor: 'form' }),
    ], 'folder')).toEqual([
      ['needs-you', ['asks']],
      ['folder /work/a', ['a1', 'a2']],
      ['folder /work/b', ['b']],
      ['folder ', ['none']],
    ]);
  });
});

const entry = (id: string, more: Partial<ListEntry> = {}): ListEntry =>
  ({ id, group: { key: 'today', kind: 'today' }, twoLines: false, ...more });

describe('the list under the pointer', () => {
  it('keeps every chat where it is, and only takes on chats that come behind all of them', () => {
    const shown = ['a', 'b', 'c'].map(id => entry(id));
    expect(heldEntries(shown, [entry('c'), entry('new'), entry('b', { twoLines: true }), entry('d'), entry('e')]))
      .toEqual([...shown, entry('d'), entry('e')]);
    expect(heldEntries(shown, [entry('c'), entry('a')])).toBe(shown);
    expect(heldEntries([], shown)).toBe(shown);
  });
});

describe('where the rows stand', () => {
  const heights = { heading: 30, oneLine: 30, twoLines: 50 };
  const helper = (id: string, children: ChatHelper[] = []): ChatHelper => ({ ...chat(id, now), children });
  const pinned = { key: 'pinned', kind: 'pinned' } as const;

  it('goes by headings, lines and opened helpers', () => {
    const layout = layoutOf(
      [entry('p', { group: pinned }), entry('a', { twoLines: true }), entry('b')],
      new Map([['a', [helper('h1', [helper('h2')])]]]),
      heights,
    );
    expect(layout.rows.map(({ id, top, height }) => [id, top, height])).toEqual([
      ['p', 30, 30], ['a', 90, 50], ['h1', 140, 30], ['h2', 170, 30], ['b', 200, 30],
    ]);
    expect(layout.rows.map(row => row.helper?.depth)).toEqual([undefined, undefined, 1, 2, undefined]);
    expect(layout.groups.map(({ top, height, chats }) => [top, height, chats])).toEqual([[0, 60, 1], [60, 170, 2]]);
    expect(layout.height).toBe(230);
  });

  it('draws only the rows in view and the one with the focus', () => {
    const layout = layoutOf(Array.from({ length: 10_000 }, (_, index) => entry(`${index}`)), new Map(), heights);
    expect(rowsBetween(layout, 3_000, 3_090).map(row => row.id)).toEqual(['99', '100', '101']);
    expect(rowsBetween(layout, 3_000, 3_090, '5').map(row => row.id)).toEqual(['5', '99', '100', '101']);
    expect(rowsBetween(layout, 3_000, 3_090, '9999').map(row => row.id)).toEqual(['99', '100', '101', '9999']);
    expect(rowsBetween(layout, 3_000, 3_090, 'gone')).toHaveLength(3);
  });

  it('knows how far what the person looks at moved, also when one of the chats went away', () => {
    const before = layoutOf(['a', 'b', 'c', 'd', 'e'].map(id => entry(id)), new Map(), heights);
    const after = layoutOf(['new', 'd', 'a', 'b', 'c', 'e'].map(id => entry(id)), new Map(), heights);
    expect(shiftOf(before, after, 60, 180)).toBe(60);
    expect(shiftOf(before, before, 60, 180)).toBe(0);
    expect(shiftOf(before, layoutOf([], new Map(), heights), 60, 180)).toBe(0);
  });
});
