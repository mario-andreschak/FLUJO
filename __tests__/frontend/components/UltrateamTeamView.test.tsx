/**
 * The whole team (#1870, #1880, #1889): the board, the members with Replace, the messages, and the replay of who
 * talked to whom; the chat's team header says when a team cannot be read.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { installChangeStream } from '../../helpers/changeStream';
import type { UltrateamEvent, UltrateamView } from '@/shared/types/ultrateam';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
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

import { UltrateamTeamView } from '@/frontend/components/Ultrateam/UltrateamTeamView';
import TalkGraph from '@/frontend/components/Ultrateam/TalkGraph';
import { messagesOf, type MessageEvent } from '@/frontend/components/Ultrateam/replay';
import { keepUpToDate } from '@/frontend/services/changes';
import { saveAsFile } from '@/frontend/utils/saveAsFile';
import { showDetails } from '../../helpers/showDetails';

jest.mock('@/frontend/services/reach');
jest.mock('@/frontend/utils/saveAsFile', () => ({ saveAsFile: jest.fn() }));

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

type RouteAnswer = { status?: number; body: unknown };
type Route = (init?: RequestInit, query?: URLSearchParams) => RouteAnswer | Promise<RouteAnswer>;
let routes: Record<string, Route>;
const calls: Array<{ url: string; init?: RequestInit }> = [];
let stream: ReturnType<typeof installChangeStream>;

afterEach(() => jest.useRealTimers());

beforeEach(() => {
  stream = installChangeStream();
  window.sessionStorage.clear();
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
    const answer = route ? await route(init, new URLSearchParams(url.split('?')[1])) : { status: 500, body: { error: `no route ${url}` } };
    const status = answer.status ?? 200;
    return { ok: status < 400, status, json: async () => structuredClone(answer.body) } as Response;
  }) as typeof fetch;
});

/** Opens one line of the view, such as "Members (4)" or a member in it. */
const unfold = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name, expanded: false }));
const showMembers = () => unfold(/^Members/);
async function openMember(name: string) {
  await unfold(new RegExp(`^${name}`));
  return screen.getByRole('listitem', { name });
}

