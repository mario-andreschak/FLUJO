import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import AllNumbersPage from '@/frontend/components/usage/all/AllNumbersPage';
import { aggregate, answers, renderAt, row, summary } from './usageFixtures';

jest.mock('next/navigation', () => jest.requireActual('../../navigationOfTheWindow').navigationOfTheWindow());

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

const open = (address = '/statistics/all') => renderAt(address, <AllNumbersPage />);
const view = (address: URL) => address.searchParams.get('view');

it('shows the overview: why something failed, and when FLUJO helped along', async () => {
  answers(() => aggregate({ summary: summary({ runs: 3, successes: 2, errors: 1, errorClasses: { rate_limit: 1 }, steering: { empty_reply_retry: 2 } }) }));
  open();
  const cards = within(await screen.findByRole('list', { name: 'The most important numbers' }));
  expect(cards.getByText('67%')).toBeInTheDocument();
  expect(cards.queryByRole('listitem', { name: 'Reused instead of read again' })).not.toBeInTheDocument();
  expect(within(screen.getByRole('table', { name: 'Why something failed' })).getByRole('row')).toHaveTextContent('Limit of the plan or key reached1');
  expect(within(screen.getByRole('table', { name: 'Times FLUJO helped along' })).getByRole('row')).toHaveTextContent('Asked again after an empty answer2');
});

it('shows only what a chosen name did, and everything again without it', async () => {
  const asked = answers(() => aggregate({ rankings: { flows: [row('flow-1', { name: 'Newsletter' })] } }));
  open('/statistics/all?by=flows&show=flows&flowId=flow-1&period=30');
  expect(await screen.findByText('Agent: Newsletter')).toBeInTheDocument();
  expect(asked[0].searchParams.get('flowId')).toBe('flow-1');
  expect(screen.getByRole('link', { name: 'Usage' })).toHaveAttribute('href', '/statistics?by=flows&period=30');
  fireEvent.click(screen.getByRole('button', { name: 'Remove all filters' }));
  expect(window.location.search).toBe('?by=flows&show=flows&period=30');
  expect(screen.queryByText('Agent: Newsletter')).not.toBeInTheDocument();
});

it('asks only for the tables it shows and for the names of what the numbers are limited to', async () => {
  const asked = answers(() => aggregate({ rankings: { apps: [row('files')] } }));
  open('/statistics/all?personId=person-1&status=error');
  fireEvent.click(await screen.findByRole('tab', { name: 'Apps and tools' }));
  expect(await screen.findByRole('table', { name: 'Apps' })).toBeInTheDocument();
  expect(asked.map(({ searchParams }) => searchParams.getAll('rankings'))).toEqual([['people'], ['apps', 'tools', 'people']]);
});

it('says so while older days are still being added up', async () => {
  let isPreparing: true | undefined = true;
  answers(() => aggregate({ isPreparing }));
  const { unmount } = open();
  expect(await screen.findByText(/The numbers are right/)).toBeInTheDocument();
  unmount();
  isPreparing = undefined;
  open();
  await screen.findByRole('tab', { name: 'Overview' });
  expect(screen.queryByText(/The numbers are right/)).not.toBeInTheDocument();
});

it('sorts by a column and keeps that in the address', async () => {
  const asked = answers(() => aggregate({ rankings: { models: [row('claude')] } }));
  open('/statistics/all?show=models');
  fireEvent.click(await screen.findByRole('button', { name: 'Tokens' }));
  expect(window.location.search).toBe('?show=models&sort=tokens&direction=desc');
  await waitFor(() => expect(screen.getByRole('columnheader', { name: 'Tokens' })).toHaveAttribute('aria-sort', 'descending'));
  fireEvent.click(screen.getByRole('button', { name: 'Tokens' }));
  expect(window.location.search).toBe('?show=models&sort=tokens&direction=asc');
  await waitFor(() => expect(asked.at(-1)!.searchParams.get('direction')).toBe('asc'));
});

it('ignores words in an address that name nothing', async () => {
  const asked = answers(() => aggregate());
  open('/statistics/all?sort=beauty&status=wonderful&status=error&show=nowhere');
  expect(await screen.findByRole('tab', { name: 'Overview', selected: true })).toBeInTheDocument();
  expect(asked[0].searchParams.get('sort')).toBeNull();
  expect(asked[0].searchParams.getAll('status')).toEqual(['error']);
});

