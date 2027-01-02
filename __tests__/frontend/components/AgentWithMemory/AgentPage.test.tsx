/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { listPersonaSummaries } from '@/frontend/services/personas/summary';
import { trashService } from '@/frontend/services/trash';
import { meetingOfLink } from '@/frontend/utils/chatAddresses';
import type { PersonaHistoryEntry } from '@/shared/types/enduringAgent';
import { installChangeStream } from '../../../helpers/changeStream';
import { agentDetail, goal, note, openAgent, serve, task, trashEntry } from './agentPageHarness';
import { RequestError } from '@/frontend/utils/request';
import { recentlyDeleted } from '../../../helpers/missingThings';

jest.mock('next/navigation', () => jest.requireActual('./addressBar').navigation);
jest.mock('@/frontend/services/personas/summary', () => ({ listPersonaSummaries: jest.fn() }));
jest.mock('next/link', () => jest.requireActual('./addressBar').linkModule);
jest.mock('@/frontend/components/shared/AllowanceBar', () => ({ __esModule: true, default: () => null }));

beforeEach(() => { jest.restoreAllMocks(); });

const inTabs = () => screen.getByRole('tablist', { name: 'Parts of Ada' });
const missing = () => new RequestError({ error: 'Persona was not found.', code: 'PERSONA_NOT_FOUND' }, 404);

it('has five parts, each with an address of its own, and Back works', async () => {
  serve();
  await openAgent();
  expect(within(inTabs()).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Overview', 'Setup', 'Memory', 'Tasks', 'History']);
  fireEvent.click(within(inTabs()).getByRole('tab', { name: 'Tasks' }));
  expect(window.location.search).toContain('area=tasks');
  expect(await screen.findByText('No tasks yet')).toBeInTheDocument();
});

it('opens an old address at its new place and shows that place in the address bar', async () => {
  serve();
  await openAgent('?area=conversations');
  expect(within(inTabs()).getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
  await waitFor(() => expect(window.location.search).toContain('area=history'));
  expect(window.location.search).toContain('section=chats');
});

it('starts a chat with the agent and goes there', async () => {
  serve();
  const start = jest.spyOn(personasService, 'startConversation').mockResolvedValue({ id: 'chat-1' });
  await openAgent();
  fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
  await waitFor(() => expect(window.location.href).toContain('chat-1'));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ personaTargetId: 'ada', title: 'Chat with Ada' }));
});

