import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import UsagePage from '@/frontend/components/usage/UsagePage';
import { reach } from '@/frontend/services/reach';
import { dayAfter } from '@/frontend/services/statistics';
import { installChangeStream } from '../../../helpers/changeStream';
import { answers, plan, renderAgain, renderAt, row, summary, TODAY, tokens, usage } from './usageFixtures';

jest.mock('@/frontend/services/reach');

jest.mock('next/navigation', () => jest.requireActual('../../navigationOfTheWindow').navigationOfTheWindow());

const realFetch = global.fetch;
beforeEach(() => { jest.mocked(reach).is.mockReturnValue(true); });
afterEach(() => {
  jest.useRealTimers();
  global.fetch = realFetch;
});

const daily = [
  { date: dayAfter(TODAY, -1), summary: summary({ runs: 1, usage: tokens(200_000) }) },
  { date: TODAY, summary: summary({ runs: 2, usage: tokens(1_000_000) }) },
];
const open = (address = '/statistics') => renderAt(address, <UsagePage />);

it('shows what is left of each plan, what was spent, a bar per day and a row per AI', async () => {
  const asked = answers(() => usage({
    daily,
    costs: [{ id: 'openrouter', name: 'OpenRouter', usd: 3.2, calls: 4 }],
    rows: [
      row('claude', { name: 'Claude', billing: 'subscription', runs: 41, successes: 40, errors: 1, usage: tokens(61_400_000) }),
      row('llama', { name: 'Llama', billing: 'local', runs: 1, cancelled: 1, usage: { ...tokens(0), unreportedCalls: 1 } }),
      row('gpt', { name: 'GPT', billing: 'api', runs: 2, successes: 2, usage: tokens(900), cost: { usd: 3.2, calls: 2 } }),
    ],
  }), [plan('claude', { windows: [
    { id: 'week', label: '10080 minutes', remainingPercent: 41, resetAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
    { id: 'short', label: '300 minutes', remainingPercent: 90, resetAt: null },
  ] })]);
  open();

  expect(await screen.findByRole('heading', { level: 1, name: 'Usage' })).toBeInTheDocument();
  const cards = within(await screen.findByRole('list', { name: 'What is left and what was spent' }));
  expect(cards.getByText('41% left')).toBeInTheDocument();
  expect(cards.getByText(/^full again on /)).toBeInTheDocument();
  expect(cards.getByText('USD 3.20')).toBeInTheDocument();
  expect(cards.getByText('spent · Last 7 days')).toBeInTheDocument();

  const bars = within(screen.getByRole('list', { name: 'Read and written per day' })).getAllByRole('link');
  expect(bars).toHaveLength(7);
  expect(bars[6]).toHaveAccessibleName(/: 1 million tokens$/);
  expect(bars[6]).toHaveAttribute('href', `/statistics?from=${TODAY}&to=${TODAY}`);

  const cells = screen.getAllByRole('row').map(line => within(line).queryAllByRole('cell').map(cell => cell.textContent?.replace(' ', ' ')));
  expect(cells).toEqual([[], ['41', '98%', '61.4M', 'in your plan'], ['1', '–', 'not reported', 'nothing'], ['2', '100%', '900', 'USD 3.20']]);
  expect(screen.getByRole('link', { name: 'Claude' })).toHaveAttribute('href', '/statistics/all?modelId=claude');
  expect(screen.getByRole('link', { name: 'All numbers' })).toHaveAttribute('href', '/statistics/all');
  expect(Object.fromEntries(asked[0].searchParams)).toMatchObject({ view: 'usage', by: 'models', from: dayAfter(TODAY, -6), to: TODAY, sort: 'tokens' });
});

it('omits a number when every row has nothing to report', async () => {
  const notReported = { ...tokens(0), unreportedCalls: 1 };
  answers(() => usage({ daily, rows: [row('llama', { usage: notReported }), row('qwen', { usage: notReported })] }));
  open();
  await screen.findByRole('link', { name: 'llama' });
  expect(screen.queryByRole('columnheader', { name: 'Tokens' })).not.toBeInTheDocument();
  expect(screen.queryByText('not reported')).not.toBeInTheDocument();
});

it('says when records still wait for storage and totals are incomplete', async () => {
  answers(() => usage({ daily, pendingEvents: 2 }));
  open();
  expect(await screen.findByText('2 usage records are waiting for storage. These totals do not include them yet.')).toBeInTheDocument();
});

it('has a column for the cost only where something has one, and says how high the highest bar is', async () => {
  answers(address => usage({ daily, rows: address.searchParams.get('by') === 'flows'
    ? [row('news', { usage: tokens(900), cost: { usd: 0.125, calls: 1 } }), row('mail', { usage: tokens(5) })]
    : [row('gpt', { billing: 'api', usage: tokens(900) })] }));
  open();
  expect(await screen.findByRole('link', { name: 'gpt' })).toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Cost' })).not.toBeInTheDocument();
  expect(screen.queryByText('not reported')).not.toBeInTheDocument();
  expect(screen.getByText('Highest: 1 million tokens')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'By agent' }));
  expect(await screen.findByRole('columnheader', { name: 'Cost' })).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /^news/ })).toHaveTextContent(/USD\s0\.13/);
});