it('filters in a sheet; each choice counts at once', async () => {
  const asked = answers(() => aggregate());
  open();
  await screen.findByRole('tab', { name: 'Overview' });
  fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
  const sheet = within(screen.getByRole('dialog', { name: 'Filter and sort' }));
  fireEvent.mouseDown(sheet.getByRole('combobox', { name: 'Started by' }));
  fireEvent.click(screen.getByRole('option', { name: 'A time plan' }));
  expect(window.location.search).toBe('?source=schedule');
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  const chat = await sheet.findByRole('combobox', { name: 'Chat' });
  fireEvent.change(chat, { target: { value: 'chat-1, chat-2,, chat-1' } });
  fireEvent.blur(chat);
  expect(window.location.search).toBe('?source=schedule&conversationId=chat-1&conversationId=chat-2');
  await waitFor(() => expect(asked.at(-1)!.searchParams.getAll('conversationId')).toEqual(['chat-1', 'chat-2']));
});

it('finds things by their name, also among all that the filters hide', async () => {
  answers(address => (address.searchParams.has('modelId')
    ? aggregate({ rankings: { models: [row('ai-1', { name: 'Claude' })] } })
    : aggregate({ rankings: { models: [row('ai-1', { name: 'Claude' })], flows: [row('flow-1', { name: 'Newsletter' }), row('flow-2', { name: 'Talk' })] } })));
  open('/statistics/all?modelId=ai-1');
  await screen.findByText('AI: Claude');
  fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }));
  const agent = within(screen.getByRole('dialog', { name: 'Filter and sort' })).getByRole('combobox', { name: 'Agent' });
  await waitFor(() => {
    fireEvent.change(agent, { target: { value: '' } });
    fireEvent.change(agent, { target: { value: 'news' } });
    expect(screen.getByRole('option', { name: 'Newsletter' })).toBeInTheDocument();
  });
  expect(screen.queryByRole('option', { name: 'Talk' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'Newsletter' }));
  expect(window.location.search).toBe('?modelId=ai-1&flowId=flow-1');
  fireEvent.change(agent, { target: { value: 'talk' } });
  fireEvent.blur(agent);
  expect(window.location.search).toBe('?modelId=ai-1&flowId=flow-1&flowId=flow-2');
});

it('says in the chips what the tables say', async () => {
  answers(() => aggregate({ rankings: { machines: [row('this', { name: 'this' })], personas: [row('p-1', { name: 'Lisa' })],
    models: [row('ai-aaaaaa', { name: 'Claude' }), row('ai-bbbbbb', { name: 'Claude' })] } }));
  open('/statistics/all?show=models&machineId=this&personaId=p-1&modelId=ai-bbbbbb');
  expect(await screen.findByText('Machine: This machine')).toBeInTheDocument();
  expect(screen.getByText('Agent with memory: Lisa')).toBeInTheDocument();
  expect(screen.getByText('AI: Claude (bbbbbb)')).toBeInTheDocument();
  expect(screen.getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['Claude (aaaaaa)', 'Claude (bbbbbb)']);
});

it('lists single tool uses page by page and says from which day on there are any', async () => {
  const use = { kind: 'tool', runId: 'run-1', toolId: 'files', outcome: 'timeout', timestamp: '2026-07-28T10:00:00Z', requestBytes: 1_500, durationMs: 90_000 };
  const asked = answers(address => (view(address) === 'detail'
    ? { kind: 'tools', limit: 1, total: 2, recordsFrom: '2026-07-28', filters: {}, range: { from: '', to: '' },
      ...(address.searchParams.has('cursor') ? { rows: [{ ...use, toolId: 'mail', outcome: 'completed' }] } : { rows: [use], nextCursor: 'next' }) }
    : aggregate()));
  open('/statistics/all?flowId=flow-1');
  fireEvent.click(await screen.findByRole('button', { name: 'Single tool uses' }));
  expect(await screen.findByText('files · Took too long')).toBeInTheDocument();
  expect(screen.getByText(/1.5 min · Sent: 1.5 kB/)).toBeInTheDocument();
  expect(screen.getByText(/^Single uses can be shown from Jul 28 on/)).toBeInTheDocument();
  const more = screen.getByRole('button', { name: 'Show more' });
  fireEvent.click(more);
  fireEvent.click(more);
  expect(more).toHaveAttribute('aria-disabled', 'true');
  expect(more).not.toHaveAttribute('disabled');
  expect(await screen.findByText('mail · Done')).toBeInTheDocument();
  expect(screen.getByText('files · Took too long')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  expect(asked.at(-1)!.searchParams.get('flowId')).toBe('flow-1');
  expect(asked.filter(address => address.searchParams.has('cursor'))).toHaveLength(1);
});

it('compares two versions as soon as both are chosen', async () => {
  const versions = [row('flow_abc111111', { name: 'Newsletter', runs: 12 }), row('flow_abc222222', { name: 'Newsletter', runs: 1 })];
  const cohort = { samples: 12, revisionIds: [], range: { from: '', to: '' }, summary: summary() };
  answers(address => (view(address) === 'compare'
    ? { filters: {}, baseline: cohort, candidate: { ...cohort, samples: 1 }, warnings: ['insufficient_candidate_samples'],
      deltas: [{ metric: 'failureRate', baseline: 0.5, candidate: 0.25, absoluteDelta: -0.25, percentDelta: -0.5 }] }
    : aggregate({ rankings: { revisions: versions } })));
  open('/statistics/all?show=compare');
  for (const [label, name] of [['First version', 'Newsletter (111111) · 12 runs'], ['Second version', 'Newsletter (222222) · 1 run']] as const) {
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: label }));
    fireEvent.click(screen.getByRole('option', { name }));
  }
  expect(await screen.findByText('The second version has too few runs for a safe answer.')).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Share of failed runs/ })).toHaveTextContent('50%25%-25%-50%');
});

