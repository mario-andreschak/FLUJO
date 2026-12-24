/** @jest-environment jsdom */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { DetailsPart } from '@/frontend/chat/details/place';
import type { ChatHelper } from '@/shared/types/chatPage';
import { aWhile } from '../chatWindow';
import { chatWithDetails, click, doing } from './detailsPage';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/Chat/DebuggerCanvas', () => ({
  __esModule: true,
  default: ({ isHosted, onStep, breakpoints }: { isHosted: boolean; onStep: () => void; breakpoints: string[] }) => (
    <button onClick={onStep}>{`Debugger ${isHosted ? 'without a frame' : ''} ${breakpoints.join()}`}</button>
  ),
}));
jest.mock('@/frontend/components/Chat/ExecutedFlowPanel', () => ({
  __esModule: true,
  default: ({ flowId, executedNodeIds, onClose }: { flowId: string; executedNodeIds: string[]; onClose?: () => void }) => (
    <p>{`Path of ${flowId}: ${executedNodeIds.join()}${onClose ? ' with a frame' : ''}`}</p>
  ),
}));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(() => jest.useRealTimers());

const section = (name: string | RegExp) => within(screen.getByRole('region', { name }));
const press = (name: string | RegExp, inside: Pick<typeof screen, 'getByRole'> = screen) =>
  click(inside.getByRole('button', { name }));

async function openedAt(part: DetailsPart, prepare: (chat: ReturnType<typeof chatWithDetails>) => void) {
  const chat = chatWithDetails();
  chat.reads.give('goal', { goal: null });
  prepare(chat);
  const page = await chat.show();
  await doing(() => page.details().open({ part }));
  return { ...chat, page };
}

const says = (chat: Awaited<ReturnType<typeof openedAt>>, facts: Parameters<typeof chat.server.event>[1]) =>
  doing(() => chat.server.event('a', facts));

