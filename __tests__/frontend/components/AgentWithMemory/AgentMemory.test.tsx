/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { personasService } from '@/frontend/services/personas';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { note, openAgent, serve, setNote, type FakeServer } from './agentPageHarness';
import { RequestError } from '@/frontend/utils/request';

jest.mock('next/navigation', () => jest.requireActual('./addressBar').navigation);
jest.mock('next/link', () => jest.requireActual('./addressBar').linkModule);
jest.mock('@/frontend/components/shared/AllowanceBar', () => ({ __esModule: true, default: () => null }));

/** Finding a button by its name goes through a hundred notes with all their buttons each time. */
jest.setTimeout(60_000);

beforeEach(() => { jest.restoreAllMocks(); });

function serveNotes(memoryItems: MemoryItem[], coreMemoryItemIds: string[] = []): FakeServer {
  const server = serve({ persona: { coreMemoryItemIds }, memoryItems });
  jest.spyOn(personasService, 'forgetMemory').mockImplementation(async (_agent, id) => {
    setNote(server, id, { status: 'forgotten' });
    return server.memoryItems.find((item) => item.id === id)!;
  });
  jest.spyOn(personasService, 'restoreMemory').mockImplementation(async (_agent, id, toReview) => {
    setNote(server, id, { status: toReview ? 'candidate' : 'active' });
    return server.memoryItems.find((item) => item.id === id)!;
  });
  jest.spyOn(personasService, 'activateMemory').mockImplementation(async (_agent, id) => {
    setNote(server, id, { status: 'active' });
    return server.memoryItems.find((item) => item.id === id)!;
  });
  return server;
}
const section = (name: RegExp) => screen.findByRole('region', { name });
const menuFor = (scope: HTMLElement, name: string) => fireEvent.click(within(scope).getByRole('button', { name: `More for ${name}` }));

it('forgets a note at once and brings it back with Undo, important again if it was', async () => {
  serveNotes([note({ id: 'fact', content: 'Due after 14 days' })], ['fact']);
  const pin = jest.spyOn(personasService, 'pinMemory').mockResolvedValue([]);
  await openAgent('?area=memory');
  menuFor(await section(/^Always in mind/), 'Due after 14 days');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Forget' }));
  expect(await screen.findByText('1 note forgotten')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: /^Always in mind/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await section(/^Always in mind/)).toHaveTextContent('Due after 14 days');
  expect(personasService.restoreMemory).toHaveBeenCalledWith('ada', 'fact', false);
  expect(pin).toHaveBeenCalledWith('ada', 'fact', true);
});

it('puts a suggestion back among the ones to look at when its forgetting is undone', async () => {
  serveNotes([note({ id: 'guess', status: 'candidate', trust: 'model_inference' })]);
  await openAgent('?area=memory');
  menuFor(await section(/^Have a look/), 'Text of guess');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Forget' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(await section(/^Have a look/)).toHaveTextContent('Text of guess');
  expect(personasService.restoreMemory).toHaveBeenCalledWith('ada', 'guess', true);
});

it('brings back one forgotten note, or all of them at once, and keeps the ones that failed chosen', async () => {
  serveNotes(['a', 'b', 'c'].map((id) => note({ id, status: 'forgotten', lifecycleReason: 'expired' })));
  await openAgent('?area=memory');
  fireEvent.click(await screen.findByRole('button', { name: 'Forgotten (3)' }));
  expect(screen.getAllByText(/nobody confirmed it in time/)).toHaveLength(3);
  fireEvent.click(screen.getAllByRole('button', { name: 'Bring back' })[0]);
  expect(await section(/^Remembered \(1\)/)).toBeInTheDocument();

  jest.mocked(personasService.restoreMemory).mockRejectedValueOnce(new RequestError('disk', 500));
  fireEvent.click(screen.getAllByRole('button', { name: 'Choose all' }).at(-1)!);
  fireEvent.click(screen.getByRole('button', { name: 'Bring back (2)' }));
  expect(await section(/^Remembered \(2\)/)).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('That did not work.');
  fireEvent.click(await screen.findByRole('button', { name: 'Bring back (1)' }));
  expect(await section(/^Remembered \(3\)/)).toBeInTheDocument();
});

