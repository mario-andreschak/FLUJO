/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { PersonasApiError, personasService } from '@/frontend/services/personas';
import { trashService } from '@/frontend/services/trash';
import { goal, openAgent, serve, task, trashEntry, workItem } from './agentPageHarness';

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
  await waitFor(() => expect(assign).toHaveBeenCalledWith('ada', 'ready', { expectedUpdatedAt: 77, idempotencyKey: expect.any(String) }));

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
  fireEvent.change(within(sheet).getByLabelText('Done until'), { target: { value: '2030-07-19' } });
  fireEvent.blur(within(sheet).getByLabelText('Done until'));
  await waitFor(() => expect(update).toHaveBeenCalledWith('ada', 'one', { deadline: new Date('2030-07-19T23:59:59').getTime() }));

  update.mockRejectedValue(new PersonasApiError(400, 'no'));
  const name = within(sheet).getByRole('textbox', { name: /What is to be done/ });
  fireEvent.change(name, { target: { value: '' } });
  expect(within(sheet).getByText('A task needs a name.')).toBeInTheDocument();
  fireEvent.change(name, { target: { value: 'Call Ms Berg' } });
  fireEvent.blur(name);
  expect(await within(sheet).findByText('Not saved yet. FLUJO tries again by itself.')).toBeInTheDocument();
  expect(name).toHaveValue('Call Ms Berg');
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
  await waitFor(() => expect(assign).toHaveBeenCalledWith('ada', id, { expectedUpdatedAt: 9, idempotencyKey: expect.any(String) }));
  expect(new Set(create.mock.calls.map(([, input]) => input.id)).size).toBe(1);
});

it('shows a goal with its work and changes its limits in place', async () => {
  serve({ detail: { workItems: [goal('mails')] } });
  const update = jest.spyOn(personasService, 'updateWorkItem').mockResolvedValue(undefined as never);
  const control = jest.spyOn(personasService, 'controlWorkItem').mockResolvedValue(undefined as never);
  await openAgent('?area=tasks');
  const goals = await screen.findByRole('region', { name: 'Goals' });
  expect(goals).toHaveTextContent('2 times worked on · 1 of at most 48 today');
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
