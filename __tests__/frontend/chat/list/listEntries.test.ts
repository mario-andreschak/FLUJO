import { countsOf, createPlacing, entriesOf, groupedEntries, heldEntries, isSameList, type GroupShows, type ListEntry } from '@/frontend/chat/list/listEntries';
import { layoutOf, rowsBetween, shiftOf } from '@/frontend/chat/list/listLayout';
import { listGrouping } from '@/frontend/chat/store/listGrouping';
import type { SectionInList } from '@/frontend/chat/store/state';
import { chatGroupIn, type GroupBy } from '@/shared/chat/chatSections';
import { compareChats, type ChatHelper, type ConversationListItem } from '@/shared/types/chatPage';

const now = new Date(2026, 11, 23, 15).getTime();
const today = new Date(2026, 11, 23).getTime();
const chat = (id: string, at: number, more: Partial<ConversationListItem> = {}): ConversationListItem => ({
  id, title: id, flowId: null, status: 'completed', createdAt: at, updatedAt: at, ...more,
});

const entriesFor = (chats: ConversationListItem[], by: GroupBy = 'day') => entriesOf({
  order: [...chats].sort((left, right) => compareChats(left, right, row => chatGroupIn(by, row))).map(row => row.id),
  foundIn: [],
  rows: new Map(chats.map(row => [row.id, row])),
  placeOf: createPlacing({ groupOf: listGrouping(by, today).groupOf, hasTwoLines: () => false }),
});
/** The list as it is drawn, without the headings. */
const rowsFor = (chats: ConversationListItem[], { by, ...shown }: Partial<Parameters<typeof groupedEntries>[1]> & { by?: GroupBy } = {}) => groupedEntries(entriesFor(chats, by), {
  rows: new Map(chats.map(row => [row.id, row])), sections: new Map(), shows: () => 'first', isWhole: true, ...shown,
}).filter(({ heading }) => !heading);

function groups(chats: ConversationListItem[], by: GroupBy = 'day') {
  const found: Array<[string, string[]]> = [];
  for (const { id, group } of rowsFor(chats, { by })) {
    const name = group.kind === by ? group.name ?? '' : group.key;
    if (found.at(-1)?.[0] !== name) found.push([name, []]);
    found.at(-1)![1].push(id);
  }
  return found;
}

it('looks only at the chat that changed, however many there are', () => {
  const chats = Array.from({ length: 1_000 }, (_, index) => chat(`chat ${index}`, now - index));
  const looked: string[] = [];
  const placeOf = createPlacing({ groupOf: listGrouping('day', today).groupOf, hasTwoLines: ({ id }) => looked.push(id) > 0 });
  const place = (list: ConversationListItem[]) =>
    entriesOf({ order: list.map(({ id }) => id), foundIn: [], rows: new Map(list.map(row => [row.id, row])), placeOf });
  const before = place(chats);
  expect(looked).toHaveLength(1_000);
  const after = place(chats.with(500, { ...chats[500], title: 'Renamed' }));
  expect(looked.slice(1_000)).toEqual(['chat 500']);
  expect(after.filter((entry, index) => entry !== before[index]).map(({ id }) => id)).toEqual(['chat 500']);
});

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
      ['month 2026-11', ['november 30', 'november 1']],
      ['month 2025-12', ['last year']],
    ]);
  });

  it('by folder stand in the order of their newest chat, with the chats without a folder at the end', () => {
    const folder = (name: string) => ({ folder: { name, path: `/work/${name}` } });
    expect(groups([
      chat('a1', now - 1, folder('a')), chat('b', now - 2, folder('b')), chat('none', now),
      chat('a2', now - 3, folder('a')), chat('asks', now - 9, { ...folder('b'), waitingFor: 'form' }),
    ], 'folder')).toEqual([
      ['needs-you', ['asks']],
      ['a', ['a1', 'a2']],
      ['b', ['b']],
      ['', ['none']],
    ]);
  });

  it('by automation hold all its runs, and above stand only those that need somebody or work', () => {
    const run = (id: string, minutesAgo: number, more: Partial<ConversationListItem> = {}) => chat(id, now - minutesAgo * 60_000, {
      title: 'Daily', source: 'schedule', plannedExecutionId: 'daily', automation: { tell: 'always', newest: 'run 1' }, ...more,
    });
    expect(groups([
      run('run 1', 1), run('run 2', 2), run('run 3', 3, { pinned: true }), run('asks', 4, { waitingFor: 'question' }), run('works', 5, { status: 'running' }),
      run('weekly', 0, { title: 'Weekly', plannedExecutionId: 'weekly' }), chat('mine', now),
    ], 'automation')).toEqual([
      ['needs-you', ['asks']], ['working', ['works']], ['Weekly', ['weekly']], ['Daily', ['run 1', 'run 2', 'run 3']], ['', ['mine']],
    ]);
  });
});