describe('Progress', () => {
  it('shows the goal, takes a change of it, and reads it again only when it is another one', async () => {
    const goal = { id: 'g', conversationId: 'a', text: 'Make it fast', state: 'active', rounds: 2, createdAt: 1, updatedAt: 1, quietRounds: 0, failedRounds: 0 };
    let now: Partial<typeof goal> | null = goal;
    const given: unknown[] = [];
    const chat = await openedAt('progress', ({ reads }) => {
      reads.give('goal', () => ({ goal: now }));
      reads.give('PATCH goal', (sent: unknown) => { given.push(sent); now = { ...goal, state: 'paused' }; return { goal: now }; });
      reads.give('POST goal', (sent: unknown) => { given.push(sent); now = { ...goal, ...(sent as object) }; return { goal: now }; });
      reads.give('DELETE goal', () => { now = null; return { goal: null }; });
    });
    expect(await screen.findByText('Make it fast')).toBeVisible();
    await says(chat, { type: 'message', message: { id: 'm', role: 'assistant', content: 'Still working' } });
    expect(chat.reads.asked.filter(asked => asked === 'GET /v1/chat/conversations/a/goal')).toHaveLength(1);

    await press('Pause');
    expect(await screen.findByRole('button', { name: 'Go on' })).toBeVisible();
    await press('Change');
    fireEvent.change(screen.getByRole('textbox', { name: 'What should be reached?' }), { target: { value: 'Make it faster' } });
    await press('Save');
    expect(await screen.findByText('Make it faster')).toBeVisible();
    expect(given).toEqual([expect.objectContaining({ action: 'pause' }), expect.objectContaining({ text: 'Make it faster' })]);

    now = { ...goal, text: 'Changed by the agent' };
    await says(chat, { type: 'goal:update' });
    expect(await screen.findByText('Changed by the agent')).toBeVisible();
    await press('Remove');
    expect(await screen.findByRole('button', { name: 'Set a goal' })).toBeVisible();
  });

  it('says why a press did not work, where it was pressed, and keeps the rest', async () => {
    await openedAt('progress', ({ reads }) => {
      reads.give('goal', { goal: { id: 'g', text: 'Make it fast', state: 'active', rounds: 1 } });
    });
    await screen.findByText('Make it fast');
    await press('Pause');
    const problem = await screen.findByRole('alert');
    expect(problem.textContent).toContain('That did not work. Try again.');
    expect(screen.queryByText('Not found')).toBeNull();
    await click(within(problem).getByText('Technical details'));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled();
    expect(screen.getByText('Make it fast')).toBeVisible();
  });

  it('shows the to-do list as it is now', async () => {
    const todo = (id: string, status: string) => ({ id, content: `Task ${id}`, status, createdAt: 1, updatedAt: 1 });
    const chat = await openedAt('progress', ({ server }) => {
      server.startRun('a');
      server.event('a', { type: 'todo:update', todos: [todo('1', 'in_progress'), todo('2', 'pending')] });
    });
    expect(section('To do · 0 of 2').getByText('Working')).toBeInTheDocument();
    await says(chat, { type: 'todo:update', todos: [todo('1', 'done'), todo('2', 'in_progress')] });
    expect(section('To do · 1 of 2').getByText('Done')).toBeInTheDocument();
  });

  it('shows teams and workflows and lets the person pause and stop a team', async () => {
    const team = { teamId: 't', conversationId: 'a', title: 'Fast team', goal: 'Fast', status: 'working', createdAt: Date.now(), members: [{ name: 'ana', role: 'builder', state: 'working' }] };
    const acts: unknown[] = [];
    const chat = await openedAt('progress', ({ reads }) => {
      reads.give('GET /api/ultrateam', () => ({ teams: [{ ...team, status: acts.length ? 'paused' : 'working' }] }));
      reads.give('PATCH /api/ultrateam/t', (sent: unknown) => { acts.push(sent); return { team }; });
      reads.give('workflows', { runs: [{
        runId: 'w', name: 'Check pages', status: 'waiting_for_go_ahead', enteredPhases: ['Measure'], phases: [], helpers: [], logs: [],
        helperCount: 2, usage: {}, createdAt: Date.now(), updatedAt: Date.now(),
      }] });
    });
    const teams = await waitFor(() => section('AI team'));
    expect(teams.getByRole('button', { name: /Fast team.*1 member works/ })).toBeVisible();
    await press('Pause', teams);
    expect(await teams.findByRole('button', { name: 'Go on' })).toBeVisible();
    expect(acts).toEqual([{ action: 'pause' }]);
    expect(section('Workflow').getByRole('button', { name: /Needs you.*Check pages.*Measure · 2 helpers/ })).toBeVisible();

    const before = chat.reads.count('GET /api/ultrateam');
    await says(chat, { type: 'team:update', teamId: 't' });
    expect(chat.reads.count('GET /api/ultrateam')).toBe(before + 1);
    await press(/Check pages/);
    expect(screen.getByRole('heading', { name: 'Check pages' })).toBeVisible();
  });

  it('shows helpers with those that need somebody first, stops one, and opens its chat', async () => {
    const helper = (id: string, facts: Partial<ChatHelper>) => ({
      id, title: `Helper ${id}`, flowId: null, createdAt: 1, updatedAt: 2, status: 'completed', parentConversationId: 'a', rootConversationId: 'a', ...facts,
    });
    const chat = await openedAt('progress', ({ server }) => {
      server.addChat(helper('done', {}));
      server.addChat(helper('busy', {}));
      server.startRun('busy');
      server.addChat(helper('asks', { status: 'awaiting_tool_approval', waitingText: 'Wants to run npm' }));
    });
    const helpers = await waitFor(() => section('Helpers · 3'));
    expect(helpers.getAllByRole('listitem').map(item => within(item).getAllByText(/^Helper /)[0].textContent)).toEqual(['Helper asks', 'Helper busy', 'Helper done']);
    expect(helpers.getByRole('button', { name: /Helper asks.*Wants to run npm/ })).toBeVisible();
    const busy = within(helpers.getAllByRole('listitem')[1]);
    await press('Stop', busy);
    expect(chat.server.row('busy').status).not.toBe('running');
    await press(/Helper done/, helpers);
    expect(screen.getByText('Talk of done')).toBeVisible();
  });
});

const patch = `diff --git a/app/page.tsx b/app/page.tsx
--- a/app/page.tsx
+++ b/app/page.tsx
@@ -1,2 +1,2 @@
 one
-two
+three
`;
const resource = (id: string, facts: object) => ({
  id, conversationId: 'a', uri: `flujo://run/a/${id}`, kind: 'text', mimeType: 'text/x-patch', size: 10, encoding: 'utf8', createdAt: 2, readBy: [],
  producedBy: { source: 'snapshot', nodeName: 'Work' }, ...facts,
});

