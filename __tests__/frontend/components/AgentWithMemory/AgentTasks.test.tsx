/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { personasService } from '@/frontend/services/personas';
import { trashService } from '@/frontend/services/trash';
import type { PersonaVersion } from '@/shared/types/enduringAgent';
import { agentDetail, goal, openAgent, serve, task, trashEntry, workItem } from './agentPageHarness';
import { RequestError } from '@/frontend/utils/request';
import { showDetails } from '../../../helpers/showDetails';

jest.mock('next/navigation', () => jest.requireActual('./addressBar').navigation);
jest.mock('next/link', () => jest.requireActual('./addressBar').linkModule);
jest.mock('@/frontend/components/shared/AllowanceBar', () => ({ __esModule: true, default: () => null }));

beforeEach(() => { jest.restoreAllMocks(); });

const more = async (name: string, action: string) => {
  fireEvent.click(await screen.findByRole('button', { name: `More for ${name}` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
};
const undo = async () => fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

it('starts, pauses, moves and stops tasks, and a stop can be undone', async () => {
  serve({ tasks: [task({ id: 'ready' }), task({ id: 'one', state: 'waiting' }), task({ id: 'two', state: 'waiting' })] });
  const control = jest.spyOn(personasService, 'controlWorkItem').mockResolvedValue(undefined as never);
  jest.spyOn(personasService, 'getWorkItem').mockResolvedValue(workItem({ id: 'ready', updatedAt: 77 }));
  const assign = jest.spyOn(personasService, 'assignWorkItem').mockResolvedValue(undefined as never);
  await openAgent('?area=tasks');

  fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith('ada', 'ready', { idempotencyKey: expect.any(String) }));

  fireEvent.click(screen.getByRole('button', { name: 'More for Task one' }));
  await screen.findByRole('menuitem', { name: 'Do it later' });
  expect(screen.queryByRole('menuitem', { name: 'Do it earlier' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Do it later' }));
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'one', 'move_later'));

  await more('Task two', 'Stop');
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'two', 'stop'));
  await undo();
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'two', 'retry'));
});

it('deletes a task at once and brings it back from the trash', async () => {
  serve({ tasks: [task({ id: 'one' })] });
  jest.spyOn(personasService, 'deleteWorkItem').mockResolvedValue(trashEntry({ id: 'trash-task' }));
  const restore = jest.spyOn(trashService, 'restore').mockResolvedValue(undefined);
  await openAgent('?area=tasks');
  await more('Task one', 'Delete');
  expect(await screen.findByText('“Task one” was deleted')).toBeInTheDocument();
  await undo();
  await waitFor(() => expect(restore).toHaveBeenCalledWith('trash-task'));
});

it('marks a task as done and takes that back', async () => {
  serve({ tasks: [task({ id: 'one' })] });
  const update = jest.spyOn(personasService, 'updateWorkItem').mockResolvedValue(undefined as never);
  await openAgent('?area=tasks');
  await more('Task one', 'Mark as done');
  await undo();
  await waitFor(() => expect(update.mock.calls.map(([, , input]) => input)).toEqual([{ status: 'completed' }, { status: 'open' }]));
});

it('saves the fields of a task by themselves and says at the field when that did not work', async () => {
  serve({ tasks: [task({ id: 'one' }), task({ id: 'two' })] });
  const update = jest.spyOn(personasService, 'updateWorkItem').mockResolvedValue(undefined as never);
  await openAgent('?area=tasks&section=one');
  const sheet = await screen.findByRole('dialog', { name: 'Task one' });
  fireEvent.change(within(sheet).getByLabelText('Due'), { target: { value: '2030-07-19' } });
  fireEvent.blur(within(sheet).getByLabelText('Due'));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', 'one', { deadline: new Date('2030-07-19T23:59:59').getTime() }));

  update.mockRejectedValue(new RequestError('no', 400));
  const name = within(sheet).getByRole('textbox', { name: /What is to be done/ });
  fireEvent.change(name, { target: { value: '' } });
  expect(within(sheet).getByText('A task needs a name.')).toBeInTheDocument();
  fireEvent.change(name, { target: { value: 'Call Ms Berg' } });
  fireEvent.blur(name);
  await showDetails(sheet);
  expect(within(sheet).getByText('no')).toBeInTheDocument();
  expect(name).toHaveValue('Call Ms Berg');
  update.mockResolvedValue(undefined as never);
  fireEvent.blur(name);
  await waitFor(() => expect(within(sheet).queryByText('no')).not.toBeInTheDocument());
});

