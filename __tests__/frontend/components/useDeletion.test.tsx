import { useState } from 'react';
import cloneDeep from 'lodash/cloneDeep';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { deletionsService } from '@/frontend/services/deletions';
import { Reason, UndoToast } from '@/frontend/components/ui';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { DELETABLE_KINDS, type DeletableKind, type Deletion, type ThingToDelete } from '@/shared/types/deletion';
import { standInDeletions } from '../../helpers/standInDeletions';

const names = Array.from({ length: 12 }, (_, index) => `Thing ${index + 1}`);

/** A list like the ones of agents, automations, apps and AI models. */
function List({ kind, read = () => names }: { kind: DeletableKind; read?: () => string[] }) {
  const [things, setThings] = useState(read);
  const { remove, leaving, question, toasts, dismiss, failed } = useDeletion<string>({
    kinds: [kind], kindOf: () => kind, idOf: name => name, nameOf: name => name,
    countText: count => `${count} things`, severalText: count => `${count} things deleted`, failedText: 'Not deleted', reload: () => setThings(read()),
  });
  return (
    <>
      <ul>{things.filter(name => !leaving.has(name)).map(name => <li key={name}>{name}</li>)}</ul>
      {[1, 10, 11].map(count => <button key={count} onClick={() => void remove(names.slice(0, count))}>{`Delete ${count}`}</button>)}
      {question}
      {failed && <Reason says={failed.text}>{failed.reason}</Reason>}
      <UndoToast items={toasts} onDismiss={dismiss} />
    </>
  );
}
const show = (kind: DeletableKind, read?: () => string[]) => render(<I18nProvider><List kind={kind} read={read} /></I18nProvider>);
const left = () => screen.queryAllByRole('listitem').map(({ textContent }) => textContent).filter(text => names.includes(text!));

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it.each(DELETABLE_KINDS)('asks before it deletes eleven of the kind "%s", and not before ten', async kind => {
  const server = standInDeletions({ take: () => undefined, putBack: () => undefined });
  show(kind);
  fireEvent.click(screen.getByRole('button', { name: 'Delete 11' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Delete 11 things?');
  expect(document.querySelectorAll('li')).toHaveLength(12);
  expect(server.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep them' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(screen.getByRole('button', { name: 'Delete 10' }));
  await waitFor(() => expect(left()).toEqual(['Thing 11', 'Thing 12']));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(server.remove.mock.calls.map(([, things]) => things.map(thing => thing.kind))).toEqual([Array(10).fill(kind)]);
});

/** FLUJO behind a connection that can be gone. The first answer to Undo brings back `pace` things, the next one the rest after `goOn()`. */
function connection({ pace = Infinity, running = [] as Deletion[] } = {}) {
  const works = new Map<string, Deletion>(running.map(work => [work.id, work]));
  const server = {
    here: names.filter(name => !running.some(({ things }) => things.some(({ id }) => id === name))),
    isReached: true, refuses: false, deletes: 0, goOn: () => {},
    read: () => names.filter(name => server.here.includes(name)),
  };
  let rest: Promise<void> | undefined;
  const known = (id: string, things: readonly ThingToDelete[]): Deletion => {
    const work = works.get(id) ?? { id, things, done: 0, isDone: false, deleted: [], kept: [] };
    works.set(id, work);
    return work;
  };
  const undo = async (id: string) => {
    await rest;
    const work = known(id, []);
    work.isDone = true;
    work.undo ??= { done: 0, isDone: false, failed: [] };
    const next = work.deleted.slice(work.undo.done, work.undo.done + (rest ? Infinity : pace));
    server.here.push(...next.map(({ trashId }) => trashId));
    work.undo.done += next.length;
    work.undo.isDone = work.undo.done === work.deleted.length;
    rest ??= new Promise(resolve => { server.goOn = resolve; });
    return work;
  };
  const remove = ({ id, things }: Pick<Deletion, 'id' | 'things'>) => {
    server.deletes += 1;
    const work = known(id, things);
    if (work.undo) return work;
    server.here = server.here.filter(name => !things.some(thing => thing.id === name));
    return Object.assign(work, { done: things.length, isDone: true, deleted: things.map(thing => ({ trashId: thing.id })) });
  };
  const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
  globalThis.fetch = jest.fn(async (address, init) => {
    if (!server.isReached) throw new TypeError('Failed to fetch');
    if (server.refuses) return answer(423, { error: 'FLUJO is locked.' });
    const [, id] = /deletions\/([^/]+)\/undo/.exec(String(address)) ?? [];
    return answer(200, cloneDeep(id ? await undo(id) : init?.method === 'POST' ? remove(JSON.parse(String(init.body))) : running));
  }) as unknown as typeof fetch;
  return server;
}
const inAMoment = { timeout: 4_000 };
const undoButton = () => screen.getByRole('button', { name: /^Undo/ });

it('keeps everything when Undo is pressed while the connection is gone, and says so until FLUJO has answered', async () => {
  jest.useFakeTimers();
  const server = connection();
  show('agent', server.read);
  server.isReached = false;
  fireEvent.click(screen.getByRole('button', { name: 'Delete 10' }));
  await waitFor(() => expect(left()).toHaveLength(2));
  fireEvent.click(undoButton());
  await waitFor(() => expect(left()).toHaveLength(12));
  expect(screen.getByText('0 of 10 are back')).toBeInTheDocument();
  expect(undoButton()).toBeDisabled();
  server.isReached = true;
  await waitFor(() => expect(screen.queryByText('10 things deleted')).toBeNull(), inAMoment);
  await act(() => jest.advanceTimersByTimeAsync(5_000));
  expect([server.here.length, left().length, server.deletes]).toEqual([12, 12, 0]);
});

it('brings back what went when the connection is lost only for Undo', async () => {
  const server = connection();
  show('agent', server.read);
  fireEvent.click(screen.getByRole('button', { name: 'Delete 10' }));
  await waitFor(() => expect(server.here).toHaveLength(2));
  server.isReached = false;
  fireEvent.click(undoButton());
  await waitFor(() => expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining('/undo'), expect.anything()));
  expect(screen.getByText('0 of 10 are back')).toBeInTheDocument();
  server.isReached = true;
  await waitFor(() => expect(left()).toHaveLength(12), inAMoment);
  await waitFor(() => expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull());
});

it('says how far Undo is, and that it is done only when it is', async () => {
  const server = connection({ pace: 4 });
  show('agent', server.read);
  fireEvent.click(screen.getByRole('button', { name: 'Delete 10' }));
  await waitFor(() => expect(server.here).toHaveLength(2));
  fireEvent.click(undoButton());
  expect(await screen.findByText('4 of 10 are back')).toBeInTheDocument();
  expect(screen.queryByText('Brought back')).toBeNull();
  server.goOn();
  expect(await screen.findByText('Brought back')).toBeInTheDocument();
  expect(left()).toHaveLength(12);
  expect(screen.queryByText('10 things deleted')).toBeNull();
});

it('shows a page that is opened anew that things are coming back', async () => {
  const things = names.slice(0, 10).map(name => ({ kind: 'agent' as const, id: name, name }));
  const deleted = things.map(({ id }) => ({ trashId: id }));
  const server = connection({ pace: 4, running: [{ id: 'before', things, done: 10, isDone: true, deleted, kept: [], undo: { done: 0, isDone: false, failed: [] } }] });
  show('agent', server.read);
  expect(await screen.findByText('4 of 10 are back')).toBeInTheDocument();
  server.goOn();
  await waitFor(() => expect(left()).toHaveLength(12));
});

it('leaves Undo there when FLUJO says no', async () => {
  const server = connection();
  show('agent', server.read);
  fireEvent.click(screen.getByRole('button', { name: 'Delete 1' }));
  await waitFor(() => expect(server.here).toHaveLength(11));
  server.refuses = true;
  fireEvent.click(undoButton());
  await waitFor(() => expect(undoButton()).toBeEnabled());
  server.refuses = false;
  fireEvent.click(undoButton());
  await waitFor(() => expect(left()).toHaveLength(12));
});

it('says what needs a replacement only while that is true, and leaves out what went too', async () => {
  const things = names.slice(0, 2).map(name => ({ kind: 'agent' as const, id: name, name }));
  standInDeletions({
    take: () => ({ needsReplacementNames: ['Thing 1', 'Morning'], needsReplacement: 2 }), putBack: () => undefined,
    running: [{ id: 'before', things, done: 0, isDone: false, deleted: [], kept: [] }],
  });
  jest.spyOn(deletionsService, 'undo').mockImplementation(async function* () { await new Promise(() => undefined); });
  show('agent');
  expect(await screen.findByText('Morning needs a replacement.')).toBeInTheDocument();
  fireEvent.click(undoButton());
  await waitFor(() => expect(screen.queryByText('Morning needs a replacement.')).toBeNull());
  expect(screen.getByText('0 of 2 are back')).toBeInTheDocument();
});

it('says in the language of the page why something stays and why something cannot come back', async () => {
  const { remove, undo } = standInDeletions({ take: () => undefined, putBack: () => undefined });
  const answer = (id: string, things: readonly ThingToDelete[], more: Partial<Deletion>): Deletion => ({ id, things, done: things.length, isDone: true, deleted: [], kept: [], ...more });
  remove.mockImplementation(async function* (id, things) {
    yield answer(id, things, {
      deleted: [{ trashId: 'one' }], kept: [
        { id: names[1], reason: { error: 'The program says no.', code: 'app-gone' } },
        { id: names[2], reason: { error: 'ENOSPC', code: 'disk-full' } },
        { id: names[3], reason: { error: 'Raw words\nin two lines' } },
      ],
    });
  });
  undo.mockImplementation(async function* (id) {
    yield answer(id, [], { undo: { done: 1, isDone: true, failed: [{ error: 'Deleted item not found', code: 'trash-gone' }] } });
  });
  show('app');
  fireEvent.click(screen.getByRole('button', { name: 'Delete 10' }));
  expect(await screen.findByText(/This app is not connected any more/)).toHaveTextContent(/Not deleted.*not connected any more.*free space on the disk/);
  expect(document.body).not.toHaveTextContent('The program says no.');
  expect(document.body).not.toHaveTextContent('ENOSPC');
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  expect(screen.getByText(/Raw words/).textContent).toBe('Raw words\nin two lines');
  fireEvent.click(undoButton());
  expect(await screen.findByText(/This is not under “Recently deleted” any more/)).toBeInTheDocument();
});