describe('the team view', () => {
  it('shows members with their AI and last error, and gives a failed member a fresh agent', async () => {
    render(<UltrateamTeamView teamId={TEAM} />);
    expect(await screen.findByRole('heading', { name: 'Guide team' })).toBeTruthy();
    await showMembers();
    const ana = await screen.findByRole('listitem', { name: 'ana' });
    expect(within(ana).getByText('The last answer did not work.')).toBeTruthy();
    fireEvent.click(within(ana).getByRole('button', { name: 'Details' }));
    expect(within(ana).getByText(/The model provider is down\./)).toBeTruthy();
    expect(within(ana).getByText(/Failed turns in a row: 3/)).toBeTruthy();
    expect(within(ana).getByText(/Earlier agents in this seat: 1/)).toBeTruthy();
    fireEvent.click(within(ana).getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(calls.some((call) => call.init?.method === 'PATCH')).toBe(true));
    const patch = calls.find((call) => call.init?.method === 'PATCH')!;
    expect(JSON.parse(String(patch.init!.body))).toEqual({ action: 'replace-member', name: 'ana' });
    await waitFor(() => expect(within(screen.getByRole('listitem', { name: 'ana' })).queryByText('The last answer did not work.')).toBeNull());
  });

  it('says in plain words that the disk of a member\'s computer is full', async () => {
    routes[`/api/ultrateam/${TEAM}`] = () => ({ body: { team: teamView({ members: teamView().members.map((member) => member.name === 'ana' ? { ...member, lastError: 'ENOSPC: no space left on device, write', lastProblem: 'DISK_FULL' as const } : member) }) } });
    render(<UltrateamTeamView teamId={TEAM} />);
    await showMembers();
    const ana = await screen.findByRole('listitem', { name: 'ana' });
    expect(within(ana).getByText(/the disk is full\. Make some room; FLUJO tries again by itself\./)).toBeTruthy();
    expect(within(ana).queryByText(/ENOSPC/)).toBeNull();
  });

  it('says that the computer of a member is away, by its name and without the words of the program', async () => {
    routes[`/api/ultrateam/${TEAM}`] = () => ({ body: { team: teamView({ members: teamView().members.map((member) => member.name === 'ana' ? { ...member, lastError: 'Lost contact', lastProblem: 'PEER_UNREACHABLE' as const } : member) }) } });
    render(<UltrateamTeamView teamId={TEAM} />);
    await showMembers();
    const ana = await screen.findByRole('listitem', { name: 'ana' });
    expect(within(ana).getByText(/cannot be reached right now\. FLUJO tries again by itself\.$/)).toBeTruthy();
    expect(within(ana).queryByText(/Lost contact/)).toBeNull();
  });

  it('offers only the efforts the chosen AI supports', async () => {
    render(<UltrateamTeamView teamId={TEAM} />);
    await showMembers();
    const boss = await openMember('boss');
    await waitFor(() => expect(calls.some((call) => call.url.startsWith('/api/ultrateam/models'))).toBe(true));
    fireEvent.mouseDown(within(boss).getAllByRole('combobox')[1]);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['The AI’s own setting', 'low', 'high']);
    fireEvent.click(screen.getByRole('option', { name: 'high' }));
    await waitFor(() => expect(calls.some((call) => call.init?.method === 'PATCH')).toBe(true));
    expect(JSON.parse(String(calls.find((call) => call.init?.method === 'PATCH')!.init!.body))).toEqual({ action: 'set-member', name: 'boss', effort: 'high' });
  });

  it('shows its board first, and the messages and who talked to whom when they are opened', async () => {
    render(<UltrateamTeamView teamId={TEAM} />);
    expect(await screen.findByText('Write part one')).toBeTruthy();
    const review = screen.getByRole('group', { name: 'In review' });
    expect(within(review).getByText('Tests are running')).toBeInTheDocument();
    fireEvent.click(within(review).getByRole('button', { name: /^Write part four/ }));
    expect(within(review).getByText('Press “Pause” and then “Go on”, and FLUJO asks you again.')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Accepted' })).getByText('Tests passed')).toBeInTheDocument();
    await unfold(/^Messages \(3\)/);
    expect(await screen.findByText('Part one is ready for review.')).toBeTruthy();
    // A message to everyone is shown once, though the board keeps one row per recipient.
    expect(screen.getAllByText('Thanks, everyone.')).toHaveLength(1);
    expect(screen.queryByTestId('graph')).toBeNull();
    await act(async () => unfold('Who talked to whom'));
    expect(await screen.findByTestId('graph')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });

  it('has no title of its own in a panel that shows it', async () => {
    render(<UltrateamTeamView teamId={TEAM} isUntitled />);
    expect(await screen.findByRole('region', { name: 'Guide team' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Guide team' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('does not let an older refresh undo a newer action on screen', async () => {
    render(<UltrateamTeamView teamId={TEAM} />);
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument();

    let slowStarted = false;
    let answerSlow!: () => void;
    const slow = new Promise<{ body: { team: UltrateamView } }>((resolve) => {
      answerSlow = () => resolve({ body: { team: teamView() } });
    });
    routes[`/api/ultrateam/${TEAM}`] = (init) => {
      if (init?.method === 'PATCH') return { body: { team: teamView({ status: 'paused' }) } };
      slowStarted = true;
      return slow;
    };

    act(() => { void stream.changed('teams'); });
    await waitFor(() => expect(slowStarted).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(await screen.findByRole('button', { name: 'Go on' })).toBeInTheDocument();

    await act(async () => { answerSlow(); await slow; });

    expect(screen.getByRole('button', { name: 'Go on' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  });

  it('goes on by itself after the team could not be read, and then rests', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    const [team, events] = [`/api/ultrateam/${TEAM}`, `/api/ultrateam/${TEAM}/events`].map(path => ({ path, answer: routes[path] }));
    for (const { path } of [team, events]) routes[path] = () => ({ status: 500, body: { error: 'The board is locked.' } });
    render(<UltrateamTeamView teamId={TEAM} />);
    await showDetails();
    expect(screen.getAllByText(/The board is locked\./).length).toBeGreaterThan(0);
    for (const { path, answer } of [team, events]) routes[path] = answer;
    await act(async () => { stream.open()[0].hello(); await jest.advanceTimersByTimeAsync(20_000); });
    expect(screen.queryByText(/The board is locked\./)).toBeNull();
    expect(screen.getByText('Write part one')).toBeInTheDocument();
    const read = calls.length;
    await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
    expect(calls).toHaveLength(read);
    jest.useRealTimers();
  });

  describe('on the board (#1918)', () => {
    const sent = () => calls.filter((call) => call.init?.method === 'PATCH').map((call) => JSON.parse(String(call.init!.body)));
    const job = (column: 'doing' | 'review') => ({ taskId: 'goal', title: 'Write a short guide', assignee: 'boss', reviewer: 'rita', status: 'running', column });
    const answerWith = (view: UltrateamView, made?: string) => {
      routes[`/api/ultrateam/${TEAM}`] = (init) => ({ body: { team: view, ...(init?.method === 'PATCH' ? { task: made ?? JSON.parse(String(init.body)).taskId } : {}) } });
    };
    const changeBoard = async (view: UltrateamView) => {
      answerWith(view);
      await act(async () => stream.changed('teams'));
    };
    const openBoard = async (view: UltrateamView) => {
      answerWith(view);
      render(<UltrateamTeamView teamId={TEAM} />);
      await screen.findByText('Write part one');
    };
    const newLook = { timeout: 8000 };

    it('adds a task for a builder', async () => {
      await openBoard(teamView({ tasks: [job('doing'), ...teamView().tasks] as UltrateamView['tasks'] }));
      fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
      const form = await screen.findByRole('form', { name: 'Add task' });
      fireEvent.change(within(form).getByLabelText('What should be done?'), { target: { value: ' Check the spelling. ' } });
      fireEvent.mouseDown(within(form).getByRole('combobox'));
      expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['ana', 'bea']);
      fireEvent.click(screen.getByRole('option', { name: 'bea' }));
      fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(sent()).toEqual([{
        action: 'add-task', name: 'bea', text: 'Check the spelling.', operationId: expect.any(String),
      }]));
      await waitFor(() => expect(screen.queryByRole('form', { name: 'Add task' })).toBeNull());
    });

    it('reuses the task operation when the first answer is lost', async () => {
      const view = teamView({ tasks: [job('doing'), ...teamView().tasks] as UltrateamView['tasks'] });
      let attempts = 0;
      routes[`/api/ultrateam/${TEAM}`] = (init) => {
        if (init?.method !== 'PATCH') return { body: { team: view } };
        attempts += 1;
        return attempts === 1
          ? { status: 500, body: { error: 'The answer was lost.' } }
          : { body: { team: view } };
      };
      render(<UltrateamTeamView teamId={TEAM} />);
      await screen.findByText('Write part one');
      fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
      const form = await screen.findByRole('form', { name: 'Add task' });
      fireEvent.change(within(form).getByLabelText('What should be done?'), { target: { value: 'Check the spelling.' } });

      fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(screen.getByRole('form', { name: 'Add task' })).toBeInTheDocument();
      await waitFor(() => expect(within(form).getByRole('button', { name: 'Add' })).toBeEnabled());

      fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect(sent()[0].operationId).toMatch(/^[0-9a-f-]{36}$/);
      expect(sent()[1].operationId).toBe(sent()[0].operationId);
    });

    it('closes only the small form with Escape, and keeps what was written until it is sent, also after another page', async () => {
      const view = teamView({ tasks: [job('doing'), ...teamView().tasks] as UltrateamView['tasks'] });
      answerWith(view);
      const onKeyDown = jest.fn();
      const { unmount } = render(<div onKeyDown={onKeyDown}><UltrateamTeamView teamId={TEAM} /></div>);
      const open = async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'Add task' }));
        return screen.findByLabelText('What should be done?');
      };
      fireEvent.change(await open(), { target: { value: 'Check the spelling' } });
      fireEvent.keyDown(screen.getByLabelText('What should be done?'), { key: 'Escape' });
      expect(screen.queryByRole('form', { name: 'Add task' })).toBeNull();
      expect(onKeyDown).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Add task' })).toHaveFocus();
      expect(await open()).toHaveValue('Check the spelling');
      unmount();
      render(<UltrateamTeamView teamId={TEAM} />);
      expect(await open()).toHaveValue('Check the spelling');
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(screen.queryByRole('form', { name: 'Add task' })).toBeNull());
      expect(await open()).toHaveValue('');
    });

    it('shows what was handed in for a task, also after the team was stopped, and lets the team go on', async () => {
      const [first, ...others] = teamView().tasks;
      const stopped = teamView({ status: 'stopped', tasks: [{ ...first, handedIn: 'v1', handIn: { summary: 'Part one is done.', files: [{ path: 'one.md', text: 'Plug it in.' }, { path: 'photo.png' }, { path: 'long.txt' }, { path: 'old.bin' }, { path: 'huge.log' }] } }, ...others] });
      await openBoard(stopped);
      const whole: Record<string, { text?: string; base64?: string }> = {
        'photo.png': { base64: 'UE5H' }, 'long.txt': { text: 'A long story.' }, 'huge.log': { text: Array.from({ length: 100_000 }, (_, line) => `Line ${line}\n`).join('') },
      };
      routes[`/api/ultrateam/${TEAM}`] = (init, query) => {
        const file = query?.get('file');
        const tasks = file ? [{ ...first, handIn: { summary: '', files: [{ path: file, ...whole[file] }] } }, ...others] : stopped.tasks;
        return { body: { team: { ...stopped, tasks } } };
      };
      fireEvent.click(screen.getByText('Write part one'));
      expect(await screen.findByText('Part one is done.')).toBeTruthy();
      await unfold('one.md');
      expect(screen.getByText('Plug it in.')).toBeTruthy();
      expect(calls.some(({ url }) => url.includes('file='))).toBe(false);
      await unfold('long.txt');
      expect(await screen.findByText('A long story.')).toBeTruthy();
      await unfold('photo.png');
      expect(await screen.findByRole('img', { name: 'photo.png' })).toHaveAttribute('src', 'data:image/png;base64,UE5H');
      expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'photo.png');
      await unfold('old.bin');
      expect(await screen.findByText('old.bin (cannot be shown here)')).toBeTruthy();
      await unfold('huge.log');
      expect(await screen.findByText(/^Line 0\n/, { normalizer: (text) => text })).toBeTruthy();
      expect(document.body.textContent).not.toContain('Line 99999');
      fireEvent.click(screen.getByRole('button', { name: 'Download' }));
      expect(saveAsFile).toHaveBeenCalledWith(expect.objectContaining({ size: whole['huge.log'].text!.length }), 'huge.log');
      fireEvent.click(screen.getByRole('button', { name: 'Go on' }));
      await waitFor(() => expect(sent()).toEqual([{ action: 'resume' }]));
    });

    it('offers no new task once the lead handed in the whole job', async () => {
      await openBoard(teamView({ tasks: [job('review'), ...teamView().tasks] as UltrateamView['tasks'] }));
      expect(screen.queryByRole('button', { name: 'Add task' })).toBeNull();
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
      jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
      await openBoard(withJob());
      await choose('Write part one', 'Change the text');
      const textOf = (form: HTMLElement) => within(form).getByLabelText('What should be done?') as HTMLTextAreaElement;
      const before = textOf(await screen.findByRole('form', { name: 'Change the text' }));
      fireEvent.change(before, { target: { value: 'A long new text' } });
      before.setSelectionRange(2, 2);
      fireEvent.mouseUp(before);
      const [first, ...others] = teamView().tasks;
      await changeBoard(withJob([{ ...first, status: 'review', column: 'review' }, ...others]));
      await waitFor(() => expect(within(screen.getByRole('group', { name: 'In review' })).getByText('Write part one')).toBeTruthy(), newLook);
      const now = textOf(screen.getByRole('form', { name: 'Change the text' }));
      expect(now.value).toBe('A long new text');
      expect(now).not.toBe(before);
      expect(document.activeElement).toBe(now);
      expect(now.selectionStart).toBe(2);
    });

    it('sends nothing when nothing was changed, also in a text that ends with a new line', async () => {
      const [first, ...others] = teamView().tasks;
      await openBoard(withJob([{ ...first, problem: 'Explain the setup.\n' }, ...others]));
      await choose('Write part one', 'Change the text');
      fireEvent.submit(await screen.findByRole('form', { name: 'Change the text' }));
      await waitFor(() => expect(screen.queryByRole('form', { name: 'Change the text' })).toBeNull());
      expect(sent()).toEqual([]);
    });

    it('sends only what the person changed, and leaves a newer text of the lead alone', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
      await openBoard(withJob());
      await choose('Write part one', 'Change the text');
      const [first, ...others] = teamView().tasks;
      await changeBoard(withJob([{ ...first, title: 'Newer text of the lead', problem: 'Newer text of the lead' }, ...others]));
      expect(await screen.findByText('Newer text of the lead', {}, newLook)).toBeTruthy();
      const form = screen.getByRole('form', { name: 'Change the text' });
      fireEvent.change(within(form).getByLabelText('Done when'), { target: { value: 'Readers understand it.' } });
      fireEvent.submit(form);
      await waitFor(() => expect(sent()).toEqual([{ action: 'change-task', taskId: 'part-1', acceptance: 'Readers understand it.' }]));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(sent()[1]).toEqual({ action: 'change-task', taskId: 'part-1', acceptance: 'Readers can follow it.' }));
    });

    it('keeps Undo until it worked', async () => {
      await openBoard(withJob());
      await choose('Write part one', 'Take back');
      const answers = routes[`/api/ultrateam/${TEAM}`];
      routes[`/api/ultrateam/${TEAM}`] = (init) => (init?.method === 'PATCH' ? { status: 500, body: { error: 'The board is busy.' } } : answers(init));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await showDetails();
      expect(screen.getByText(/The board is busy\./)).toBeTruthy();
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
      expect(screen.getByRole('button', { name: 'More for Write part one' })).toHaveFocus();
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(sent()[1]).toEqual({ action: 'change-task', taskId: 'part-1', name: 'ana' }));
    });

    it.each(['Give to…', 'Change the text'])('brings the keyboard back to the button that opened "%s"', async (name) => {
      await openBoard(withJob());
      const form = () => screen.findByRole(name === 'Give to…' ? 'group' : 'form', { name });
      const more = screen.getByRole('button', { name: 'More for Write part one' });
      await choose('Write part one', name);
      await waitFor(async () => expect(await form()).toContainElement(document.activeElement as HTMLElement));
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(more).toHaveFocus();

      fireEvent.click(screen.getByText('Write part one'));
      const [button] = within(more.closest('li')!).getAllByRole('button', { name });
      fireEvent.click(button);
      fireEvent.keyDown(await form(), { key: 'Escape' });
      expect(button).toHaveFocus();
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

    it('shows the tests a task has now, and says when the lead took them all away', async () => {
      const [first, ...others] = teamView().tasks;
      const withTests = (task: Partial<UltrateamView['tasks'][number]>) => withJob([{ ...first, changedAt: 1, ...task }, ...others]);
      await openBoard(withTests({ testCommands: ['node --test new.test.mjs'] }));
      expect(screen.getByText(/^part-1 · by ana · 0 of 1 done$/)).toBeTruthy();
      fireEvent.click(screen.getByText('Write part one'));
      expect(await screen.findByRole('heading', { name: 'Tests' })).toBeTruthy();
      expect(screen.getByText('node --test new.test.mjs')).toBeTruthy();
      answerWith(withTests({ changes: [
        { at: 3, what: ['no_tests'], by: { kind: 'member', name: 'boss' }, reason: 'Nothing to run.', testsBefore: ['node --test new.test.mjs'] },
        { at: 2, what: ['tests'], by: { kind: 'member', name: 'boss' }, testsBefore: ['node --test old.test.mjs'] },
      ] }));
      fireEvent.click(screen.getByRole('button', { name: 'Changes' }));
      expect(await screen.findByText(/^no tests any more · by boss · .* · Nothing to run\.$/)).toBeTruthy();
      expect(screen.getByText(/^new tests · by boss · /)).toBeTruthy();
      expect(screen.getByText('Tests: node --test old.test.mjs')).toBeTruthy();
    });

    it('tells the lead about one task', async () => {
      await openBoard(teamView());
      fireEvent.click(screen.getByText('Write part one'));
      const words = await screen.findByLabelText('Tell the lead about this');
      fireEvent.change(words, { target: { value: 'Shorter, please.' } });
      fireEvent.submit(words.closest('form')!);
      await waitFor(() => expect(sent()).toEqual([{ action: 'message', text: 'Shorter, please.', taskId: 'part-1' }]));
    });

    it('keeps a task open, and what the person is writing to the lead about it, when its card moves', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
      await openBoard(teamView());
      fireEvent.click(screen.getByText('Write part one'));
      fireEvent.change(await screen.findByLabelText('Tell the lead about this'), { target: { value: 'Shorter' } });
      const [first, ...others] = teamView().tasks;
      await changeBoard(teamView({ tasks: [{ ...first, status: 'review', column: 'review' }, ...others] }));
      await waitFor(() => expect(within(screen.getByRole('group', { name: 'In review' })).getByText('Write part one')).toBeTruthy(), newLook);
      expect((screen.getByLabelText('Tell the lead about this') as HTMLTextAreaElement).value).toBe('Shorter');
    });
  });

  it('reads its history once, page by page, and after that only what is new, when the team changed', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    const board = Array.from({ length: 5_000 }, () => ({ topic: 'task', type: 'task_updated', at: 'x' }) as unknown as UltrateamEvent);
    const pages: Record<string, { events: UltrateamEvent[]; cursor: string; more: boolean }> = {
      '': { events: [...board, history[0]], cursor: 'one', more: true },
      one: { events: [...board, history[1]], cursor: 'two', more: false },
      two: { events: [history[2]], cursor: 'three', more: false },
    };
    const asked = () => calls.filter((call) => call.url.includes('/events')).map((call) => new URL(call.url, 'http://x').searchParams.get('after') ?? '');
    routes[`/api/ultrateam/${TEAM}/events`] = () => ({ body: pages[asked().at(-1)!] });
    render(<UltrateamTeamView teamId={TEAM} />);
    await unfold(/^Messages/);
    expect(await screen.findByText('Part one is ready for review.')).toBeTruthy();
    expect(screen.getByText('Please write part one.')).toBeTruthy();
    await act(async () => { stream.open()[0].hello(); await jest.advanceTimersByTimeAsync(20_000); });
    expect(asked()).toEqual(['', 'one']);
    await act(async () => { stream.changed('teams'); await jest.advanceTimersByTimeAsync(3_000); });
    expect(await screen.findByText('Thanks, everyone.')).toBeTruthy();
    expect(asked()).toEqual(['', 'one', 'two']);
    jest.useRealTimers();
  });

  it('says when the team or its history cannot be read', async () => {
    routes[`/api/ultrateam/${TEAM}`] = () => ({ status: 500, body: { error: 'The board is locked.' } });
    routes[`/api/ultrateam/${TEAM}/events`] = () => ({ status: 400, body: { error: 'after is a cursor this team gave.' } });
    render(<UltrateamTeamView teamId={TEAM} />);
    await showDetails();
    expect(screen.getByText(/The board is locked\./)).toBeTruthy();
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
    routes[fleetTeam] = async (init) => {
      const read = await hostAnswer(init);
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

  it('says in one line that its machine is away and how the team stood, and then goes on by itself', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    render(<UltrateamTeamView teamId={TEAM} machineId={HOST} />);
    expect(await screen.findByText('Working')).toBeInTheDocument();
    const answer = routes[fleetTeam];
    const away = () => ({ status: 503, body: { problem: { code: 'PEER_UNREACHABLE', message: 'The machine cannot be reached.', detail: 'http://10.0.0.7:4312 ECONNREFUSED', at: '' } } });
    const events = routes[`${fleetTeam}/events`];
    routes[fleetTeam] = routes[`${fleetTeam}/events`] = away;
    stream.changed('fleet');
    await act(async () => { await jest.advanceTimersByTimeAsync(4_000); });
    const line = await screen.findByText(/^Studio PC is not reachable\. This is how it stood: /);
    expect(screen.getAllByRole('alert')).toEqual([line.closest('[role="alert"]')]);
    expect(screen.queryByText('Working')).toBeNull();
    expect(screen.queryByText(/ECONNREFUSED/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(await screen.findByText(/ECONNREFUSED/)).toBeInTheDocument();
    routes[fleetTeam] = answer;
    routes[`${fleetTeam}/events`] = events;
    await act(async () => { await jest.advanceTimersByTimeAsync(4_000); });
    expect(await screen.findByText('Working')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    jest.useRealTimers();
  });

  it('says how the team stood when its machine was away before the page was opened', async () => {
    routes[fleetTeam] = routes[`${fleetTeam}/events`] = () => ({ status: 503, body: { problem: { code: 'PEER_UNREACHABLE', message: 'The machine cannot be reached.', at: '' } } });
    render(<UltrateamTeamView teamId={TEAM} machineId={HOST} title="Guide" lastKnown={{ at: '2026-12-26T08:07:00.000Z', state: 'Not reachable', tasks: { done: 1, total: 3 } }} />);
    expect(await screen.findByText(/^Studio PC is not reachable\. This is how it stood: /)).toBeInTheDocument();
    expect(screen.getByText('Not reachable · 1 of 3 tasks done')).toBeInTheDocument();
  });

  it('says where the team works', async () => {
    routes[fleetTeam] = () => ({ body: { team: teamView({ folder: { path: '/home/me/docs', name: 'docs', branch: 'main' } }) } });
    render(<UltrateamTeamView teamId={TEAM} machineId={HOST} />);
    expect(await screen.findByText('docs · main')).toBeInTheDocument();
  });

  it('reads, changes and replays the team through the Fleet routes, and offers the machines the team\'s machine is linked to', async () => {
    render(<UltrateamTeamView teamId={TEAM} workspace="team-b" machineId={HOST} />);
    expect(await screen.findByRole('heading', { name: 'Guide team' })).toBeTruthy();
    expect(calls.some((call) => call.url === `${fleetTeam}?teamWorkspace=team-b`)).toBe(true);
    await waitFor(() => expect(calls.some((call) => call.url === `${fleetTeam}/events?limit=1000&teamWorkspace=team-b`)).toBe(true));
    expect(calls.some((call) => call.url.startsWith('/api/ultrateam/'))).toBe(calls.some((call) => call.url.startsWith('/api/ultrateam/models')));
    expect(await screen.findByText('Runs on Studio PC')).toBeTruthy();
    await showMembers();
    const ana = await screen.findByRole('listitem', { name: 'ana' });
    expect(ana).toHaveTextContent('Studio PC');
    await waitFor(() => expect(calls.some((call) => call.url === `/api/ultrateam/models?machineId=${HOST}`)).toBe(true));

    fireEvent.mouseDown(within(await openMember('boss')).getAllByRole('combobox')[2]);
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
    await showMembers();
    await waitFor(() => expect(calls.some((call) => call.url === `/api/ultrateam/models?machineId=m_gpubox&through=${HOST}`)).toBe(true));
    expect(calls.some((call) => call.url === '/api/ultrateam/models?machineId=m_gpubox')).toBe(false);
    await showDetails();
    expect(screen.getByText(/The links file is busy\./)).toBeTruthy();
    fireEvent.mouseDown(within(await openMember('boss')).getAllByRole('combobox')[2]);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Studio PC', 'This machine']);
  });

  it('opens a member\'s chat on the machine that holds it, and says when it cannot be opened', async () => {
    routes[fleetTeam] = () => ({ body: { team: teamView({ members: teamView().members.map((member) => member.name === 'bea' ? { ...member, machineId: HERE } : member) }) } });
    render(<UltrateamTeamView teamId={TEAM} workspace="team-b" machineId={HOST} />);
    await showMembers();
    const bea = await openMember('bea');
    expect(within(bea).getByRole('link', { name: 'Open chat' }).getAttribute('href')).toBe('/chat?conversation=c-bea');

    const boss = await openMember('boss');
    expect(within(boss).queryByRole('link', { name: 'Open chat' })).toBeNull();
    fireEvent.click(within(boss).getByRole('button', { name: 'Open chat on Studio PC' }));
    await waitFor(() => expect(popup.location.href).toBe('http://m-studiopc.localhost:4200/?ticket=t1'));
    const opened = calls.find((call) => call.url === `/api/fleet/machines/${HOST}/open`)!;
    expect(opened.init?.method).toBe('POST');
    expect(header(opened.init, 'X-Flujo-Owner-Action')).toBe('1');
    expect(JSON.parse(String(opened.init!.body))).toEqual({ path: '/chat?conversation=c-boss&workspace=team-b' });
    expect(popup.opener).toBeNull();

    routes[`/api/fleet/machines/${HOST}/open`] = () => ({ status: 403, body: { error: 'Forbidden', problem: { message: 'Studio PC does not let this machine open its pages.', action: 'Grant impersonate there.' } } });
    fireEvent.click(within(boss).getByRole('button', { name: 'Open chat on Studio PC' }));
    expect(await within(boss).findByText(/The chat on Studio PC could not be opened\./)).toBeTruthy();
    await showDetails(boss);
    expect(within(boss).getByText(/Studio PC does not let this machine open its pages\./)).toBeTruthy();
    expect(popup.close).toHaveBeenCalled();
  });

  it('opens the chat of a member on a linked machine of a team here on that machine', async () => {
    routes[`/api/ultrateam/${TEAM}`] = () => ({ body: { team: teamView({ members: teamView().members.map((member) => member.name === 'bea' ? { ...member, machineId: 'm_laptop' } : member) }) } });
    routes[`/api/ultrateam/${TEAM}/events`] = () => ({ body: { events: [], cursor: null, more: false } });
    routes['/api/fleet/machines/m_laptop/open'] = () => ({ body: { url: 'http://m-laptop.localhost:4200/?ticket=t2', expiresAt: '' } });
    render(<UltrateamTeamView teamId={TEAM} />);
    await showMembers();
    const bea = await openMember('bea');
    expect(bea).toHaveTextContent('Laptop');
    fireEvent.click(within(bea).getByRole('button', { name: 'Open chat on Laptop' }));
    await waitFor(() => expect(popup.location.href).toBe('http://m-laptop.localhost:4200/?ticket=t2'));
    expect(JSON.parse(String(calls.find((call) => call.url === '/api/fleet/machines/m_laptop/open')!.init!.body))).toEqual({ path: '/chat?conversation=c-bea' });
    expect(within(screen.getByRole('listitem', { name: 'ana' })).getByRole('link', { name: 'Open chat' }).getAttribute('href')).toBe('/chat?conversation=c-ana');
    expect(screen.queryByText(/Runs on/)).toBeNull();
  });

  it('ignores rpc and unrelated machine fleet events while refreshing on swarm events for the team machine', async () => {
    let now = 1_700_000_000_000;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
    let projectTicks = 0;
    const stopProbe = keepUpToDate(() => ['projects'], () => { projectTicks += 1; return true; }, 0);
    try {
      let currentStatus: UltrateamView['status'] = 'working';
      routes[fleetTeam] = () => ({ body: { team: teamView({ status: currentStatus }) } });
      render(<UltrateamTeamView teamId={TEAM} machineId={HOST} />);
      expect(await screen.findByText('Working')).toBeInTheDocument();
      await waitFor(() => expect(stream.open().some((s) => s.url.includes('fleet='))).toBe(true));

      const countTeamReads = () => calls.filter((call) => call.url === fleetTeam).length;
      const readsBefore = countTeamReads();
      const ticksBefore = projectTicks;
      currentStatus = 'paused';
      now += 3_000;

      for (const s of stream.open()) {
        s.say('fleet', { id: 'ev-rpc', at: '2026-12-30T00:00:01Z', kind: 'rpc', toMachineId: HOST, text: 'GET /api/ultrateam' });
        s.say('fleet', { id: 'ev-other-machine', at: '2026-12-30T00:00:02Z', kind: 'swarm', toMachineId: 'm_laptop', swarmId: TEAM, text: 'Changed elsewhere' });
        s.say('fleet', { id: 'ev-other-team', at: '2026-12-30T00:00:03Z', kind: 'swarm', toMachineId: HOST, swarmId: 'team-other', text: 'Changed other team' });
      }
      stream.changed('projects');
      await waitFor(() => expect(projectTicks).toBeGreaterThan(ticksBefore));
      expect(countTeamReads()).toBe(readsBefore);
      expect(screen.getByText('Working')).toBeInTheDocument();

      for (const s of stream.open()) {
        s.say('fleet', { id: 'ev-match', at: '2026-12-30T00:00:04Z', kind: 'swarm', toMachineId: HOST, swarmId: TEAM, text: 'Paused team' });
      }
      expect(await screen.findByText('Paused')).toBeInTheDocument();
      expect(countTeamReads()).toBeGreaterThan(readsBefore);
    } finally {
      stopProbe();
      nowSpy.mockRestore();
    }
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
    render(<TalkGraph team={teamView()} messages={messages} machines={[]} />);
    expect(screen.queryAllByTestId('graph-pulse')).toHaveLength(0);
    expect(screen.getByText(/^Message 1 of 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    step(0);
    step(400);
    expect(screen.getAllByTestId('graph-pulse')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toMatch(/boss to ana[\s\S]*Please write part one\./);
    expect(document.querySelector('[data-node="ana"]')!.getAttribute('data-active')).toBe('true');
    step(950);
    expect(screen.getByText(/^Message 2 of 3/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/ana to boss/);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'From the start' }));
    expect(screen.getByText(/^Message 1 of 3/)).toBeTruthy();
    fireEvent.change(screen.getByRole('slider', { name: 'Replay position' }), { target: { value: 3 } });
    expect(screen.getByText(/^Message 3 of 3/)).toBeTruthy();
    // A message to everyone lights an edge to every other member.
    expect(screen.getByRole('status').textContent).toMatch(/boss to everyone/);
    expect(['ana', 'bea', 'rita'].map((name) => document.querySelector(`[data-node="${name}"]`)!.getAttribute('data-active'))).toEqual(['true', 'true', 'true']);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: '4×' }));
    fireEvent.click(screen.getByRole('button', { name: 'From the start' }));
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    step(1000);
    step(1250);
    expect(screen.getByText(/^Message 2 of 3/)).toBeTruthy();
    step(1500);
    step(1750);
    expect(screen.getByText(/^Message 3 of 3/)).toBeTruthy();
    step(2000);
    step(2250);
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });

  it('groups members by the machine they run on and counts the messages on each edge', () => {
    const team = teamView({ members: teamView().members.map((member) => member.name === 'bea' ? { ...member, machineId: 'laptop-2' } : member) });
    render(<TalkGraph team={team} messages={messagesOf(history)} machines={[{ machineId: 'laptop-2', name: 'Studio laptop', isThis: false } as never]} />);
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