it('keeps a text FLUJO did not store while another part of the page is open', async () => {
  serve({ tasks: [task({ id: 'one' })] });
  const update = jest.spyOn(personasService, 'updateWorkItem').mockRejectedValue(new TypeError('offline'));
  await openAgent('?area=tasks&section=one');
  const next = () => screen.findByRole('textbox', { name: 'Next step' });
  fireEvent.change(await next(), { target: { value: 'Call her' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(await screen.findByText('Not everything is saved yet')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Memory', hidden: true }));
  await screen.findByText('It remembers nothing yet');

  update.mockResolvedValue(undefined as never);
  act(() => window.history.pushState(null, '', '/personas/ada?area=tasks&section=one'));
  expect(await next()).toHaveValue('Call her');
  fireEvent.blur(await next());
  await waitFor(() => expect(screen.queryByText('Not everything is saved yet')).not.toBeInTheDocument());
  expect(update).toHaveBeenLastCalledWith('ada', 'one', { nextAction: 'Call her' });
});

it('does not offer tasks to wait for that already wait for this one', async () => {
  const items = [workItem({ id: 'one' }), workItem({ id: 'two', dependencyIds: ['one'] }), workItem({ id: 'three', dependencyIds: ['two'] }), workItem({ id: 'free' })];
  serve({ tasks: items.map(({ id }) => task({ id })), detail: { workItems: items } });
  await openAgent('?area=tasks&section=one');
  const field = within(await screen.findByRole('dialog', { name: 'Task one' })).getByRole('combobox', { name: 'These tasks come first' });
  fireEvent.mouseDown(field);
  expect((await screen.findAllByRole('option')).map(({ textContent }) => textContent)).toEqual(['Task free']);
});

it('shows a task the person paused as paused, beside one that does not get any further', async () => {
  serve({ tasks: [task({ id: 'paused', state: 'blocked', paused: true }), task({ id: 'stuck', state: 'blocked' })] });
  const update = jest.spyOn(personasService, 'updateWorkItem').mockResolvedValue(undefined as never);
  const view = await openAgent('?area=tasks');
  const rows = within(await screen.findByRole('region', { name: 'Tasks' })).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent(/^Task paused\S*PausedGo on$/);
  expect(within(rows[0]).getByRole('button', { name: 'Go on' })).toBeInTheDocument();
  expect(rows[1]).toHaveTextContent('Needs you');
  await more('Task paused', 'Mark as done');
  await undo();
  await waitFor(() => expect(update).toHaveBeenLastCalledWith('ada', 'paused', { status: 'blocked' }));
  view.unmount();

  await openAgent();
  const needs = screen.getByRole('region', { name: 'Needs you' });
  expect(needs).toHaveTextContent('Task stuck');
  expect(needs).not.toHaveTextContent('Task paused');
});

it('lists the deleted tasks of this agent and restores one', async () => {
  serve();
  const list = jest.mocked(trashService.list).mockResolvedValue([trashEntry({ id: 'trash-task', kind: 'persona-task', label: 'Call Ms Berg' })]);
  const restore = jest.spyOn(trashService, 'restore').mockResolvedValue(undefined);
  await openAgent('?area=tasks');
  fireEvent.click(await screen.findByRole('button', { name: 'More options' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Recently deleted' }));
  expect(await screen.findByText('Call Ms Berg')).toBeInTheDocument();
  expect(list).toHaveBeenLastCalledWith('persona-task', 'ada');
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(restore).toHaveBeenCalledWith('trash-task'));
});

it('asks the person how interrupted work goes on, for a task and for a goal with its tasks', async () => {
  const items = [workItem({ id: 'mail' }), goal('g'), workItem({ id: 'child', parentGoalId: 'g' }), goal('over', 'stopped'), workItem({ id: 'late', parentGoalId: 'over' })];
  serve({
    tasks: [
      task({ id: 'mail', state: 'blocked', interrupted: true }), task({ id: 'g', title: 'Goal g', state: 'in_progress', interrupted: true }),
      task({ id: 'child', state: 'blocked', interrupted: true }), task({ id: 'late', state: 'blocked', interrupted: true }),
    ],
    detail: { workItems: items },
  });
  const control = jest.spyOn(personasService, 'controlWorkItem').mockResolvedValue(undefined as never);
  await openAgent('?area=tasks');
  const rows = within(await screen.findByRole('region', { name: 'Tasks' })).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('This work was interrupted.');
  fireEvent.click(within(rows[0]).getByRole('button', { name: 'Start again' }));
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'mail', 'restart'));
  const late = rows.find((row) => row.textContent?.includes('Task late'))!;
  expect(within(late).queryByRole('button', { name: /Go on|Start/ })).not.toBeInTheDocument();

  const goals = screen.getByRole('region', { name: 'Goals' });
  expect(goals).toHaveTextContent('Task child');
  const [own, child] = within(goals).getAllByRole('button', { name: 'Go on' });
  fireEvent.click(own);
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'g', 'retry'));
  fireEvent.click(child);
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'child', 'retry'));
});