const failure = (id: string, minutesAgo: number, more: Partial<ConversationListItem> = {}) =>
  chat(id, now - minutesAgo * 60_000, { status: 'error', finishedAt: now - minutesAgo * 60_000, ...more });

describe('the same trouble many times', () => {
  const run = (id: string, minutesAgo: number, more: Partial<ConversationListItem> = {}) =>
    failure(id, minutesAgo, { source: 'schedule', plannedExecutionId: 'hourly', ...more });

  it('is one row for one automation or one agent, never for chats of the person, and those stand first', () => {
    const entries = entriesFor([
      run('run 1', 180), run('run 2', 120), run('run 3', 1), run('other', 60, { plannedExecutionId: 'weekly' }),
      failure('mine 1', 2), failure('mine 2', 3),
      failure('api 1', 4, { source: 'api', flowId: 'shop' }), failure('api 2', 5, { source: 'api', flowId: 'shop' }),
    ]);
    expect(entries.map(({ id, runs }) => runs ?? id)).toEqual([
      'mine 1', 'mine 2', ['run 3', 'run 2', 'run 1'], ['api 1', 'api 2'], 'other',
    ]);
  });

  it('that was seen stands apart from what is new, at its date', () => {
    const seen = { seenAt: now };
    expect(entriesFor([run('new 1', 1), run('new 2', 2), run('seen 1', 3, seen), run('seen 2', 4, seen), run('last week', 6 * 24 * 60, seen)])
      .map(({ group, id, runs }) => [group.key, runs ?? id])).toEqual([
      ['needs-you', ['new 1', 'new 2']], ['today', ['seen 1', 'seen 2']], ['week', 'last week'],
    ]);
  });

  it('is another picture when one more comes', () => {
    const [before, after] = [entriesFor([run('a', 1), run('b', 2)]), entriesFor([run('a', 1), run('b', 2), run('c', 3)])];
    expect(isSameList(before, entriesFor([run('a', 1), run('b', 2)]))).toBe(true);
    expect(isSameList(before, after)).toBe(false);
  });
});

it('what the person began stands before what automations and other programs ask, and notes stand last', () => {
  const asks = (id: string, minutesAgo: number, more: Partial<ConversationListItem> = {}) =>
    chat(id, now, { waitingFor: 'question', waitingSince: now - minutesAgo * 60_000, ...more });
  expect(entriesFor([
    asks('automation', 1, { source: 'schedule', plannedExecutionId: 'daily' }), asks('note', 0, { waitingFor: 'note' }),
    asks('program', 2, { source: 'api' }), failure('mine, failed', 1), asks('mine, new', 30), asks('mine, old', 2 * 24 * 60),
  ]).map(({ id }) => id)).toEqual(['mine, new', 'mine, old', 'mine, failed', 'automation', 'program', 'note']);
});