it('keeps chosen suggestions together', async () => {
  serveNotes(['a', 'b'].map((id) => note({ id, status: 'candidate' })));
  await openAgent('?area=memory&section=look');
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Choose: Text of a' }));
  fireEvent.click(screen.getByRole('button', { name: 'Keep (1)' }));
  expect(await section(/^Remembered \(1\)/)).toHaveTextContent('Text of a');
  expect(await section(/^Have a look \(1\)/)).toHaveTextContent('Text of b');
});

it('switches on that repeated notes are kept without asking', async () => {
  serveNotes([]);
  const set = jest.spyOn(personasService, 'setConfirmsByItself').mockResolvedValue(undefined);
  await openAgent('?area=memory');
  const toggle = await screen.findByRole('switch', { name: 'Keep by itself what came up in several chats' });
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  await waitFor(() => expect(set).toHaveBeenCalledWith(true));
  await waitFor(() => expect(toggle).toBeChecked());
});

it('writes a new note that only counts for a time', async () => {
  serveNotes([]);
  const create = jest.spyOn(personasService, 'createMemory').mockResolvedValue(note({ id: 'new' }));
  await openAgent('?area=memory');
  fireEvent.click(await screen.findByRole('button', { name: 'Add a note' }));
  const sheet = await screen.findByRole('dialog', { name: 'Add a note' });
  fireEvent.change(within(sheet).getByRole('textbox', { name: /What should it know/ }), { target: { value: ' Closed on Monday ' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Only true for a time' }));
  fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: '2026-12-24' } });
  fireEvent.change(within(sheet).getByLabelText('Until'), { target: { value: '2026-12-20' } });
  expect(within(sheet).getByText('The end lies before the beginning.')).toBeInTheDocument();
  fireEvent.change(within(sheet).getByLabelText('Until'), { target: { value: '2026-12-31' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Add a note' }));
  await waitFor(() => expect(create).toHaveBeenCalledWith('ada', expect.objectContaining({
    content: 'Closed on Monday',
    validFrom: new Date(2026, 11, 24).getTime(),
    validUntil: new Date(2026, 11, 31, 23, 59, 59, 999).getTime(),
  })));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('shows an earlier text that was brought back as the text of the note, and undoes it', async () => {
  const server = serveNotes([
    note({ id: 'first', content: 'Due after 10 days', status: 'superseded' }),
    note({ id: 'second', content: 'Due after 14 days', supersedes: ['first'] }),
  ]);
  const restore = jest.mocked(personasService.restoreMemory).mockImplementationOnce(async () => {
    const back = note({ id: 'third', content: 'Due after 10 days', supersedes: ['second'] });
    setNote(server, 'second', { status: 'superseded' });
    server.memoryItems = [...server.memoryItems, back];
    return back;
  });
  await openAgent('?area=memory&section=second');
  const sheet = await screen.findByRole('dialog', { name: 'Note' });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Earlier texts (1)' }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Bring back' }));
  await waitFor(() => expect(within(sheet).getByRole('textbox', { name: /What should it know/ })).toHaveValue('Due after 10 days'));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(restore).toHaveBeenLastCalledWith('ada', 'second'));
});

it('says that the agent concluded a note, and leads to the chat it comes from', async () => {
  serveNotes([note({
    id: 'guess', status: 'candidate', trust: 'model_inference',
    sourceRefs: [{ kind: 'user_statement', id: 'e1', uri: 'flujo://conversation/friday' }],
  })]);
  await openAgent('?area=memory&section=guess');
  const sheet = await screen.findByRole('dialog', { name: 'Note' });
  expect(within(sheet).getByText('The agent concluded this')).toBeInTheDocument();
  expect(within(sheet).getByRole('link', { name: 'Open chat' })).toHaveAttribute('href', expect.stringContaining('friday'));
});

it('forgets several remembered notes; a second try goes on with the rest, and each part has its Undo', async () => {
  serveNotes(['a', 'b', 'c'].map((id) => note({ id })));
  const forget = jest.mocked(personasService.forgetMemory);
  forget.mockRejectedValueOnce(new RequestError('disk', 500));
  await openAgent('?area=memory');
  fireEvent.click(await screen.findByRole('button', { name: 'Choose all' }));
  fireEvent.click(screen.getByRole('button', { name: 'Forget (3)' }));
  expect(await screen.findByText('2 notes forgotten')).toBeInTheDocument();
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: /^Remembered/ })).not.toBeInTheDocument());
  expect(forget).toHaveBeenCalledTimes(4);
});