it('says that a task of a paused goal goes on with the goal', async () => {
  serve({ tasks: [task({ id: 'child' })], detail: { workItems: [goal('g', 'paused'), workItem({ id: 'child', parentGoalId: 'g' })] } });
  await openAgent('?area=tasks');
  const row = within(await screen.findByRole('region', { name: 'Tasks' })).getByRole('listitem');
  expect(row).toHaveTextContent('Goes on when you continue the goal');
  expect(within(row).queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
});

it('turns the agent on when it is given work, and leaves the form usable when that fails', async () => {
  serve({ persona: { lifecycleState: 'disabled' } });
  const turnOn = jest.spyOn(personasService, 'update').mockResolvedValue(undefined as never);
  const create = jest.spyOn(personasService, 'createWorkItem').mockRejectedValueOnce(new RequestError('disk', 500)).mockResolvedValue(goal('g'));
  jest.spyOn(personasService, 'getWorkItem').mockRejectedValue(new RequestError('gone', 404));
  const sheet = await fillGoal(true);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Turn on and start' }));
  expect(await within(sheet).findByRole('alert')).toHaveTextContent('That did not work. Your text is still here.');
  expect(turnOn).toHaveBeenCalledWith('ada', { lifecycleState: 'idle' });
  expect(within(sheet).getByRole('textbox', { name: /What should it do/ })).toBeEnabled();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('says that the agent is turned off, and turns it on and starts the task', async () => {
  serve({ persona: { lifecycleState: 'disabled' }, tasks: [task({ id: 'one' })] });
  jest.spyOn(personasService, 'getWorkItem').mockResolvedValue(workItem({ id: 'one' }));
  const assign = jest.spyOn(personasService, 'assignWorkItem')
    .mockRejectedValueOnce(new RequestError({ error: 'off', code: 'PERSONA_RUNTIME_UNAVAILABLE' }, 409)).mockResolvedValue(undefined as never);
  const turnOn = jest.spyOn(personasService, 'update').mockResolvedValue(undefined as never);
  await openAgent('?area=tasks');
  fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This agent is turned off.');
  fireEvent.click(within(alert).getByRole('button', { name: 'Turn on and try again' }));
  await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
  expect(turnOn).toHaveBeenCalledWith('ada', { lifecycleState: 'idle' });
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

it('makes a new task from its name and opens it', async () => {
  const server = serve();
  jest.spyOn(personasService, 'createWorkItem').mockImplementation(async (_agent, input) => {
    const created = workItem({ id: 'new', title: input.title });
    server.detail = { ...server.detail, workItems: [created] };
    return created;
  });
  await openAgent('?area=tasks');
  fireEvent.click(await screen.findByRole('button', { name: 'New task' }));
  const sheet = await screen.findByRole('dialog', { name: 'New task' });
  fireEvent.change(within(sheet).getByRole('textbox', { name: /What is to be done/ }), { target: { value: 'Call Ms Berg' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Add task' }));
  expect(await screen.findByRole('dialog', { name: 'Call Ms Berg' })).toBeInTheDocument();
  expect(window.location.search).toContain('section=new');
});

async function fillGoal(ongoing: boolean) {
  await openAgent('?area=tasks');
  fireEvent.click((await screen.findAllByRole('button', { name: 'Give it a goal' }))[0]);
  const sheet = await screen.findByRole('dialog', { name: 'Give it a goal' });
  fireEvent.change(within(sheet).getByRole('textbox', { name: /What should it do/ }), { target: { value: 'Answer the mails' } });
  if (!ongoing) fireEvent.click(within(sheet).getByRole('switch', { name: 'Keep working on it' }));
  return sheet;
}

it('gives a goal that goes on until it is stopped when nobody says when it is reached', async () => {
  serve();
  const create = jest.spyOn(personasService, 'createWorkItem').mockResolvedValue(goal('g'));
  const assign = jest.spyOn(personasService, 'assignWorkItem').mockResolvedValue(undefined as never);
  const sheet = await fillGoal(true);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Start' }));
  await waitFor(() => expect(create).toHaveBeenCalledWith('ada', expect.objectContaining({
    id: expect.stringMatching(/^work_[0-9a-f]{32}$/),
    title: 'Answer the mails',
    goal: expect.objectContaining({ completionPolicy: 'until_stopped', continuationIntervalMs: 900_000, maxRoundsPerDay: 48 }),
  })));
  expect(assign).not.toHaveBeenCalled();
});

it('never gives a goal twice when the answer was lost', async () => {
  serve();
  const create = jest.spyOn(personasService, 'createWorkItem').mockRejectedValue(new TypeError('offline'));
  const get = jest.spyOn(personasService, 'getWorkItem').mockRejectedValue(new TypeError('offline'));
  const assign = jest.spyOn(personasService, 'assignWorkItem').mockResolvedValue(undefined as never);
  const sheet = await fillGoal(false);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Start' }));
  expect(await within(sheet).findByRole('alert')).toHaveTextContent('the goal is not given twice');
  const { id } = create.mock.calls[0][1];
  get.mockResolvedValue(workItem({ id: id!, updatedAt: 9 }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith('ada', id, { idempotencyKey: expect.any(String) }));
  expect(new Set(create.mock.calls.map(([, input]) => input.id)).size).toBe(1);
});

it('shows a goal with its work and changes its limits in place', async () => {
  serve({ detail: { workItems: [goal('mails')] } });
  const update = jest.spyOn(personasService, 'updateWorkItem').mockResolvedValue(undefined as never);
  const control = jest.spyOn(personasService, 'controlWorkItem').mockResolvedValue(undefined as never);
  await openAgent('?area=tasks');
  const goals = await screen.findByRole('region', { name: 'Goals' });
  expect(goals).toHaveTextContent('Worked on it 2 times · 1 of at most 48 today');
  fireEvent.click(within(goals).getByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'mails', 'pause'));

  fireEvent.click(within(goals).getByRole('button', { name: 'When it ends and how often it works' }));
  const perDay = within(goals).getByLabelText('Times a day, at most');
  fireEvent.change(perDay, { target: { value: '0' } });
  act(() => perDay.blur());
  expect(within(goals).getByText('Enter a whole number from 1 to 10,000.')).toBeInTheDocument();
  fireEvent.change(perDay, { target: { value: '5' } });
  fireEvent.blur(perDay);
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', 'mails', { goal: { maxRoundsPerDay: 5 } }));

  await more('Goal mails', 'Stop this goal');
  await undo();
  await waitFor(() => expect(control).toHaveBeenCalledWith('ada', 'mails', 'retry'));
});

it('shows the result of a task that ended long ago when its address is opened', async () => {
  serve();
  const old = task({ id: 'old', state: 'completed' });
  jest.spyOn(personasService, 'page').mockImplementation(async (_agent, query) => agentDetail({
    tasks: [new URLSearchParams(query).get('task') === 'old' ? { ...old, resultSummary: 'All sent' } : old],
  }));
  await openAgent('?area=tasks&section=old');
  expect(within(await screen.findByRole('dialog', { name: 'Task old' })).getByText('All sent')).toBeInTheDocument();
});

it('reads the versions of a task page by page', async () => {
  serve({ tasks: [task({ id: 'mail', title: 'Answer the mail' })] });
  const version = (title: string): PersonaVersion => ({ id: title, changedAt: 9, fields: [{ field: 'title', text: title }] });
  const list = jest.spyOn(personasService, 'versions')
    .mockResolvedValueOnce({ versions: [version('Answer the post')], older: 5 })
    .mockResolvedValueOnce({ versions: [version('Answer letters')], older: null });
  await openAgent('?area=tasks&section=mail');
  fireEvent.click(await screen.findByRole('button', { name: 'Versions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Show earlier ones' }));
  expect(await screen.findByText('Answer letters')).toBeInTheDocument();
  expect(screen.getByText('Answer the post')).toBeInTheDocument();
  expect(list).toHaveBeenLastCalledWith('ada', { taskId: 'mail', before: 5 });
});