describe('the groups on top', () => {
  const many = [
    ...Array.from({ length: 40 }, (_, index) => failure(`failed ${index}`, index)),
    ...Array.from({ length: 5 }, (_, index) => chat(`works ${index}`, now - index, { status: 'running' })),
    chat('done', now),
  ];
  const shown = (open: string[] = [], openedChat?: string) =>
    rowsFor(many, { shows: group => open.includes(group) ? 'all' : 'first', openedChat }).map(({ id, all }) => all === undefined ? id : `all ${all}`);

  it('show five and three rows, and how many there are', () => {
    expect(shown()).toEqual([
      'failed 0', 'failed 1', 'failed 2', 'failed 3', 'failed 4', 'all 40', 'works 0', 'works 1', 'works 2', 'all 5', 'done',
    ]);
  });

  it('show all of a group the person opened, and always the opened chat', () => {
    expect(shown(['needs-you'])).toHaveLength(40 + 3 + 1 + 1);
    expect(shown([], 'failed 30').slice(0, 7)).toEqual(['failed 0', 'failed 1', 'failed 2', 'failed 3', 'failed 4', 'failed 30', 'all 40']);
  });

  it('show the last one instead of a line that says there is one more', () => {
    const rowsOf = (count: number) => rowsFor(
      Array.from({ length: count }, (_, index) => chat(`works ${index}`, now - index, { status: 'running' })), { openedChat: 'works 4' },
    ).map(({ id, all }) => all === undefined ? id : `all ${all}`);
    expect(rowsOf(4)).toEqual(['works 0', 'works 1', 'works 2', 'works 3']);
    expect(rowsOf(5)).toEqual(['works 0', 'works 1', 'works 2', 'works 3', 'works 4']);
    expect(rowsOf(6)).toEqual(['works 0', 'works 1', 'works 2', 'works 4', 'all 6']);
  });

  it('are no longer than before when there is nothing to fold', () => {
    expect(rowsFor(many.slice(35, 40))).toHaveLength(5);
  });

  it('hold sixty automations in one that can be closed, those that seldom start in front', () => {
    const automations = Array.from({ length: 60 }, (_, index) => chat(`${100 + index}`, now + index, {
      source: 'schedule', automation: { tell: 'always', newest: `${100 + index}`, ...(index === 7 ? {} : { isFrequent: true }) },
    }));
    const idsWhen = (shows: GroupShows) => rowsFor([...automations, chat('talk', now)], { shows: group => group === 'automations' ? shows : 'first' })
      .map(({ group, id, all }) => [group.key, all ?? id]);
    expect(idsWhen('first')).toEqual([...['107', '100', '101', '102', '103', 60].map(id => ['automations', id]), ['today', 'talk']]);
    expect(idsWhen('none')).toEqual([['today', 'talk']]);
    expect(idsWhen('all')).toHaveLength(61);
  });

  it('of which no chat is loaded are there with their number, and a closed one shows only the opened chat', () => {
    const section = (key: string, newest: number, count: number, isRead = false): [string, SectionInList] => [key, { key, kind: 'month', newest, count, isRead }];
    const sections = new Map([section('today', now, 9), section('week', 0, 1, true), section('month 2026-10', 5, 700), section('month 2026-11', 6, 80)]);
    const chats = [chat('a', now), chat('b', now - 1)];
    const shown = (shows: GroupShows) => groupedEntries(entriesFor(chats), {
      rows: new Map(chats.map(row => [row.id, row])), sections, shows: () => shows, openedChat: 'b', isWhole: false,
    }).map(({ id }) => id);
    expect(shown('first')).toEqual(['heading today', 'a', 'b', 'heading month 2026-11', 'heading month 2026-10']);
    expect(shown('none')).toEqual(['heading today', 'b', 'heading month 2026-11', 'heading month 2026-10']);
    expect(Object.fromEntries(countsOf(entriesFor(chats), sections))).toEqual({ today: 9, 'month 2026-10': 700, 'month 2026-11': 80 });
  });

  it('say whether the work goes on or is paused', () => {
    const kinds = (...statuses: Array<ConversationListItem['status']>) =>
      new Set(entriesFor(statuses.map((status, index) => chat(`${index}`, now, { status }))).map(({ group }) => group.kind));
    expect(kinds('running')).toEqual(new Set(['working']));
    expect(kinds('paused_debug')).toEqual(new Set(['paused']));
    expect(kinds('running', 'paused_debug')).toEqual(new Set(['working-and-paused']));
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
    expect(heldEntries(shown, [entry('a'), entry('runs', { runs: ['new', 'b'] }), entry('d')])).toEqual([...shown, entry('d')]);
  });

  it('takes on the next chats of a group that was not loaded to its end, and everything else only behind all others', () => {
    const inMonth = (id: string, month: string) => entry(id, { group: { key: month, kind: 'month' } });
    const heading = (group: ListEntry['group'], is: ListEntry['heading']) => entry(`heading ${group.key}`, { group, heading: is });
    const [today, may] = [entry('a').group, inMonth('b', 'may').group];
    const shown = [heading(today, 'goes on'), entry('a'), heading(may, 'whole'), inMonth('b', 'may')];
    const next = [inMonth('x', 'june'), heading(today, 'whole'), entry('new'), entry('a'), entry('a2'), heading(may, 'whole'), inMonth('b', 'may'), inMonth('b2', 'may'), inMonth('c', 'april')];
    const held = heldEntries(shown, next);
    expect(held.map(({ id }) => id)).toEqual(['heading today', 'a', 'a2', 'heading may', 'b', 'b2', 'c']);
    expect(held[0].heading).toBe('whole');
  });
});

