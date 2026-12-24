/**
 * The whole team (#1870, #1880, #1889): Members with Replace, the board, the messages, and the graph's replay;
 * the chat's team header and the Waves panel say when a team cannot be read.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { installChangeStream } from '../../helpers/changeStream';
import { translate } from '@/frontend/i18n/core';
import type { UltrateamEvent, UltrateamView } from '@/shared/types/ultrateam';

jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => ({
  t: (key: never, values?: Record<string, string | number>) => translate('en', key, values), locale: 'en',
  formatNumber: String, formatDate: (value: number) => new Date(value).toISOString(),
}) }));

type EdgeView = React.ComponentType<Record<string, unknown>>;
jest.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ReactFlow: ({ nodes, edges, edgeTypes }: { nodes: Array<{ id: string; type: string; width?: number; height?: number; handles?: unknown[]; data: { label: string; active?: boolean } }>; edges: Array<{ id: string; type: string; data: unknown }>; edgeTypes: Record<string, EdgeView> }) => (
    <div data-testid="graph">
      {nodes.map((node) => <div key={node.id} data-node={node.id} data-type={node.type} data-sized={String(node.width !== undefined && node.height !== undefined && (node.type !== 'member' || Boolean(node.handles?.length)))} data-active={String(Boolean(node.data.active))}>{node.data.label}</div>)}
      <svg>{edges.map((edge) => { const View = edgeTypes[edge.type]; return <View key={edge.id} id={edge.id} sourceX={0} sourceY={0} targetX={100} targetY={0} data={edge.data} />; })}</svg>
    </div>
  ),
  BaseEdge: ({ id }: { id: string }) => <path data-edge={id} />,
  Handle: () => null,
  Position: { Top: 'top', Bottom: 'bottom' },
}));

import { UltrateamTeamDialog, UltrateamTeamView } from '@/frontend/components/Ultrateam/UltrateamTeamView';
import { GraphTab } from '@/frontend/components/Ultrateam/GraphTab';
import { messagesOf, type MessageEvent } from '@/frontend/components/Ultrateam/replay';
import UltrateamCard from '@/frontend/components/Chat/UltrateamCard';
import ChatTeamsPanel from '@/frontend/components/Waves/ChatTeamsPanel';

const TEAM = 'team-k1-0123abcd';

function teamView(change: Partial<UltrateamView> = {}): UltrateamView {
  return {
    teamId: TEAM, conversationId: 'chat-1', goal: 'Write a short guide', title: 'Guide team', status: 'working', createdAt: 1,
    members: [
      { name: 'boss', role: 'lead', state: 'waiting', childConversationId: 'c-boss', turns: 3, unread: 0, model: 'smart' },
      { name: 'ana', role: 'builder', state: 'failed', childConversationId: 'c-ana', turns: 4, unread: 0, failures: 3, lastError: 'The model provider is down.', formerOccupants: [{ childConversationId: 'old', reason: 'failed', turns: 3, at: 1 }] },
      { name: 'bea', role: 'builder', state: 'working', childConversationId: 'c-bea', turns: 1, unread: 0, effort: 'high' },
      { name: 'rita', role: 'reviewer', state: 'waiting', childConversationId: 'c-rita', turns: 0, unread: 0 },
    ],
    tasks: [
      { taskId: 'part-1', title: 'Write part one', assignee: 'ana', reviewer: 'rita', status: 'running', column: 'doing', problem: 'Explain the setup.', acceptance: 'Readers can follow it.', checklistItems: [{ content: 'Draft', status: 'completed' }] },
      { taskId: 'part-2', title: 'Write part two', assignee: 'bea', reviewer: 'rita', status: 'accepted', column: 'done', tests: 'passed' },
      { taskId: 'part-3', title: 'Write part three', assignee: 'bea', reviewer: 'rita', status: 'verification', column: 'review', tests: 'running' },
      { taskId: 'part-4', title: 'Write part four', assignee: 'bea', reviewer: 'rita', status: 'verification', column: 'review', tests: 'declined' },
    ],
    messages: [],
    ...change,
  } as UltrateamView;
}

const message = (n: number, from: string, to: string, text: string, audience: 'direct' | 'team' = 'direct'): MessageEvent => ({
  topic: 'message', type: 'message_sent', messageId: `m${n}`, from, to, audience, text, at: `2026-12-20T10:00:0${n}Z`, kind: 'progress',
} as MessageEvent);

const history: UltrateamEvent[] = [
  message(1, 'boss', 'ana', 'Please write part one.'),
  message(2, 'ana', 'boss', 'Part one is ready for review.'),
  { ...message(3, 'boss', 'ana', 'Thanks, everyone.', 'team'), groupId: 'g1' } as MessageEvent,
  { ...message(4, 'boss', 'bea', 'Thanks, everyone.', 'team'), groupId: 'g1' } as MessageEvent,
];

type Route = (init?: RequestInit) => { status?: number; body: unknown };
let routes: Record<string, Route>;
const calls: Array<{ url: string; init?: RequestInit }> = [];

beforeEach(() => {
  calls.length = 0;
  routes = {
    [`/api/ultrateam/${TEAM}`]: (init) => ({ body: { team: init?.method === 'PATCH' ? teamView({ members: teamView().members.map((member) => member.name === 'ana' ? { ...member, state: 'waiting', lastError: undefined } : member) }) : teamView() } }),
    [`/api/ultrateam/${TEAM}/events`]: () => ({ body: { events: history, cursor: 'ue1:end', more: false } }),
    '/api/fleet': () => ({ status: 404, body: { error: 'Not found' } }),
    '/api/ultrateam/models': () => ({ body: { models: [{ id: 'smart', name: 'Smart', efforts: ['low', 'high'] }, { id: 'fast', name: 'Fast', efforts: [] }] } }),
    '/api/ultrateam': () => ({ body: { teams: [teamView()] } }),
  };
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const route = routes[url.split('?')[0]];
    const answer = route ? route(init) : { status: 500, body: { error: `no route ${url}` } };
    const status = answer.status ?? 200;
    return { ok: status < 400, status, json: async () => structuredClone(answer.body) } as Response;
  }) as typeof fetch;
});

describe('the team view', () => {
  it('shows members with their AI and last error, and gives a failed member a fresh agent', async () => {
    render(<UltrateamTeamView teamId={TEAM} />);
    expect(await screen.findByRole('heading', { name: 'Guide team' })).toBeTruthy();
    const ana = await screen.findByRole('listitem', { name: 'ana' });
    expect(within(ana).getByText(/The model provider is down\./)).toBeTruthy();
    expect(within(ana).getByText(/Failed turns in a row: 3/)).toBeTruthy();
    expect(within(ana).getByText(/Earlier agents in this seat: 1/)).toBeTruthy();
    fireEvent.click(within(ana).getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(calls.some((call) => call.init?.method === 'PATCH')).toBe(true));
    const patch = calls.find((call) => call.init?.method === 'PATCH')!;
    expect(JSON.parse(String(patch.init!.body))).toEqual({ action: 'replace-member', name: 'ana' });
    await waitFor(() => expect(within(screen.getByRole('listitem', { name: 'ana' })).queryByText(/The model provider is down\./)).toBeNull());
  });

  it('offers only the efforts the chosen AI supports', async () => {
    render(<UltrateamTeamView teamId={TEAM} />);
    const boss = await screen.findByRole('listitem', { name: 'boss' });
    await waitFor(() => expect(calls.some((call) => call.url.startsWith('/api/ultrateam/models'))).toBe(true));
    fireEvent.mouseDown(within(boss).getAllByRole('combobox')[1]);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['The AI’s own setting', 'low', 'high']);
    fireEvent.click(screen.getByRole('option', { name: 'high' }));
    await waitFor(() => expect(calls.some((call) => call.init?.method === 'PATCH')).toBe(true));
    expect(JSON.parse(String(calls.find((call) => call.init?.method === 'PATCH')!.init!.body))).toEqual({ action: 'set-member', name: 'boss', effort: 'high' });
  });

  it('switches between Members, Board, Messages and Graph', async () => {
    render(<UltrateamTeamView teamId={TEAM} />);
    await screen.findByRole('listitem', { name: 'ana' });
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }));
    expect(await screen.findByText('Write part one')).toBeTruthy();
    expect(screen.getByText('Write part two')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'In review' })).getByText('Tests are running')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'In review' })).getByText('Pause the team and resume it, and FLUJO asks you again.')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Accepted' })).getByText('Tests passed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Messages' }));
    expect(await screen.findByText('Part one is ready for review.')).toBeTruthy();
    // A message to everyone is shown once, though the board keeps one row per recipient.
    expect(screen.getAllByText('Thanks, everyone.')).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Graph' }));
    expect(await screen.findByTestId('graph')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });

  it('reads its history once, page by page, and after that only what is new, when the team changed', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    const stream = installChangeStream();
    const board = Array.from({ length: 5_000 }, () => ({ topic: 'task', type: 'task_updated', at: 'x' }) as unknown as UltrateamEvent);
    const pages: Record<string, { events: UltrateamEvent[]; cursor: string; more: boolean }> = {
      '': { events: [...board, history[0]], cursor: 'one', more: true },
      one: { events: [...board, history[1]], cursor: 'two', more: false },
      two: { events: [history[2]], cursor: 'three', more: false },
    };
    const asked = () => calls.filter((call) => call.url.includes('/events')).map((call) => new URL(call.url, 'http://x').searchParams.get('after') ?? '');
    routes[`/api/ultrateam/${TEAM}/events`] = () => ({ body: pages[asked().at(-1)!] });
    render(<UltrateamTeamView teamId={TEAM} initialTab="messages" />);
    expect(await screen.findByText('Part one is ready for review.')).toBeTruthy();
    expect(screen.getByText('Please write part one.')).toBeTruthy();
    await act(async () => { stream.open()[0].hello(); await jest.advanceTimersByTimeAsync(20_000); });
    expect(asked()).toEqual(['', 'one']);
    await act(async () => { stream.changed('teams'); await jest.advanceTimersByTimeAsync(3_000); });
    expect(await screen.findByText('Thanks, everyone.')).toBeTruthy();
    expect(asked()).toEqual(['', 'one', 'two']);
    jest.useRealTimers();
  });

  it('has no title of its own in a panel, and reads again when the panel says so instead of again and again', async () => {
    jest.useFakeTimers();
    const reads = () => calls.filter(({ url }) => url.endsWith(TEAM)).length;
    const view = (version: number) => <UltrateamTeamView teamId={TEAM} host={{ version }} />;
    const { rerender } = render(view(1));
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByRole('tab', { name: 'Members' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Guide team' })).toBeNull();
    expect(reads()).toBe(1);
    rerender(view(2));
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(reads()).toBe(2);
    jest.useRealTimers();
  });

  it('goes on by itself in a panel after the team could not be read', async () => {
    jest.useFakeTimers();
    const [team, events] = [`/api/ultrateam/${TEAM}`, `/api/ultrateam/${TEAM}/events`].map(path => ({ path, answer: routes[path] }));
    for (const { path } of [team, events]) routes[path] = () => ({ status: 500, body: { error: 'The board is locked.' } });
    render(<UltrateamTeamView teamId={TEAM} host={{ version: 1 }} />);
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getAllByText(/The board is locked\./).length).toBeGreaterThan(0);
    for (const { path, answer } of [team, events]) routes[path] = answer;
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(screen.queryByText(/The board is locked\./)).toBeNull();
    expect(screen.getByRole('listitem', { name: 'ana' })).toBeTruthy();
    const read = calls.length;
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(calls).toHaveLength(read);
    jest.useRealTimers();
  });

  it('reads once more when something changes while it reads', async () => {
    jest.useFakeTimers();
    const answer = routes[`/api/ultrateam/${TEAM}`];
    let isHeld = true;
    const real = global.fetch;
    const held: Array<() => void> = [];
    global.fetch = (async (...args: Parameters<typeof fetch>) => {
      const answered = await real(...args);
      if (isHeld && String(args[0]).endsWith(TEAM)) await new Promise<void>(resolve => { held.push(resolve); });
      return answered;
    }) as typeof fetch;
    const view = (version: number) => <UltrateamTeamView teamId={TEAM} host={{ version }} />;
    const { rerender } = render(view(1));
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    routes[`/api/ultrateam/${TEAM}`] = (init) => {
      const read = answer(init);
      const { team } = read.body as { team: { members: object[] } };
      return { ...read, body: { ...(read.body as object), team: { ...team, members: team.members.slice(0, 1) } } };
    };
    rerender(view(2));
    rerender(view(3));
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    isHeld = false;
    held.forEach(goOn => goOn());
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(calls.filter(({ url }) => url.endsWith(TEAM))).toHaveLength(2);
    jest.useRealTimers();
  });

  describe('on the board (#1918)', () => {
    const sent = () => calls.filter((call) => call.init?.method === 'PATCH').map((call) => JSON.parse(String(call.init!.body)));
    const job = (column: 'doing' | 'review') => ({ taskId: 'goal', title: 'Write a short guide', assignee: 'boss', reviewer: 'rita', status: 'running', column });
    const answerWith = (view: UltrateamView, made?: string) => {
      routes[`/api/ultrateam/${TEAM}`] = (init) => ({ body: { team: view, ...(init?.method === 'PATCH' ? { task: made ?? JSON.parse(String(init.body)).taskId } : {}) } });
    };
    let stream: ReturnType<typeof installChangeStream>;
    beforeEach(() => { stream = installChangeStream(); });
    const teamBecomes = (view: UltrateamView) => {
      answerWith(view);
      act(() => stream.changed('teams'));
    };
    const openBoard = async (view: UltrateamView) => {
      answerWith(view);
      render(<UltrateamTeamView teamId={TEAM} initialTab="board" />);
      await screen.findByText('Write part one');
    };
    const newLook = { timeout: 8000 };

    it('adds a task for a builder', async () => {
      await openBoard(teamView({ tasks: [job('doing'), ...teamView().tasks] as UltrateamView['tasks'] }));
      fireEvent.click(screen.getByRole('button', { name: '+ Add task' }));
      const form = await screen.findByRole('region', { name: 'Add task' });
      fireEvent.change(within(form).getByLabelText('What should be done?'), { target: { value: ' Check the spelling. ' } });
      fireEvent.mouseDown(within(form).getByRole('combobox'));
      expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['ana', 'bea']);
      fireEvent.click(screen.getByRole('option', { name: 'bea' }));
      fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(sent()).toEqual([{ action: 'add-task', name: 'bea', text: 'Check the spelling.' }]));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Add task' })).toBeNull());
    });

    it('offers no new task once the lead handed in the whole job', async () => {
      await openBoard(teamView({ tasks: [job('review'), ...teamView().tasks] as UltrateamView['tasks'] }));
      expect(screen.queryByRole('button', { name: '+ Add task' })).toBeNull();
    });

    const withJob = (tasks = teamView().tasks) => teamView({ tasks: [job('doing'), ...tasks] as UltrateamView['tasks'] });
    const choose = async (task: string, action: string) => {
      fireEvent.click(screen.getByRole('button', { name: `More for ${task}` }));
      fireEvent.click(await screen.findByRole('menuitem', { name: action }));
    };

    it('changes the text of a task, with Undo', async () => {
      await openBoard(withJob());
      await choose('Write part one', 'Change the text');
      const form = await screen.findByRole('form', { name: 'Change the text' });
      const text = within(form).getByLabelText('What should be done?') as HTMLTextAreaElement;
      expect(text.value).toBe('Explain the setup.');
      expect(document.activeElement).toBe(text);
      fireEvent.change(text, { target: { value: 'Explain the setup on Windows. ' } });
      fireEvent.submit(form);
      await waitFor(() => expect(sent()).toEqual([{ action: 'change-task', taskId: 'part-1', text: 'Explain the setup on Windows.' }]));
      expect(await screen.findByText('Text changed: Write part one')).toBeTruthy();
      expect(screen.queryByRole('form', { name: 'Change the text' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(sent()[1]).toEqual({ action: 'change-task', taskId: 'part-1', text: 'Explain the setup.', acceptance: 'Readers can follow it.' }));
    });

    it('keeps what the person is writing, and where, when the card moves to another column', async () => {
      await openBoard(withJob());
      await choose('Write part one', 'Change the text');
      const textOf = (form: HTMLElement) => within(form).getByLabelText('What should be done?') as HTMLTextAreaElement;
      const before = textOf(await screen.findByRole('form', { name: 'Change the text' }));
      fireEvent.change(before, { target: { value: 'A long new text' } });
      before.setSelectionRange(2, 2);
      fireEvent.mouseUp(before);
      const [first, ...others] = teamView().tasks;
      teamBecomes(withJob([{ ...first, status: 'review', column: 'review' }, ...others]));
      await waitFor(() => expect(within(screen.getByRole('group', { name: 'In review' })).getByText('Write part one')).toBeTruthy(), newLook);
      const now = textOf(screen.getByRole('form', { name: 'Change the text' }));
      expect(now.value).toBe('A long new text');
      expect(now).not.toBe(before);
      expect(document.activeElement).toBe(now);
      expect(now.selectionStart).toBe(2);
    }, 15_000);

    it('sends nothing when nothing was changed, also in a text that ends with a new line', async () => {
      const [first, ...others] = teamView().tasks;
      await openBoard(withJob([{ ...first, problem: 'Explain the setup.\n' }, ...others]));
      await choose('Write part one', 'Change the text');
      fireEvent.submit(await screen.findByRole('form', { name: 'Change the text' }));
      await waitFor(() => expect(screen.queryByRole('form', { name: 'Change the text' })).toBeNull());
      expect(sent()).toEqual([]);
    });

    it('sends only what the person changed, and leaves a newer text of the lead alone', async () => {
      await openBoard(withJob());
      await choose('Write part one', 'Change the text');
      const [first, ...others] = teamView().tasks;
      teamBecomes(withJob([{ ...first, title: 'Newer text of the lead', problem: 'Newer text of the lead' }, ...others]));
      expect(await screen.findByText('Newer text of the lead', {}, newLook)).toBeTruthy();
      const form = screen.getByRole('form', { name: 'Change the text' });
      fireEvent.change(within(form).getByLabelText('Done when'), { target: { value: 'Readers understand it.' } });
      fireEvent.submit(form);
      await waitFor(() => expect(sent()).toEqual([{ action: 'change-task', taskId: 'part-1', acceptance: 'Readers understand it.' }]));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(sent()[1]).toEqual({ action: 'change-task', taskId: 'part-1', acceptance: 'Readers can follow it.' }));
    }, 15_000);

    it('keeps Undo until it worked', async () => {
      await openBoard(withJob());
      await choose('Write part one', 'Take back');
      const answers = routes[`/api/ultrateam/${TEAM}`];
      routes[`/api/ultrateam/${TEAM}`] = (init) => (init?.method === 'PATCH' ? { status: 500, body: { error: 'The board is busy.' } } : answers(init));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      expect(await screen.findByText(/The board is busy\./)).toBeTruthy();
      routes[`/api/ultrateam/${TEAM}`] = answers;
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
      expect(sent()).toHaveLength(3);
    });

    it('gives a task to another member, shown with the AI it runs on, and back', async () => {
      await openBoard(withJob());
      await choose('Write part one', 'Give to…');
      const members = await screen.findByRole('group', { name: 'Give to…' });
      expect(within(members).getAllByRole('button').map((button) => button.textContent)).toEqual(['bosslead · Smart', 'beabuilder · Same as the chat', 'Nobody for now', 'Cancel']);
      fireEvent.click(within(members).getByRole('button', { name: /^bea/ }));
      await waitFor(() => expect(sent()).toEqual([{ action: 'change-task', taskId: 'part-1', name: 'bea' }]));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(sent()[1]).toEqual({ action: 'change-task', taskId: 'part-1', name: 'ana' }));
    });

    it('takes a task back and brings it back', async () => {
      const [first, ...others] = teamView().tasks;
      const without = teamView({ tasks: [job('doing'), ...others] as UltrateamView['tasks'], takenBack: [{ ...first, status: 'cancelled' }] });
      await openBoard(withJob());
      answerWith(without);
      await choose('Write part one', 'Take back');
      await waitFor(() => expect(sent()).toEqual([{ action: 'change-task', taskId: 'part-1', takenBack: true }]));
      expect(await screen.findByText('Taken back: Write part one')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Taken back: 1' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Bring back' }));
      await waitFor(() => expect(sent()[1]).toEqual({ action: 'change-task', taskId: 'part-1', takenBack: false }));
    });

    it('offers Undo inside the dialog, where the keyboard and a screen reader reach it', async () => {
      routes[`/api/ultrateam/${TEAM}`] = () => ({ body: { team: withJob() } });
      render(<UltrateamTeamDialog open onClose={() => undefined} teamId={TEAM} initialTab="board" />);
      await screen.findByText('Write part one');
      await choose('Write part one', 'Take back');
      expect(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Undo' })).toBeTruthy();
    });

    it('makes a new task from one that is done, and Undo takes the new one back', async () => {
      await openBoard(withJob());
      fireEvent.click(screen.getByRole('button', { name: 'More for Write part two' }));
      expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Change the text']);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Change the text' }));
      const form = await screen.findByRole('form', { name: 'Change the text' });
      expect(within(form).getByText('This task is done and stays as it is. Your text becomes a new task.')).toBeTruthy();
      fireEvent.change(within(form).getByLabelText('What should be done?'), { target: { value: 'Write part two again' } });
      answerWith(withJob(), 'part-2-2');
      fireEvent.submit(form);
      expect(await screen.findByText('New task made: Write part two again')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(sent()[1]).toEqual({ action: 'change-task', taskId: 'part-2-2', takenBack: true }));
    });

    it('takes back the right one of two new tasks made from the same finished one', async () => {
      await openBoard(withJob());
      for (const made of ['part-2-2', 'part-2-3']) {
        await choose('Write part two', 'Change the text');
        const form = await screen.findByRole('form', { name: 'Change the text' });
        fireEvent.change(within(form).getByLabelText('What should be done?'), { target: { value: `Again ${made}` } });
        answerWith(withJob(), made);
        fireEvent.submit(form);
        await screen.findByText(`New task made: Again ${made}`);
      }
      fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[0]);
      await waitFor(() => expect(sent()[2]).toEqual({ action: 'change-task', taskId: 'part-2-2', takenBack: true }));
    });

    it('lets the person change only the text of the whole job, and nothing once the team is over', async () => {
      await openBoard(withJob());
      fireEvent.click(screen.getByRole('button', { name: 'More for Write a short guide' }));
      expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Change the text']);
    });

    it('offers no change once the team is over, and still shows what was changed', async () => {
      const [first, ...others] = teamView().tasks;
      const over = (task: Partial<UltrateamView['tasks'][number]>) => ({ ...withJob([{ ...first, changedAt: 1, ...task }, ...others]), status: 'stopped' as const });
      await openBoard(over({}));
      expect(screen.queryByRole('button', { name: /^More for/ })).toBeNull();
      fireEvent.click(screen.getByText('Write part one'));
      answerWith(over({ changes: [
        { at: 5, what: ['taken_back'], by: { kind: 'machine', name: 'Laptop' } },
        { at: 4, what: ['assignee'], assignee: 'ana', by: { kind: 'chat' } },
        { at: 3, what: ['assignee'], by: { kind: 'person' } },
        { at: 1, what: ['text'], by: { kind: 'member', name: 'boss' }, reason: 'Too long', before: { problem: 'Explain everything.', acceptance: 'Explain everything.' } },
      ] }));
      expect(calls.some(({ url }) => url.includes('changesOf'))).toBe(false);
      fireEvent.click(await screen.findByRole('button', { name: 'Changes' }));
      expect(await screen.findByText(/^new text · by boss · .* · Too long$/)).toBeTruthy();
      expect(screen.getByText(/ · by you · /)).toBeTruthy();
      expect(screen.getByText(/ · by the AI in the chat · /)).toBeTruthy();
      expect(screen.getByText(/ · from Laptop · /)).toBeTruthy();
      expect(screen.getByText('Explain everything.')).toBeTruthy();
      expect(calls.some(({ url }) => url === `/api/ultrateam/${TEAM}?changesOf=part-1`)).toBe(true);
    });

    it('tells the lead about one task', async () => {
      await openBoard(teamView());
      fireEvent.click(screen.getByText('Write part one'));
      fireEvent.change(await screen.findByLabelText('Tell the lead about this'), { target: { value: 'Shorter, please.' } });
      fireEvent.click(screen.getAllByRole('button', { name: 'Send' })[1]);
      await waitFor(() => expect(sent()).toEqual([{ action: 'message', text: 'Shorter, please.', taskId: 'part-1' }]));
    });

    it('keeps what the person is writing to the lead about a task when its card moves', async () => {
      await openBoard(teamView());
      fireEvent.click(screen.getByText('Write part one'));
      fireEvent.change(await screen.findByLabelText('Tell the lead about this'), { target: { value: 'Shorter' } });
      const [first, ...others] = teamView().tasks;
      teamBecomes(teamView({ tasks: [{ ...first, status: 'review', column: 'review' }, ...others] }));
      await waitFor(() => expect(within(screen.getByRole('group', { name: 'In review' })).getByText('Write part one')).toBeTruthy(), newLook);
      if (!screen.queryByLabelText('Tell the lead about this')) fireEvent.click(screen.getByText('Write part one'));
      expect((await screen.findByLabelText('Tell the lead about this') as HTMLTextAreaElement).value).toBe('Shorter');
    }, 15_000);
  });

  it('says when the team or its history cannot be read', async () => {
    routes[`/api/ultrateam/${TEAM}`] = () => ({ status: 500, body: { error: 'The board is locked.' } });
    routes[`/api/ultrateam/${TEAM}/events`] = () => ({ status: 400, body: { error: 'after is a cursor this team gave.' } });
    render(<UltrateamTeamView teamId={TEAM} />);
    expect(await screen.findByText(/The board is locked\./)).toBeTruthy();
    expect(await screen.findByText(/after is a cursor this team gave\./)).toBeTruthy();
  });
});

describe('a team on another machine (#1894)', () => {
  const HOST = 'm_studiopc';
  const HERE = 'm_thismachine';
  const fleetTeam = `/api/fleet/machines/${HOST}/teams/${TEAM}`;
  const popup = { closed: false, opener: {} as unknown, location: { href: '' }, close: jest.fn() };
  const header = (init: RequestInit | undefined, name: string) => new Headers(init?.headers).get(name);

  beforeEach(() => {
    popup.closed = false; popup.opener = {}; popup.location.href = ''; popup.close.mockClear();
    window.open = jest.fn(() => popup as unknown as Window);
    const hostAnswer = routes[`/api/ultrateam/${TEAM}`];
    routes[fleetTeam] = (init) => {
      const read = hostAnswer(init);
      return { ...read, body: { ...(read.body as object), machines: [{ machineId: HERE, name: 'Mario laptop' }, { machineId: 'm_gpubox', name: 'GPU Box' }] } };
    };
    routes[`${fleetTeam}/events`] = routes[`/api/ultrateam/${TEAM}/events`];
    delete routes[`/api/ultrateam/${TEAM}`];
    delete routes[`/api/ultrateam/${TEAM}/events`];
    routes['/api/fleet'] = () => ({ body: {
      thisMachine: { machineId: HERE },
      machines: [{ machineId: HERE, name: 'Here', isThis: true }, { machineId: HOST, name: 'Studio PC', isThis: false }, { machineId: 'm_laptop', name: 'Laptop', isThis: false }],
    } });
    routes[`/api/fleet/machines/${HOST}/open`] = () => ({ body: { url: 'http://m-studiopc.localhost:4200/?ticket=t1', expiresAt: '' } });
  });

  it('reads, changes and replays the team through the Fleet routes, and offers the machines the team\'s machine is linked to', async () => {
    render(<UltrateamTeamView teamId={TEAM} workspace="team-b" machineId={HOST} />);
    expect(await screen.findByRole('heading', { name: 'Guide team' })).toBeTruthy();
    expect(calls.some((call) => call.url === `${fleetTeam}?teamWorkspace=team-b`)).toBe(true);
    await waitFor(() => expect(calls.some((call) => call.url === `${fleetTeam}/events?limit=1000&teamWorkspace=team-b`)).toBe(true));
    expect(calls.some((call) => call.url.startsWith('/api/ultrateam/'))).toBe(calls.some((call) => call.url.startsWith('/api/ultrateam/models')));
    expect(await screen.findByText('Runs on Studio PC')).toBeTruthy();
    const ana = await screen.findByRole('listitem', { name: 'ana' });
    expect(within(ana).getAllByText('Studio PC').length).toBeGreaterThan(0);
    await waitFor(() => expect(calls.some((call) => call.url === `/api/ultrateam/models?machineId=${HOST}`)).toBe(true));

    fireEvent.mouseDown(within(screen.getByRole('listitem', { name: 'boss' })).getAllByRole('combobox')[2]);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Studio PC', 'This machine', 'GPU Box']);
    fireEvent.click(screen.getByRole('option', { name: 'This machine' }));
    await waitFor(() => expect(calls.some((call) => call.init?.method === 'PATCH')).toBe(true));
    const moved = calls.find((call) => call.init?.method === 'PATCH')!;
    expect(moved.url).toBe(`${fleetTeam}?teamWorkspace=team-b`);
    expect(header(moved.init, 'X-Flujo-Owner-Action')).toBe('1');
    expect(JSON.parse(String(moved.init!.body))).toEqual({ action: 'set-member', name: 'boss', machineId: HERE, model: null, effort: null });

    fireEvent.click(within(screen.getByRole('listitem', { name: 'ana' })).getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(calls.filter((call) => call.init?.method === 'PATCH')).toHaveLength(2));
    expect(JSON.parse(String(calls.filter((call) => call.init?.method === 'PATCH')[1].init!.body))).toEqual({ action: 'replace-member', name: 'ana' });
  });

  it('reads the AIs of a machine only the team\'s machine is linked to through that machine, and says when the team\'s machine cannot name its machines', async () => {
    routes[fleetTeam] = () => ({ body: { team: teamView({ members: teamView().members.map((member) => member.name === 'bea' ? { ...member, machineId: 'm_gpubox' } : member) }), machinesProblem: 'The links file is busy.' } });
    render(<UltrateamTeamView teamId={TEAM} workspace="team-b" machineId={HOST} />);
    expect(await screen.findByRole('listitem', { name: 'bea' })).toBeTruthy();
    await waitFor(() => expect(calls.some((call) => call.url === `/api/ultrateam/models?machineId=m_gpubox&through=${HOST}`)).toBe(true));
    expect(calls.some((call) => call.url === '/api/ultrateam/models?machineId=m_gpubox')).toBe(false);
    expect(await screen.findByText('The linked machines could not be read: The links file is busy.')).toBeTruthy();
    fireEvent.mouseDown(within(screen.getByRole('listitem', { name: 'boss' })).getAllByRole('combobox')[2]);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Studio PC', 'This machine']);
  });

  it('opens a member\'s chat on the machine that holds it, and says when it cannot be opened', async () => {
    routes[fleetTeam] = () => ({ body: { team: teamView({ members: teamView().members.map((member) => member.name === 'bea' ? { ...member, machineId: HERE } : member) }) } });
    render(<UltrateamTeamView teamId={TEAM} workspace="team-b" machineId={HOST} />);
    const bea = await screen.findByRole('listitem', { name: 'bea' });
    expect(within(bea).getByRole('link', { name: 'Open chat' }).getAttribute('href')).toBe('/chat?conversation=c-bea');

    const boss = screen.getByRole('listitem', { name: 'boss' });
    expect(within(boss).queryByRole('link', { name: 'Open chat' })).toBeNull();
    fireEvent.click(within(boss).getByRole('button', { name: 'Open chat' }));
    await waitFor(() => expect(popup.location.href).toBe('http://m-studiopc.localhost:4200/?ticket=t1'));
    const opened = calls.find((call) => call.url === `/api/fleet/machines/${HOST}/open`)!;
    expect(opened.init?.method).toBe('POST');
    expect(header(opened.init, 'X-Flujo-Owner-Action')).toBe('1');
    expect(JSON.parse(String(opened.init!.body))).toEqual({ path: '/chat?conversation=c-boss&workspace=team-b' });
    expect(popup.opener).toBeNull();

    routes[`/api/fleet/machines/${HOST}/open`] = () => ({ status: 403, body: { error: 'Forbidden', problem: { message: 'Studio PC does not let this machine open its pages.', action: 'Grant impersonate there.' } } });
    fireEvent.click(within(boss).getByRole('button', { name: 'Open chat' }));
    expect(await within(boss).findByText('The chat on Studio PC could not be opened: Studio PC does not let this machine open its pages. Grant impersonate there.')).toBeTruthy();
    expect(popup.close).toHaveBeenCalled();
  });

  it('opens the chat of a member on a linked machine of a team here on that machine', async () => {
    routes[`/api/ultrateam/${TEAM}`] = () => ({ body: { team: teamView({ members: teamView().members.map((member) => member.name === 'bea' ? { ...member, machineId: 'm_laptop' } : member) }) } });
    routes[`/api/ultrateam/${TEAM}/events`] = () => ({ body: { events: [], cursor: null, more: false } });
    routes['/api/fleet/machines/m_laptop/open'] = () => ({ body: { url: 'http://m-laptop.localhost:4200/?ticket=t2', expiresAt: '' } });
    render(<UltrateamTeamView teamId={TEAM} />);
    const bea = await screen.findByRole('listitem', { name: 'bea' });
    expect(within(bea).getAllByText('Laptop').length).toBeGreaterThan(0);
    fireEvent.click(within(bea).getByRole('button', { name: 'Open chat' }));
    await waitFor(() => expect(popup.location.href).toBe('http://m-laptop.localhost:4200/?ticket=t2'));
    expect(JSON.parse(String(calls.find((call) => call.url === '/api/fleet/machines/m_laptop/open')!.init!.body))).toEqual({ path: '/chat?conversation=c-bea' });
    expect(within(screen.getByRole('listitem', { name: 'ana' })).getByRole('link', { name: 'Open chat' }).getAttribute('href')).toBe('/chat?conversation=c-ana');
    expect(screen.queryByText(/Runs on/)).toBeNull();
  });
});

describe('the graph replay', () => {
  let frames: Array<(now: number) => void>;
  beforeEach(() => {
    frames = [];
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length; });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());
  const step = (now: number) => act(() => { const next = frames.shift(); next?.(now); });

  it('plays the messages in order, with a pulse on the edge of the message shown, and can pause, restart, seek and speed up', async () => {
    const messages = messagesOf(history);
    render(<GraphTab team={teamView()} messages={messages} machines={[]} />);
    expect(screen.queryAllByTestId('graph-pulse')).toHaveLength(0);
    expect(screen.getByText('Message 1 of 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    step(0);
    step(400);
    expect(screen.getAllByTestId('graph-pulse')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toMatch(/boss to ana[\s\S]*Please write part one\./);
    expect(document.querySelector('[data-node="ana"]')!.getAttribute('data-active')).toBe('true');
    step(950);
    expect(screen.getByText('Message 2 of 3')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/ana to boss/);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'From the start' }));
    expect(screen.getByText('Message 1 of 3')).toBeTruthy();
    fireEvent.change(screen.getByRole('slider', { name: 'Replay position' }), { target: { value: 3 } });
    expect(screen.getByText('Message 3 of 3')).toBeTruthy();
    // A message to everyone lights an edge to every other member.
    expect(screen.getByRole('status').textContent).toMatch(/boss to everyone/);
    expect(['ana', 'bea', 'rita'].map((name) => document.querySelector(`[data-node="${name}"]`)!.getAttribute('data-active'))).toEqual(['true', 'true', 'true']);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: '4×' }));
    fireEvent.click(screen.getByRole('button', { name: 'From the start' }));
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    step(1000);
    step(1250);
    expect(screen.getByText('Message 2 of 3')).toBeTruthy();
    step(1500);
    step(1750);
    expect(screen.getByText('Message 3 of 3')).toBeTruthy();
    step(2000);
    step(2250);
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });

  it('groups members by the machine they run on and counts the messages on each edge', () => {
    const team = teamView({ members: teamView().members.map((member) => member.name === 'bea' ? { ...member, machineId: 'laptop-2' } : member) });
    render(<GraphTab team={team} messages={messagesOf(history)} machines={[{ machineId: 'laptop-2', name: 'Studio laptop', isThis: false } as never]} />);
    expect(screen.getByText('Studio laptop')).toBeTruthy();
    // React Flow hides a node it has no size for and draws no line to a node whose handles it has not measured;
    // this flow keeps no node state, so every node brings its size and every member its handles.
    expect([...document.querySelectorAll('[data-node]')].map((node) => node.getAttribute('data-sized'))).not.toContain('false');
    expect(screen.getByText('This machine')).toBeTruthy();
    expect(document.querySelector('[data-edge="boss->ana"]')).toBeTruthy();
    expect(document.querySelector('[data-edge="boss->bea"]')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
  });
});

describe('the chat\'s team header and the Waves panel', () => {
  it('shows a failed member with Replace, and says when the teams cannot be read', async () => {
    const { unmount } = render(<UltrateamCard conversationId="chat-1" refreshKey="1" />);
    const header = await screen.findByRole('region', { name: 'Ultrateam' });
    expect(within(header).getByText(/ana: .*The model provider is down\./)).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Replace' })).toBeTruthy();
    unmount();
    routes['/api/ultrateam'] = () => ({ status: 500, body: { error: 'The team list is busy.' } });
    render(<UltrateamCard conversationId="chat-1" refreshKey="2" />);
    expect(await screen.findByText(/The team list is busy\./)).toBeTruthy();
  });

  it('has the chat read itself again when the team asks the person something or takes it back (#1965)', async () => {
    const onProgress = jest.fn();
    const asks = (...waitingCalls: string[]) => { routes['/api/ultrateam'] = () => ({ body: { teams: [teamView({ waitingCalls })] } }); };
    asks();
    const { rerender } = render(<UltrateamCard conversationId="chat-1" refreshKey="1" onProgress={onProgress} />);
    await screen.findByRole('region', { name: 'Ultrateam' });
    expect(onProgress).not.toHaveBeenCalled();
    asks('tests-1');
    rerender(<UltrateamCard conversationId="chat-1" refreshKey="2" onProgress={onProgress} />);
    await waitFor(() => expect(onProgress).toHaveBeenCalledTimes(1));
    asks();
    rerender(<UltrateamCard conversationId="chat-1" refreshKey="3" onProgress={onProgress} />);
    await waitFor(() => expect(onProgress).toHaveBeenCalledTimes(2));
  });

  it('the Waves panel opens a team and names a failed read', async () => {
    const { unmount } = render(<ChatTeamsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open team' }));
    expect(await screen.findByRole('tab', { name: 'Graph' })).toBeTruthy();
    unmount();
    routes['/api/ultrateam'] = () => ({ status: 500, body: { error: 'The team list is busy.' } });
    render(<ChatTeamsPanel />);
    expect(await screen.findByText(/The team list is busy\./)).toBeTruthy();
  });
});