it('says when the setting could not be read and reads it again', async () => {
  serveNotes([]);
  jest.mocked(personasService.confirmsByItself).mockRejectedValueOnce(new TypeError('offline'));
  await openAgent('?area=memory');
  const line = await screen.findByText(/could not be read right now/);
  fireEvent.click(within(line).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('switch')).toBeInTheDocument();
});

it('makes notes that say the same one note, which stays important, and undoes it', async () => {
  const server = serveNotes([
    note({ id: 'full', content: 'Hollmann Mill delivers flour on Tuesdays', status: 'candidate' }),
    note({ id: 'short', content: 'Hollmann Mill delivers flour' }),
    note({ id: 'other', content: 'Open on Monday' }),
  ], ['short']);
  jest.spyOn(personasService, 'noteCopies').mockImplementation(async () => {
    const [full, short] = server.memoryItems;
    return short.status === 'forgotten' ? [] : [[full, short]];
  });
  const pin = jest.spyOn(personasService, 'pinMemory').mockResolvedValue([]);
  await openAgent('?area=memory');
  fireEvent.click(await screen.findByRole('button', { name: 'These say the same (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Make it one note' }));
  expect(await screen.findByText('1 copy forgotten')).toBeInTheDocument();
  expect(personasService.activateMemory).toHaveBeenCalledWith('ada', 'full');
  expect(pin).toHaveBeenCalledWith('ada', 'full', true);
  expect(personasService.forgetMemory).toHaveBeenCalledTimes(1);
  expect(personasService.forgetMemory).toHaveBeenCalledWith('ada', 'short');
  await waitFor(() => expect(screen.queryByRole('button', { name: /^These say the same/ })).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(personasService.restoreMemory).toHaveBeenCalledWith('ada', 'short', false));
  expect(await screen.findByRole('button', { name: 'These say the same (1)' })).toBeInTheDocument();
});