describe('where the rows stand', () => {
  const heights = { heading: 30, oneLine: 30, twoLines: 50, threeLines: 70 };
  const helper = (id: string, children: ChatHelper[] = []): ChatHelper => ({ ...chat(id, now), children });
  const pinned = { key: 'pinned', kind: 'pinned' } as const;
  const closed: ReadonlySet<string> = new Set();

  it('goes by headings, lines and opened helpers', () => {
    const layout = layoutOf(
      [entry('p', { group: pinned }), entry('a', { twoLines: true }), entry('b')],
      new Map([['a', [helper('h1', [helper('h2')])]]]),
      closed,
      heights,
    );
    expect(layout.rows.map(({ id, top, height }) => [id, top, height])).toEqual([
      ['p', 30, 30], ['a', 90, 50], ['h1', 140, 30], ['h2', 170, 30], ['b', 200, 30],
    ]);
    expect(layout.rows.map(row => row.helper?.depth)).toEqual([undefined, undefined, 1, 2, undefined]);
    expect(layout.groups.map(({ top, height, chats }) => [top, height, chats])).toEqual([[0, 60, 1], [60, 170, 2]]);
    expect(layout.height).toBe(230);
  });

  it('goes by the runs of an opened row too, and counts chats and not rows', () => {
    const entries = [entry('runs', { twoLines: true, runs: ['r1', 'r2', 'r3'] }), entry('a')];
    const layout = layoutOf(entries, new Map(), new Set(['runs']), heights);
    expect(layout.rows.map(({ id, top, runOf }) => [id, top, runOf])).toEqual([
      ['runs', 30, undefined], ['r1', 100, 'runs'], ['r2', 130, 'runs'], ['r3', 160, 'runs'], ['a', 190, undefined],
    ]);
    expect(layout.groups).toMatchObject([{ chats: 4, own: 2, first: 0, end: 5 }]);
    expect(layoutOf(entries, new Map(), closed, heights).rows.map(({ id }) => id)).toEqual(['runs', 'a']);
  });

  it('draws only the rows in view and the one with the focus', () => {
    const layout = layoutOf(Array.from({ length: 10_000 }, (_, index) => entry(`${index}`)), new Map(), closed, heights);
    expect(rowsBetween(layout, 3_000, 3_090).map(row => row.id)).toEqual(['99', '100', '101']);
    expect(rowsBetween(layout, 3_000, 3_090, '5').map(row => row.id)).toEqual(['5', '99', '100', '101']);
    expect(rowsBetween(layout, 3_000, 3_090, '9999').map(row => row.id)).toEqual(['99', '100', '101', '9999']);
    expect(rowsBetween(layout, 3_000, 3_090, 'gone')).toHaveLength(3);
  });

  it('knows how far what the person looks at moved, also when one of the chats went away', () => {
    const before = layoutOf(['a', 'b', 'c', 'd', 'e'].map(id => entry(id)), new Map(), closed, heights);
    const after = layoutOf(['new', 'd', 'a', 'b', 'c', 'e'].map(id => entry(id)), new Map(), closed, heights);
    expect(shiftOf(before, after, 60, 180)).toBe(60);
    expect(shiftOf(before, before, 60, 180)).toBe(0);
    expect(shiftOf(before, layoutOf([], new Map(), closed, heights), 60, 180)).toBe(0);
  });
});