describe('Files', () => {
  it('shows what was changed with its differences, what was made, and what is no longer kept', async () => {
    await openedAt('files', ({ reads }) => {
      reads.give('resources', { resources: [
        resource('p', {}),
        resource('swept', { createdAt: 1 }),
        resource('report', { name: 'report.md', mimeType: 'text/markdown', size: 2_000, producedBy: { source: 'capture' } }),
        resource('answer', { name: 'long answer', producedBy: { source: 'tool-result' } }),
        resource('bad', { name: 'A trap', kind: 'link', origin: { uri: 'javascript:alert(1)' }, producedBy: { source: 'mcp-link' } }),
      ] });
      reads.give('resources/p/content', patch);
    });
    expect(await screen.findByRole('region', { name: 'Changed files · 1' })).toBeVisible();
    expect(screen.getByText('The differences of 1 older step are no longer kept.')).toBeVisible();
    const made = section('Made for you · 2');
    expect(made.getAllByRole('link')).toHaveLength(1);
    expect(made.getByRole('link', { name: /report\.md/ }).getAttribute('href')).toContain('/a/resources/report/content');
    expect(screen.queryByText('long answer')).toBeNull();

    await press(/page\.tsx/);
    const differences = await screen.findByRole('group', { name: 'Differences' });
    expect(differences.textContent).toContain('three');
    expect(within(differences).getByText('Removed:')).toBeInTheDocument();
  });

  it('goes back to one of the messages of the person, but only when nobody works', async () => {
    const chat = await openedAt('files', ({ server, reads }) => {
      server.addMessage('a', { id: 'asked', role: 'user', content: 'Make it blue' });
      reads.give('resources', { resources: [] });
    });
    const goBack = await waitFor(() => section('Go back'));
    expect(goBack.getByText('Make it blue')).toBeVisible();
    expect(goBack.getByRole('button', { name: 'Go back to here' })).toBeEnabled();
    await doing(() => chat.server.startRun('a'));
    expect(goBack.getByRole('button', { name: 'Go back to here' })).toBeDisabled();
    expect(goBack.getByText('You can go back as soon as the agent is finished or stopped.')).toBeVisible();
  });
});

describe('Steps', () => {
  it('shows all of the work as a tree with the chats of helpers in it, their time and their cost', async () => {
    const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    const chat = await openedAt('steps', ({ server, reads }) => {
      server.addChat({ id: 'helper', title: 'Pictures', parentConversationId: 'a' });
      server.addMessage('helper', { id: 'h1', role: 'user', content: 'Smaller, please', timestamp: 1_000 });
      server.addMessage('helper', { id: 'h2', role: 'assistant', content: '', timestamp: 2_000, tool_calls: [call('look', 'read_file', { path: 'start.png' })] } as never);
      server.addMessage('helper', { id: 'h3', role: 'tool', tool_call_id: 'look', content: 'a picture', timestamp: 5_000 } as never);
      server.addMessage('a', { id: '1', role: 'user', content: 'Make it fast', timestamp: 1_000 });
      server.addMessage('a', { id: '2', role: 'assistant', content: '', timestamp: 2_000, tool_calls: [call('sub', 'call_subflow_pictures', { prompt: 'Smaller, please' })] } as never);
      server.addMessage('a', {
        id: '3', role: 'tool', tool_call_id: 'sub', timestamp: 62_000,
        content: JSON.stringify({ success: true, lanes: [{ subflowName: 'Pictures', conversationId: 'helper' }] }),
      } as never);
      reads.give('', { id: 'a', messages: [], usage: { promptTokens: 1_000, completionTokens: 200, totalTokens: 1_200, costUsd: 0.5 } });
      reads.give('', { id: 'helper', messages: [], usage: { promptTokens: 300, completionTokens: 0, totalTokens: 300 } }, 'helper');
    });
    expect(await screen.findByText('1,200 tokens · $0.50')).toBeVisible();
    expect(screen.getByText('Make it fast')).toBeVisible();
    await click(screen.getByText('Asked helper Pictures'));
    expect(await screen.findByText('Read start.png')).toBeVisible();
    expect(await screen.findByText('300 tokens')).toBeVisible();
    await click(screen.getByText('Read start.png'));
    await click(screen.getAllByText('What the tool got and answered')[0]);
    expect(screen.getByLabelText('Answer of the tool').textContent).toBe('a picture');
    await press('Read this chat');
    expect(screen.getByText('Talk of helper')).toBeVisible();
    expect(chat.page.store.getState().openedChat).toBe('a');
  });

  it('shows the path through an agent, but not for a chat with an AI', async () => {
    const agent = { kind: 'agent', id: 'web', name: 'Web pages' } as const;
    await openedAt('steps', ({ server }) => {
      server.changeSetup('a', { ...server.openChat('a', {}).setup, answerer: agent });
      server.addMessage('a', { id: '1', role: 'assistant', content: 'Done', processNodeId: 'work' });
    });
    expect(await screen.findByText('Path of web: work')).toBeVisible();
  });
});