it('offers a meeting with this agent, and turning it on when it is off', async () => {
  serve();
  const view = await openAgent();
  fireEvent.click(screen.getByRole('button', { name: 'More for Ada' }));
  const meet = await screen.findByRole('menuitem', { name: 'Start a meeting' });
  expect(meetingOfLink(new URL(meet.getAttribute('href')!, 'http://localhost').searchParams)?.withWhom).toMatchObject({ kind: 'memory', id: 'ada' });
  view.unmount();

  serve({ persona: { lifecycleState: 'disabled' } });
  const update = jest.spyOn(personasService, 'update').mockResolvedValue(undefined as never);
  await openAgent();
  expect(screen.queryByRole('button', { name: 'Chat' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', { lifecycleState: 'idle' }));
});

it('gives an agent with memory the same ordered actions as every other agent', async () => {
  serve();
  await openAgent();
  fireEvent.click(screen.getByRole('button', { name: 'More for Ada' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Pause',
    'Start a meeting',
    'Improve',
    'Star',
    'Folder',
    'Duplicate without its memory',
    'Save its setup as a file',
    'Copy link',
    'Delete agent',
  ]);
});

it('duplicates the agent without its memory and opens the copy, or says why not', async () => {
  serve();
  await openAgent();
  const duplicate = jest.spyOn(personasService, 'duplicate').mockRejectedValueOnce(new RequestError('broken', 500));
  const press = () => {
    fireEvent.click(screen.getByRole('button', { name: 'More for Ada' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate without its memory' }));
  };
  press();
  expect(await screen.findByRole('alert')).toBeInTheDocument();

  duplicate.mockResolvedValueOnce({ id: 'ada-copy' } as never);
  press();
  await waitFor(() => expect(window.location.href).toContain('ada-copy'));
  expect(duplicate).toHaveBeenLastCalledWith('ada', 'Ada copy');
});

it('offers the folders that agents are in already', async () => {
  serve();
  jest.spyOn(flowService, 'listAgents').mockResolvedValue([
    { id: 'report', name: 'Report', folder: 'Office' }, { id: 'part', name: 'Part', folder: 'Persona Ada', personaId: 'ada' },
  ] as never);
  jest.mocked(listPersonaSummaries).mockResolvedValue({ items: [{ id: 'bo', name: 'Bo', folder: 'Travel' }], hasMore: false } as never);
  const update = jest.spyOn(personasService, 'update').mockResolvedValue(undefined as never);
  await openAgent();
  fireEvent.click(screen.getByRole('button', { name: 'More for Ada' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
  expect(await screen.findByRole('menuitem', { name: 'Travel' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Persona Ada' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Office' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', { folder: 'Office' }));
});

it('deletes the agent without a question and brings it back from the same page', async () => {
  const server = serve();
  const gone = jest.spyOn(personasService, 'delete').mockImplementation(async () => {
    jest.spyOn(personasService, 'page').mockRejectedValue(missing());
    recentlyDeleted.push({ kind: 'memory', id: 'ada', name: 'Ada', trashId: 'trash-1', restingAutomations: 2 });
    return trashEntry();
  });
  const restore = jest.spyOn(trashService, 'restore').mockImplementation(async () => {
    jest.spyOn(personasService, 'page').mockResolvedValue(server.detail);
  });
  await openAgent();
  fireEvent.click(screen.getByRole('button', { name: 'More for Ada' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete agent' }));
  expect(await screen.findByRole('heading', { level: 1, name: '“Ada” was deleted.' })).toBeInTheDocument();
  expect(screen.getByText(/2 automations are paused until it is back\./)).toBeInTheDocument();
  expect(gone).toHaveBeenCalledWith('ada');
  fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Ada' })).toBeInTheDocument();
  expect(restore).toHaveBeenCalledWith('trash-1');
});

it('says so when there never was such an agent, and keeps trying when FLUJO does not answer', async () => {
  serve();
  jest.spyOn(personasService, 'page').mockRejectedValue(missing());
  const view = await openAgent();
  expect(await screen.findByText('This agent does not exist any more.')).toBeInTheDocument();
  view.unmount();

  serve();
  jest.spyOn(personasService, 'page').mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(agentDetail());
  await openAgent();
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Ada' })).toBeInTheDocument();
});

it('shows work that began somewhere else, and asks for nothing while nothing happens', async () => {
  const stream = installChangeStream();
  const server = serve();
  jest.useFakeTimers({ advanceTimers: true });
  const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  try {
    await openAgent();
    await stream.quiet(120_000, passTime);
    expect(personasService.page).toHaveBeenCalledTimes(1);

    server.detail = agentDetail({ persona: { lifecycleState: 'busy' } });
    stream.changed('personas');
    await passTime(3_000);
    expect(screen.getByText('Working')).toBeInTheDocument();
    expect(personasService.page).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

it('shows on the overview what needs the person, the goals, the work and what it learned', async () => {
  const stuck = task({ id: 'stuck', state: 'blocked', nextAction: 'Ask for the password' });
  const waits = task({ id: 'waits', state: 'blocked', blockerTitles: ['Task stuck'] });
  const running = task({ id: 'runs', state: 'in_progress' });
  const done = task({ id: 'done', state: 'completed', completedAt: 5, resultSummary: 'Sent 12 answers' });
  const detail = agentDetail({ tasks: [stuck, waits, running, done] });
  serve({
    tasks: [stuck, waits, running, done],
    detail: {
      workItems: [...detail.workItems, goal('mails')],
    },
    memoryItems: [note({ id: 'fact', content: 'Invoices are due after 14 days' }), note({ id: 'guess', status: 'candidate', trust: 'model_inference' })],
  });
  const control = jest.spyOn(personasService, 'controlWorkItem').mockResolvedValue(undefined as never);
  await openAgent();

  const needs = screen.getByRole('region', { name: 'Needs you' });
  expect(within(needs).getByText('Task stuck')).toBeInTheDocument();
  expect(within(needs).queryByText('Task waits')).not.toBeInTheDocument();
  expect(within(needs).getByRole('link', { name: /1 note waits for a look/ })).toHaveAttribute('href', expect.stringContaining('area=memory'));
  fireEvent.click(within(needs).getByRole('button', { name: 'Go on' }));
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'stuck', 'retry'));

  expect(within(screen.getByRole('region', { name: 'Goals' })).getByRole('heading', { name: 'Goal mails' })).toBeInTheDocument();
  fireEvent.click(within(screen.getByRole('region', { name: 'Now' })).getByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'runs', 'pause'));
  expect(within(screen.getByRole('region', { name: 'Done lately' })).getByText('Sent 12 answers')).toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: 'Learned lately' })).getByText('Invoices are due after 14 days')).toBeInTheDocument();
  expect(await screen.findByText('Remembers things and looks them up')).toBeInTheDocument();
});

it.each(['chat', 'task'])('shows that a %s waits for an answer, and the way there', async (kind) => {
  const current = {
    key: 'now', kind: 'assignment', origin: 'assignment', outcome: 'waiting', occurredAt: 1, summary: 'Task runs',
    recordLinks: [{ kind: 'conversation', id: 'c1' }], advanced: { activityKind: 'assignment', sourceKind: 'user', status: 'waiting' },
    ...(kind === 'chat' ? { summaryKind: 'interactive_chat' } : {}),
  } as unknown as PersonaHistoryEntry;
  serve({ tasks: [task({ id: 'runs', state: 'in_progress' })], presentation: { current } });
  await openAgent();
  const title = kind === 'chat' ? 'Chat' : 'Task runs';
  const needs = screen.getByRole('region', { name: 'Needs you' });
  expect(needs).toHaveTextContent(title);
  expect(within(needs).getByText('Waits for your answer')).toBeInTheDocument();
  expect(within(needs).getByRole('link', { name: 'Open chat' })).toHaveAttribute('href', expect.stringContaining('c1'));
  const now = screen.getByRole('region', { name: 'Now' });
  expect(now).toHaveTextContent(title);
  expect(within(now).getByText('Needs you')).toBeInTheDocument();
  expect(now).not.toHaveTextContent('Working');
  expect(within(now).getByRole('link', { name: 'Open chat' })).toBeInTheDocument();
});

it('gets a stuck agent going again', async () => {
  const detail = agentDetail();
  serve({
    detail: {
      runtime: {
        ...detail.runtime,
        projection: { ...detail.runtime.projection, stuck: true, leaseStatus: 'expired' },
        detectedStuckIndicators: ['expired_lease'],
      },
    },
  });
  const recover = jest.spyOn(personasService, 'recoverRuntime').mockResolvedValue(undefined);
  await openAgent();
  fireEvent.click(screen.getByRole('button', { name: 'Get it going again' }));
  await waitFor(() => expect(recover).toHaveBeenCalledWith('ada'));
});

it('says at the top what failed and does it again on request', async () => {
  serve({ tasks: [task({ id: 'runs', state: 'in_progress' })] });
  const control = jest.spyOn(personasService, 'controlWorkItem')
    .mockRejectedValueOnce(new RequestError('The words of the server', 400))
    .mockResolvedValue(undefined as never);
  await openAgent();
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('That did not work.');
  fireEvent.click(within(alert).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  control.mockRejectedValueOnce(new RequestError('The words of the server', 400));
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(control).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

it('shows everything about earlier work when its details are opened, and reads nothing before', async () => {
  const read = jest.spyOn(personasService, 'historyDetails').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
    asked: 'Compare the offers', result: 'The second one is best, because of its price.', instructions: 'You are Ada.', removed: true,
  });
  serve({
    history: [{
      key: 'history_1', kind: 'assignment', origin: 'assignment', outcome: 'completed', occurredAt: Date.UTC(2024, 1, 2), summary: 'Offers',
      resultSummary: 'The second one is best...', recordLinks: [], advanced: { activityKind: 'assignment', sourceKind: 'assignment', status: 'completed' },
    }],
  });
  await openAgent('?area=history');
  const did = await screen.findByRole('region', { name: 'What it did' });
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(within(did).getByRole('button', { name: 'Details' }));
  fireEvent.click(await within(did).findByRole('button', { name: 'Try again' }));
  expect(await within(did).findByText('Compare the offers')).toBeInTheDocument();
  expect(read).toHaveBeenCalledWith('ada', 'history_1');
  expect(did).toHaveTextContent('The second one is best, because of its price.');
  expect(did).toHaveTextContent('an earlier version of FLUJO deleted it, or its file is damaged');
  expect(did).not.toHaveTextContent('You are Ada.');
  fireEvent.click(within(did).getByRole('button', { name: 'What it was told and which notes it had' }));
  expect(did).toHaveTextContent('You are Ada.');
});

it('lists chats and what the agent did, and filters the list', async () => {
  const entry = (key: string, part: Partial<PersonaHistoryEntry>): PersonaHistoryEntry => ({
    key, kind: 'assignment', origin: 'assignment', outcome: 'completed', occurredAt: Date.UTC(2026, 11, 20), summary: key,
    recordLinks: [], advanced: { activityKind: 'assignment', sourceKind: 'user', status: 'completed' }, ...part,
  } as PersonaHistoryEntry);
  serve({
    conversations: [
      { conversationId: 'c1', title: 'The offers of March', origin: 'user_chat', outcome: 'completed', occurredAt: 1, active: false, queuedInputCount: 2 },
      { conversationId: 'c2', origin: 'user_chat', outcome: 'completed', occurredAt: Date.UTC(2026, 11, 20, 12), active: false, queuedInputCount: 0 },
    ],
    history: [
      entry('Wrote the report', { resultSummary: 'Two pages' }),
      entry('Interactive Chat', { kind: 'interactive_chat', summaryKind: 'interactive_chat', outcome: 'needs_attention' }),
      entry('One step', { outcome: 'progress' }),
      entry('Maintenance', { kind: 'maintenance', summaryKind: 'maintenance', resultSummary: 'Saved 2 of 3', memoryUpkeep: { status: 'saved', createdCount: 2, read: { done: 1200, of: 5000 } } }),
      entry('Failed upkeep', { kind: 'maintenance', outcome: 'needs_attention', advanced: { activityKind: 'maintenance', sourceKind: 'maintenance', status: 'error' } }),
      entry('Long message', { kind: 'maintenance', memoryUpkeep: { status: 'no_proposals', createdCount: 0, read: { done: 1, of: 2, percent: 37 }, passedOver: 1 } }),
    ],
  });
  await openAgent('?area=history');
  const chats = await screen.findByRole('region', { name: 'Chats' });
  expect(within(chats).getByRole('link', { name: /^The offers of March/ })).toHaveAttribute('href', expect.stringContaining('c1'));
  expect(within(chats).getByRole('link', { name: /^Chat of Dec 20, 12:00 PM/ })).toHaveAttribute('href', expect.stringContaining('c2'));
  expect(chats).toHaveTextContent('2 messages wait for their turn');
  const did = await screen.findByRole('region', { name: 'What it did' });
  expect(did).toHaveTextContent('Two pages');
  expect(did).toHaveTextContent('The agent says it did not get everything done.');
  expect(did).toHaveTextContent('One step toward a goal.');
  expect(did).toHaveTextContent('2 notes written down.');
  expect(did).toHaveTextContent('It read up to message 1,200 of 5,000 in the chat. The rest follows by itself.');
  expect(did).toHaveTextContent('The agent tries again by itself.');
  expect(did).toHaveTextContent('It read 37% of message 1 of 2 in the chat. The rest follows by itself.');
  expect(did).toHaveTextContent('The AI could not read a part of the chat from message 1 on. It went on after that part.');
  expect(did).not.toHaveTextContent('Saved 2 of 3');
  fireEvent.mouseDown(within(did).getByRole('combobox', { name: 'Kind' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Chat' }));
  await waitFor(() => expect(did).not.toHaveTextContent('Wrote the report'));
  fireEvent.click(within(did).getByRole('button', { name: 'Show all again' }));
  await waitFor(() => expect(did).toHaveTextContent('Wrote the report'));
});