it('forgets no copy when the note that stays could not be marked as important', async () => {
  serveNotes([note({ id: 'full', content: 'Hollmann Mill delivers flour on Tuesdays' }), note({ id: 'short', content: 'Hollmann Mill delivers flour' })], ['short']);
  jest.spyOn(personasService, 'noteCopies').mockResolvedValue([[note({ id: 'full' }), note({ id: 'short' })]]);
  jest.spyOn(personasService, 'pinMemory').mockRejectedValue(new RequestError('disk', 500));
  await openAgent('?area=memory');
  fireEvent.click(await screen.findByRole('button', { name: 'These say the same (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Make it one note' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('That did not work.');
  expect(personasService.forgetMemory).not.toHaveBeenCalled();
});

it('lets the person decide between two notes that contradict each other, and undo it', async () => {
  serveNotes([
    note({ id: 'a', content: 'Open on Monday', conflictsWith: ['b'] }),
    note({ id: 'b', content: 'Closed on Monday', conflictsWith: ['a'] }),
  ]);
  const resolve = jest.spyOn(personasService, 'resolveMemoryConflict').mockResolvedValue(undefined as never);
  const reopen = jest.spyOn(personasService, 'reopenMemoryConflict').mockResolvedValue(undefined as never);
  await openAgent('?area=memory');
  fireEvent.click((await screen.findAllByRole('button', { name: 'Decide' }))[0]);
  expect(screen.getByText('Says the opposite: “Closed on Monday”')).toHaveStyle({ WebkitLineClamp: '4' });
  const sheet = await screen.findByRole('dialog', { name: 'Which note is right?' });
  fireEvent.click(within(sheet).getAllByRole('button', { name: 'Keep this one' })[0]);
  await waitFor(() => expect(resolve).toHaveBeenCalledWith('ada', 'a', { counterpartId: 'b', action: 'keep_left', reason: 'Keep this one', resolutionId: expect.any(String) }));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(reopen).toHaveBeenCalledWith('ada', 'a', resolve.mock.calls[0][2].resolutionId));
});

it('stays quick with 2,000 notes: shows a part, and searches all of them', async () => {
  serveNotes(Array.from({ length: 2_000 }, (_, index) => note({ id: `n${index}`, content: `Number ${index}`, updatedAt: 5_000 - index })));
  await openAgent('?area=memory');
  const remembered = await section(/^Remembered \(2,000\)/);
  expect(within(remembered).getAllByRole('listitem')).toHaveLength(50);
  fireEvent.click(within(remembered).getByRole('button', { name: 'Show more (1,950)' }));
  await waitFor(() => expect(within(remembered).getAllByRole('listitem')).toHaveLength(100));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search the memory' }), { target: { value: '1999' } });
  expect(await section(/^Remembered \(1\)/)).toHaveTextContent('Number 1999');
  expect(jest.mocked(personasService.notes).mock.lastCall).toEqual(['ada', 'q=1999&remembered=100']);
});

it('chooses every note of a long list, also the ones that are not shown yet', async () => {
  serveNotes(Array.from({ length: 60 }, (_, index) => note({ id: `n${index}`, status: 'candidate' })));
  await openAgent('?area=memory');
  const look = await section(/^Have a look \(60\)/);
  fireEvent.click(within(look).getByRole('button', { name: 'Choose all' }));
  expect(await within(look).findByRole('button', { name: 'Keep (60)' })).toBeInTheDocument();
  expect(within(look).getAllByRole('listitem')).toHaveLength(50);
  fireEvent.click(within(look).getByRole('button', { name: 'Show more (10)' }));
  await waitFor(() => expect(within(look).getAllByRole('listitem')).toHaveLength(60));
  await act(async () => { await Promise.resolve(); });
  expect(within(look).getByRole('button', { name: 'Keep (60)' })).toBeInTheDocument();
  fireEvent.click(within(look).getByRole('button', { name: 'Choose none' }));
  expect(within(look).queryByRole('button', { name: /^Keep \(/ })).not.toBeInTheDocument();
});

it('chooses every note also when the agent writes down another one meanwhile', async () => {
  const candidate = (index: number) => note({ id: `n${index}`, status: 'candidate' });
  const server = serveNotes(Array.from({ length: 60 }, (_, index) => candidate(index)));
  await openAgent('?area=memory');
  const look = await section(/^Have a look \(60\)/);
  server.memoryItems = [...server.memoryItems, candidate(60)];
  fireEvent.click(within(look).getByRole('button', { name: 'Choose all' }));
  expect(await within(look).findByRole('button', { name: 'Keep (61)' })).toBeInTheDocument();
});

it('says that the notes could not be read, and shows them on the next try', async () => {
  const server = serveNotes([note({ id: 'fact' })]);
  jest.mocked(personasService.notes).mockRejectedValueOnce(new TypeError('offline'));
  await openAgent('?area=memory');
  expect(await screen.findByText('Nothing is lost. FLUJO keeps trying by itself.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await section(/^Remembered \(1\)/)).toHaveTextContent('Text of fact');
  expect(server.memoryItems).toHaveLength(1);
});

it('saves a changed note by itself when it is closed, with Undo', async () => {
  const server = serveNotes([note({ id: 'flour', content: 'Flour on Monday' })]);
  const correct = jest.spyOn(personasService, 'correctMemory').mockImplementation(async (_agent, before, content) => {
    setNote(server, before.id, { status: 'superseded' });
    const next = note({ id: 'next', content, supersedes: [before.id] });
    server.memoryItems = [...server.memoryItems, next];
    return next;
  });
  await openAgent('?area=memory&section=flour');
  const sheet = await screen.findByRole('dialog', { name: 'Note' });
  fireEvent.change(within(sheet).getByRole('textbox', { name: /What should it know/ }), { target: { value: 'Flour on Tuesday' } });
  expect(within(sheet).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(correct).toHaveBeenCalledWith('ada', expect.objectContaining({ id: 'flour' }), 'Flour on Tuesday', { validFrom: undefined, validUntil: undefined }));
  expect(await screen.findByText('Note changed')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(personasService.restoreMemory).toHaveBeenCalledWith('ada', 'flour'));
});

it('gives a new note back that was closed before it was added', async () => {
  serveNotes([]);
  const create = jest.spyOn(personasService, 'createMemory');
  await openAgent('?area=memory');
  fireEvent.click(await screen.findByRole('button', { name: 'Add a note' }));
  const sheet = await screen.findByRole('dialog', { name: 'Add a note' });
  fireEvent.change(within(sheet).getByRole('textbox', { name: /What should it know/ }), { target: { value: 'Closed on Monday' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await screen.findByText('The note was not added')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(within(await screen.findByRole('dialog', { name: 'Add a note' })).getByRole('textbox', { name: /What should it know/ })).toHaveValue('Closed on Monday');
  expect(create).not.toHaveBeenCalled();
});