it('has a table by person for whoever may see it, and calls the deleted by their last name', async () => {
  let seesPeople = false;
  const asked = answers(() => usage({
    daily, viewer: { seesPeople, seesEveryWorkspace: seesPeople },
    rows: [row('u_1', { name: 'Ravi' }), row('u_2', { name: 'Ines', isGone: true }), row('workspace-owner', { name: undefined }), row('u_3', { name: undefined })],
  }));
  const { unmount } = open();
  expect(await screen.findByRole('tab', { name: 'By automation' })).toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: 'By person' })).not.toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: 'All workspaces together' })).not.toBeInTheDocument();
  unmount();
  seesPeople = true;
  open();
  fireEvent.click(await screen.findByRole('tab', { name: 'By person' }));
  await waitFor(() => expect(asked.at(-1)!.searchParams.get('by')).toBe('people'));
  await waitFor(() => expect(screen.getAllByRole('rowheader').map(({ textContent }) => textContent)).toEqual(['Ravi', 'Ines (deleted)', 'Nobody signed in', 'Deleted person']));
  expect(screen.getByRole('link', { name: 'Ravi' })).toHaveAttribute('href', '/statistics/all?by=people&personId=u_1');
  fireEvent.click(screen.getByRole('switch', { name: 'All workspaces together' }));
  await waitFor(() => expect(asked.at(-1)!.searchParams.get('workspaces')).toBe('all'));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Ravi' })).not.toBeInTheDocument());
});

it('says which machine pays for an AI of another machine', async () => {
  answers(() => usage({ daily, rows: [
    row('plan', { name: 'Claude · Laptop', billing: 'subscription', paidBy: 'Laptop' }),
    row('key', { name: 'GPT · Laptop', billing: 'api', paidBy: 'Laptop' }),
  ] }), []);
  open();
  await screen.findByRole('link', { name: 'Claude · Laptop' });
  expect(screen.getAllByRole('row').slice(1).map(line => within(line).getAllByRole('cell').at(-1)?.textContent)).toEqual(['in the plan on Laptop', 'paid by Laptop']);
});

it('keeps the days and the table in the address, so Back returns to them', async () => {
  const asked = answers(() => usage({ daily, rows: [row('github', { toolCalls: 5, toolFailures: 1 })] }));
  open();
  fireEvent.click(await screen.findByRole('tab', { name: 'By app' }));
  expect(window.location.search).toBe('?by=apps');
  fireEvent.click(screen.getByRole('button', { name: 'Days: Last 7 days' }));
  expect(screen.getByRole('menuitemradio', { name: 'Last 7 days' })).toBeChecked();
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Last 30 days' }));
  expect(window.location.search).toBe('?by=apps&period=30');
  await waitFor(() => expect(Object.fromEntries(asked.at(-1)!.searchParams)).toMatchObject({ by: 'apps', sort: 'toolCalls', from: dayAfter(TODAY, -29) }));
  await waitFor(() => expect(screen.getByRole('link', { name: 'github' })).toHaveAttribute('href', '/statistics/all?by=apps&period=30&appId=github'));
  expect(screen.getAllByRole('cell').map(cell => cell.textContent)).toEqual(['5', '80%', '0 ms']);
  act(() => window.history.back());
  await waitFor(() => expect(window.location.search).toBe('?by=apps'));
  expect(await screen.findByRole('button', { name: 'Days: Last 7 days' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'By app', selected: true })).toBeInTheDocument();
});