it('calls a version without a name by the day it was first used, wherever it stands', async () => {
  const unnamed = (id: string, since: string, runs: number) => row(id, { name: undefined, since, runs });
  answers(() => aggregate({ rankings: { revisions: [
    unnamed('rev_a1b2c3', '2026-12-03', 2), unnamed('rev_a7b8c9', '2026-12-05', 3), unnamed('rev_f1f2f3', '2026-12-05', 4), row('rev_d4e5f6', { name: 'Newsletter', runs: 1 }),
  ] } }));
  open('/statistics/all?show=compare&revisionId=rev_a1b2c3');
  expect(await screen.findByText('Version: Version of Dec 3')).toBeInTheDocument();
  const optionsOf = () => screen.getAllByRole('option').map(option => option.textContent);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'First version' }));
  expect(optionsOf()).toEqual([
    'Version of Dec 3 · 2 runs', 'Version of Dec 5 (a7b8c9) · 3 runs', 'Version of Dec 5 (f1f2f3) · 4 runs', 'Newsletter · 1 run',
  ]);
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  fireEvent.click(await screen.findByRole('button', { name: 'Filter and sort' }));
  fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Version' }));
  await waitFor(() => expect(optionsOf()).toEqual(['Version of Dec 5 (a7b8c9)', 'Version of Dec 5 (f1f2f3)', 'Newsletter']));
});

it('looks in all tables of a view, also for what only this page has a word for', async () => {
  const machines = [row('this'), ...Array.from({ length: 11 }, (_, index) => row(`m_${index}`))];
  const asked = answers(address => (view(address) === 'ranking' ? { dimension: 'machines', rows: [row('this')] } : aggregate({ rankings: { machines } })));
  open('/statistics/all?show=machines');
  fireEvent.change(await screen.findByRole('searchbox', { name: 'Search' }), { target: { value: 'this mach' } });
  await waitFor(() => expect(screen.getAllByRole('rowheader').map(({ textContent }) => textContent)).toEqual(['This machine']));
  expect(asked.at(-1)!.searchParams.getAll('search')).toEqual(['this mach', 'this']);
});

it('offers everything when nothing fits the filters', async () => {
  answers(() => aggregate({ summary: summary() }));
  open('/statistics/all?status=error&period=today');
  expect(await screen.findByRole('heading', { name: 'Nothing fits these filters' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Show everything since the first day' })).toHaveAttribute('href', '/statistics/all?period=all');
});

it('leads to a first chat when there are no numbers at all', async () => {
  answers(() => aggregate({ summary: summary(), firstDay: null }));
  open('/statistics/all?period=all');
  expect(await screen.findByRole('heading', { name: 'No numbers yet' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Start a chat' })).toHaveAttribute('href', '/chat');
  expect(screen.queryByRole('link', { name: 'Show everything since the first day' })).not.toBeInTheDocument();
});

it('says so when the numbers below are not those of the last choice', async () => {
  answers(address => (address.searchParams.has('flowId') ? undefined : aggregate({ rankings: { flows: [row('flow-1', { name: 'Newsletter' })] } })));
  open('/statistics/all?show=flows');
  await screen.findByRole('link', { name: 'Newsletter' });
  act(() => window.history.pushState(null, '', '/statistics/all?show=flows&flowId=flow-1'));
  expect(await screen.findByText(/What you see here may be out of date\./)).toBeInTheDocument();
});

it('shows helper call counts and time on the Helpers tab without an untrue 0 tokens column', async () => {
  answers(() => aggregate({
    summary: summary({ subflowCalls: 2 }),
    rankings: {
      subflows: [row('helper-1', {
        name: 'Field Scout',
        subflowCalls: 2,
        subflowDuration: { count: 2, totalMs: 1_400, minMs: 500, maxMs: 900, averageMs: 700, p50Ms: 700, p95Ms: 900 },
      })],
    },
  }));
  open('/statistics/all?show=helpers');
  const helpersTable = await screen.findByRole('table', { name: 'Helpers' });
  expect(within(helpersTable).getByText('Field Scout')).toBeInTheDocument();
  expect(within(helpersTable).queryByRole('columnheader', { name: 'Tokens' })).not.toBeInTheDocument();
});