describe('AI', () => {
  it('says who answers, what was used and what each request was, and reads on when one more is made', async () => {
    const request = (id: string, facts: object = {}) => ({
      id, conversationId: 'a', node: { nodeId: 'work', nodeName: 'Work' }, modelId: 'm', modelName: `AI ${id}`, timestamp: 1_000,
      outcome: 'completed', attempt: 1, canonicalMessageCount: 3, wireMessageCount: 3, mediaCount: 0, archiveVersion: 2, ...facts,
    });
    const turns = [request('one'), request('two', { outcome: 'error', attempt: 2, timestamp: 2_000 })];
    const chat = await openedAt('ai', ({ reads }) => {
      reads.give('', { id: 'a', messages: [], usage: { promptTokens: 900, completionTokens: 100, totalTokens: 1_000 }, contextInfo: { totalTokens: 50_000, contextWindow: 200_000 } });
      reads.give('model-turns', () => ({ conversationId: 'a', turns }));
    });
    expect(await screen.findByText('This AI is chosen for the chat.')).toBeVisible();
    expect(await screen.findByText('The AI has 50,000 of 200,000 tokens in view (25%)')).toBeVisible();
    const requests = await waitFor(() => section('Requests · 2'));
    expect(requests.getAllByRole('listitem')[0].textContent).toMatch(/AI two.*attempt 2/);
    turns.push(request('three', { outcome: 'running', timestamp: 3_000 }));
    await says(chat, { type: 'model:dispatch', node: { nodeId: 'work' } });
    expect((await waitFor(() => section('Requests · 3'))).getAllByRole('listitem')[0].textContent).toContain('AI three');
  });
});

describe('Test', () => {
  it('asks for a pause, says that it comes, and shows the debugger when the work stands', async () => {
    let state: object = { status: 'completed', breakpoints: [], debugState: {} };
    const chat = await openedAt('test', ({ reads }) => {
      reads.give('debug/state', () => state);
      reads.give('POST debug/attach', () => { state = { ...state, debugState: { debugPauseRequested: true } }; return { paused: false }; });
      reads.give('POST debug/step', () => { state = { status: 'completed', breakpoints: [], debugState: {} }; return {}; });
    });
    await click(await screen.findByRole('button', { name: 'Pause at my next message' }));
    expect(await screen.findByText('When you send your next message, the work stops before its first step.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Do not pause' })).toBeEnabled();
    state = { status: 'paused_debug', breakpoints: ['work'], debugState: {} };
    await says(chat, { type: 'breakpoint:hit', node: { nodeId: 'work' } });
    await click(await screen.findByRole('button', { name: 'Debugger without a frame work' }));
    expect(await screen.findByRole('button', { name: 'Pause at my next message' })).toBeVisible();
  });
});

describe('a part that gets no answer', () => {
  it('says so, keeps trying, and shows the answer as soon as it comes', async () => {
    let isThere = false;
    const chat = chatWithDetails();
    chat.reads.give('resources', () => {
      if (!isThere) throw new Error('No connection');
      return { resources: [] };
    });
    const page = await chat.show();
    jest.useFakeTimers();
    await act(async () => {
      page.details().open({ part: 'files' });
      await jest.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByRole('alert').textContent).toContain('This could not be loaded yet. FLUJO keeps trying.');
    isThere = true;
    await act(async () => { await jest.advanceTimersByTimeAsync(aWhile); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('No file was changed in this chat.')).toBeVisible();
  });
});