it('takes chosen days in any order', async () => {
  answers(() => usage({ daily }));
  open();
  fireEvent.click(await screen.findByRole('button', { name: /^Days:/ }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Other days…' }));
  fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-02-09' } });
  fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-02-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  expect(window.location.search).toBe('?from=2026-02-01&to=2026-02-09');
});

it('goes from bar to bar with the arrow keys', async () => {
  answers(() => usage({ daily }));
  open();
  const bars = within(await screen.findByRole('list', { name: 'Read and written per day' })).getAllByRole('link');
  expect(bars.map(bar => bar.tabIndex)).toEqual([-1, -1, -1, -1, -1, -1, 0]);
  bars[6].focus();
  fireEvent.keyDown(bars[6], { key: 'ArrowLeft' });
  expect(bars[5]).toHaveFocus();
  fireEvent.keyDown(bars[5], { key: 'Home' });
  expect(bars[0]).toHaveFocus();
});

it('leads to a chat when there are no numbers yet, and still shows the plans', async () => {
  answers(() => usage({ firstDay: null, total: summary() }), [plan('claude', { status: 'unknown', reason: 'usage-permission' })]);
  open();
  expect(await screen.findByRole('heading', { name: 'No numbers yet' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Start a chat' })).toHaveAttribute('href', '/chat');
  expect(screen.getByRole('button', { name: /: Why\?$/ })).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('offers everything since the first day when the chosen days are quiet', async () => {
  answers(() => usage({ total: summary() }));
  open('/statistics?by=apps&period=today');
  expect(await screen.findByRole('link', { name: 'Show everything since the first day' })).toHaveAttribute('href', '/statistics?by=apps&period=all');
});

it('shows 2,000 rows page by page', async () => {
  const page = (from: number) => Array.from({ length: 1_000 }, (_, index) => row(`AI ${from + index}`));
  const asked = answers(address => (address.searchParams.get('view') === 'ranking'
    ? { dimension: 'models', rows: [row('AI 999'), ...page(1_000)] }
    : usage({ rows: page(0), nextCursor: 'after-999' })));
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
  await waitFor(() => expect(screen.getByText('AI 1999')).toBeInTheDocument());
  expect(screen.getAllByText('AI 999')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  expect(asked.at(-1)!.searchParams.get('cursor')).toBe('after-999');
}, 30_000);

async function openAt(time: string) {
  jest.useFakeTimers({ now: new Date(time) });
  const stream = installChangeStream();
  const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const asked = answers(() => usage());
  open();
  await passTime(100);
  return { asked, stream, passTime };
}

describe('while the page stays open', () => {
  it('asks for the numbers again only after something was counted', async () => {
    const { asked, stream, passTime } = await openAt('2026-06-10T12:00:00');
    await stream.quiet(60 * 60_000, passTime);
    expect(asked).toHaveLength(1);
    stream.changed('usage');
    await passTime(100);
    expect(asked).toHaveLength(2);
  });

  it('asks once for the days of the new date after midnight', async () => {
    const { asked, stream, passTime } = await openAt('2026-06-10T23:30:00');
    await stream.quiet(60 * 60_000, passTime);
    expect(asked.map(address => address.searchParams.get('to'))).toEqual(['2026-06-10', '2026-06-11']);
  });
});

it('loses no row when one changes its place between two pages', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  const stream = installChangeStream();
  let isLater = false;
  const line = (from: number) => ['Claude', 'GPT', 'Qwen', 'Llama'].slice(from, from + 2);
  const laterLine = (from: number) => ['Claude', 'Qwen', 'GPT', 'Llama'].slice(from, from + 2);
  const rows = (from: number) => (isLater ? laterLine(from) : line(from)).map(name => row(name));
  answers(address => (address.searchParams.get('view') === 'ranking' ? { dimension: 'models', rows: rows(2) } : usage({ rows: rows(0), nextCursor: 'after-2' })));
  open();
  const names = () => screen.getAllByRole('rowheader').map(cell => cell.textContent);
  fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
  await waitFor(() => expect(names()).toEqual(['Claude', 'GPT', 'Qwen', 'Llama']));
  isLater = true;
  stream.changed('usage');
  await waitFor(() => expect(names()).toEqual(['Claude', 'Qwen', 'GPT', 'Llama']), { timeout: 15_000 });
});

it('returns to the row that led away, with all rows a person had opened', async () => {
  answers(address => (address.searchParams.get('view') === 'ranking' ? { dimension: 'models', rows: [row('Qwen')] } : usage({ rows: [row('Claude')], nextCursor: 'after-1' })));
  const { unmount } = open();
  fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
  const link = await screen.findByRole('link', { name: 'Qwen' });
  link.addEventListener('click', event => event.preventDefault());
  fireEvent.click(link);
  const kept: unknown = window.history.state;
  unmount();
  window.history.replaceState(kept, '');
  const scroll = jest.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
  renderAgain(<UsagePage />);
  expect(await screen.findByRole('link', { name: 'Qwen' })).toHaveFocus();
  expect(scroll).toHaveBeenCalledTimes(1);
  scroll.mockRestore();
});

it('keeps the last number of a plan while it is read again, and offers no excuse for one', async () => {
  const windows = [{ id: 'week', label: '10080 minutes' as const, remainingPercent: 41, resetAt: null }];
  let finish: (plans: ReturnType<typeof plan>[]) => void = () => undefined;
  const checked = new Promise<ReturnType<typeof plan>[]>(resolve => { finish = resolve; });
  answers(() => usage(), [
    plan('claude', { windows, status: 'stale', observedAt: new Date(Date.now() - 3_600_000).toISOString() }),
    plan('codex', { provider: 'codex', status: 'unknown', observedAt: null }),
  ], checked);
  open();
  expect(await screen.findByText('41% left')).toBeInTheDocument();
  expect(screen.getByText('Checking…')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Why\?$/ })).not.toBeInTheDocument();
  expect(screen.queryByText('Outdated')).not.toBeInTheDocument();
  await act(async () => finish([
    plan('claude', { windows: [{ ...windows[0], remainingPercent: 38 }] }), plan('codex', { provider: 'codex', status: 'unknown', reason: 'collection-failed', refreshFailed: true, observedAt: null }),
  ]));
  expect(await screen.findByText('38% left')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Your ChatGPT plan: Why?' })).toBeInTheDocument();
});

it('shows every limit of a plan in the words of its card', async () => {
  answers(() => usage(), [plan('claude', { modelName: 'Claude Opus', windows: [
    { id: 'week', label: '10080 minutes', remainingPercent: 41, resetAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
    { id: 'short', label: '300 minutes', remainingPercent: null, resetAt: null },
    { id: 'opus', label: 'Opus · 10080 minutes', modelFamily: 'opus', remainingPercent: 60, resetAt: null },
  ] })]);
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Your Claude plan: All limits' }));
  const sheet = within(screen.getByRole('dialog', { name: 'Your Claude plan' }));
  const limits = within(sheet.getByRole('list', { name: 'All limits' })).getAllByRole('listitem');
  expect(limits[0]).toHaveTextContent(/^7 days41% left.*full again on /);
  expect(limits[2]).toHaveTextContent(/^Opus · 7 days60% left$/);
  expect(limits[1]).not.toHaveTextContent('%');
  expect(sheet.getByText('Claude Opus')).toBeInTheDocument();
});

it('keeps the numbers it has when reading again fails, and tries again', async () => {
  let isDown = false;
  answers(() => (isDown ? undefined : usage({ rows: [row('Claude')] })));
  open();
  expect(await screen.findByText('Claude')).toBeInTheDocument();
  isDown = true;
  fireEvent.click(screen.getByRole('tab', { name: 'By agent' }));
  expect(await screen.findByText(/may be out of date\..*keeps trying\./)).toBeInTheDocument();
  expect(screen.getByText('Claude')).toBeInTheDocument();
  isDown = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument());
});

it('says so while older days are still being added up', async () => {
  answers(() => usage({ isPreparing: true }));
  open();
  expect(await screen.findByText(/The numbers are right/)).toBeInTheDocument();
});

it('says that it takes longer than usual, and no reason nobody told it', async () => {
  jest.useFakeTimers();
  try {
    answers(() => new Promise(() => undefined));
    open();
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole('progressbar', { name: 'Reading the numbers' })).toBeInTheDocument();
    expect(screen.queryByText(/taking longer than usual/)).not.toBeInTheDocument();
    await act(() => jest.advanceTimersByTimeAsync(4_000));
    expect(screen.getByText(/taking longer than usual/)).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

it('says when days are counted in world time', async () => {
  answers(() => usage({ timeZone: 'Known/ByTheServer' }));
  open();
  expect(await screen.findByText(/^Days are counted in world time/)).toBeInTheDocument();
});

it('shows the numbers and says so when the plans cannot be read', async () => {
  answers(() => usage({ rows: [row('Claude')] }), 'unreadable');
  open();
  expect(await screen.findByText(/^What is left of the plan could not be read/)).toBeInTheDocument();
  expect(screen.getByText('Claude')).toBeInTheDocument();
});

it('finds a row that is on none of the open pages, and leaves the typed words to nobody else', async () => {
  const isFound = (address: URL) => address.searchParams.get('search') === 'needle';
  const asked = answers(address => (address.searchParams.get('view') !== 'ranking' ? usage({ daily, rows: [row('Claude')], nextCursor: 'after-1' })
    : { dimension: 'models', rows: isFound(address) ? [row('ai-900', { name: 'The needle' })] : [] }));
  open();
  fireEvent.change(await screen.findByRole('searchbox', { name: 'Search' }), { target: { value: 'needle' } });
  const found = await screen.findByRole('link', { name: 'The needle' });
  expect(found).toHaveAttribute('href', '/statistics/all?modelId=ai-900');
  expect(screen.queryByRole('link', { name: 'Claude' })).not.toBeInTheDocument();
  expect(window.location.search).toBe('?search=needle');
  expect(Object.fromEntries(asked.at(-1)!.searchParams)).toMatchObject({ view: 'ranking', dimension: 'models', sort: 'tokens' });

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'nobody' } });
  expect(await screen.findByText('Nothing found on these days.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'By app' }));
  expect(window.location.search).toBe('?by=apps');
});

it('has no search above a few rows', async () => {
  answers(() => usage({ daily, rows: [row('Claude'), row('GPT')] }));
  open();
  await screen.findByRole('link', { name: 'Claude' });
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
});

it('keeps the height of a card when the first check of a plan fails, so the page does not move', async () => {
  const height = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(140);
  let fail = (_answer: 'unreadable') => undefined as void;
  answers(() => usage({ daily }), [plan('claude', { status: 'unknown', observedAt: null, windows: [] })], new Promise<never>((_resolve, reject) => { fail = () => reject(new Error('away')); }));
  open();
  const card = await screen.findByRole('listitem', { name: /Claude/ });
  await within(card).findByText('checking', { exact: false });
  await act(async () => fail('unreadable'));
  await waitFor(() => expect(within(card).queryByText('checking', { exact: false })).not.toBeInTheDocument());
  expect(card).toHaveStyle({ minHeight: '140px' });
  height.mockRestore();
});
