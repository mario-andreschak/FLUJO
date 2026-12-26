import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccessEnded from '@/frontend/access/AccessEnded';
import { accessWatch, startAccessWatch } from '@/frontend/access/accessWatch';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { getSelectedWorkspace, setSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { WorkspaceRight } from '@/shared/types/accounts';
import { installChangeStream } from '../../../helpers/changeStream';

const ANNA = 'u_anna';
const EVERYTHING: WorkspaceRight[] = ['read', 'edit', 'run'];
const workspace = (name: string, may = EVERYTHING) => ({ name, color: '#6656E8', isDefault: false, roots: [], may });
const answer = (status: number, body: object) => ({ ok: status < 400, status, url: '', json: async () => body, clone() { return this; } }) as unknown as Response;

const SIGN_IN = answer(401, { code: 'ACCOUNT_SIGN_IN_REQUIRED', error: 'Sign in to FLUJO.' });
let lists: Response;
let saves: Response;
let deleted: Response;
/** What the first look at the workspaces meets, when that is something else than `lists`. */
let firstLook: (() => Response) | undefined;
let sent: string[];

const save = (init?: RequestInit, address = '/api/flow') => window.fetch(address, { method: 'POST', body: 'my text', ...init });

const network = jest.fn(async (address: RequestInfo | URL, init?: RequestInit) => {
  if (init?.method === 'POST') sent.push(String(address));
  if (address === '/api/accounts/session') {
    lists = answer(200, { workspaces: [workspace('sales')], person: ANNA });
    saves = answer(200, { saved: true });
    return answer(200, {});
  }
  if (String(address).startsWith('/api/workspaces/deleted/')) {
    if (init?.method !== 'POST') return deleted;
    lists = answer(200, { workspaces: [workspace('sales')], person: ANNA });
    saves = answer(200, { saved: true });
    return answer(200, { ok: true });
  }
  if (address !== '/api/workspaces') return saves;
  const first = firstLook;
  firstLook = undefined;
  return first?.() ?? lists;
});

beforeAll(() => {
  window.fetch = network;
  startAccessWatch(ANNA);
});

beforeEach(() => {
  sent = [];
  deleted = answer(404, { error: 'No such workspace.' });
  network.mockClear();
  setSelectedWorkspace('sales');
  knownWorkspaces.set([workspace('sales'), workspace('anna')]);
  render(<><input aria-label="Task" /><AccessEnded /></>);
  fireEvent.input(screen.getByLabelText('Task'), { target: { value: 'Write the weekly notes' } });
});

afterEach(async () => {
  setSelectedWorkspace('sales');
  lists = answer(200, { workspaces: [workspace('sales')], person: ANNA });
  saves = answer(200, { saved: true });
  await act(() => accessWatch.check());
});

it('keeps a save that came after the sign-in ended and sends it again once the person is back', async () => {
  lists = saves = SIGN_IN;
  const saving = save();
  expect(await screen.findByRole('heading', { name: 'Your sign-in has ended.' })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'anna' } });
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a long password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect((await saving).status).toBe(200);
  expect(sent).toEqual(['/api/flow', '/api/accounts/session', '/api/flow']);
  expect(screen.getByLabelText('Task')).toHaveValue('Write the weekly notes');
});

it('listens again at once after signing in, however long the last pause was', async () => {
  const stream = installChangeStream();
  function Page() {
    useUpToDate(['chats'], () => undefined);
    return null;
  }
  jest.useFakeTimers();
  render(<Page />);
  await act(async () => undefined);
  await act(async () => { stream.open()[0].hello(); });
  lists = SIGN_IN;
  await act(() => accessWatch.check());
  for (let tries = 0; tries < 8; tries += 1) {
    await act(async () => { stream.open()[0]?.onerror?.(); });
    await act(() => jest.advanceTimersByTimeAsync(60_000));
  }
  await act(async () => { stream.open()[0]?.onerror?.(); });
  expect(stream.open()).toHaveLength(0);
  lists = answer(200, { workspaces: [workspace('sales')], person: ANNA });
  await act(() => accessWatch.check());
  expect(stream.open()).toHaveLength(1);
  jest.useRealTimers();
});

it('looks once more after the sign-in when a look from before it is under way', async () => {
  lists = saves = SIGN_IN;
  const saving = save();
  await screen.findByRole('heading', { name: 'Your sign-in has ended.' });
  let answerOld!: () => void;
  const old = new Promise<Response>((resolve) => { answerOld = () => resolve(SIGN_IN); });
  firstLook = () => old as unknown as Response;
  void accessWatch.check();
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'anna' } });
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a long password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await waitFor(() => expect(sent).toContain('/api/accounts/session'));
  await act(async () => answerOld());
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect((await saving).status).toBe(200);
});

it.each([
  ['FLUJO stumbles', () => answer(500, { error: 'Something went wrong.' })],
  ['the accounts cannot be read', () => answer(503, { code: 'ACCOUNTS_DAMAGED' })],
  ['the connection is lost', () => { throw new TypeError('Failed to fetch'); }],
])('looks again by itself when the first look after a refusal fails: %s', async (_what, fails) => {
  lists = saves = SIGN_IN;
  firstLook = fails;
  const leaving = new AbortController();
  const saving = save({ signal: leaving.signal }).catch(() => undefined);
  expect(await screen.findByRole('heading', { name: 'Your sign-in has ended.' })).toBeInTheDocument();
  leaving.abort();
  await saving;
});

it('stops looking once nothing waits for the answer', async () => {
  jest.useFakeTimers();
  saves = SIGN_IN;
  lists = answer(500, {});
  const leaving = new AbortController();
  const saving = save({ signal: leaving.signal }).catch(() => undefined);
  const looksIn = async (ms: number) => {
    network.mockClear();
    await act(() => jest.advanceTimersByTimeAsync(ms));
    return network.mock.calls.length;
  };
  expect(await looksIn(60_000)).toBeGreaterThan(2);
  leaving.abort();
  await saving;
  await looksIn(60_000);
  expect(await looksIn(600_000)).toBe(0);
  jest.useRealTimers();
});

it('names the workspace that is closed, hands over what was typed and leads to another one', async () => {
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  lists = answer(200, { workspaces: [workspace('anna')], person: ANNA });
  saves = answer(404, { code: 'UNKNOWN_WORKSPACE', error: 'Unknown workspace: sales' });
  const leaving = new AbortController();
  const saving = save({ signal: leaving.signal }).catch((reason: Error) => reason.name);
  expect(await screen.findByRole('heading', { name: 'You can no longer open sales.' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Copy my text' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('Task\nWrite the weekly notes'));
  leaving.abort();
  expect(await saving).toBe('AbortError');

  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  fireEvent.click(screen.getByRole('button', { name: 'To my workspace' }));
  expect(getSelectedWorkspace()).toBe('anna');
});

it('says that the workspace was deleted, brings it back, and saves what waited', async () => {
  lists = answer(200, { workspaces: [workspace('anna')], person: ANNA });
  saves = answer(404, { code: 'UNKNOWN_WORKSPACE', error: 'Unknown workspace: sales' });
  deleted = answer(200, { name: 'Sales', trashId: 'workspace~sales', keptUntil: new Date(2027, 0, 25).getTime() });
  const saving = save();
  expect(await screen.findByRole('heading', { name: 'The workspace “sales” was deleted.' })).toBeInTheDocument();
  expect(screen.getByText(/until January 25/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Open “anna”' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Copy my text' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Bring it back' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect((await saving).status).toBe(200);
  expect(screen.getByLabelText('Task')).toHaveValue('Write the weekly notes');
});

it.each(['beforeinput', 'paste'])('hands over a text the field put in by itself, known by %s only', async (kind) => {
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const field = document.body.appendChild(document.createElement('div'));
  field.setAttribute('contenteditable', 'true');
  field.setAttribute('aria-label', 'What should it do?');
  const line = field.appendChild(document.createElement('p'));
  Object.defineProperty(field, 'innerText', { value: 'Keep notes' });
  fireEvent(line, new Event(kind, { bubbles: true }));
  lists = answer(200, { workspaces: [workspace('anna')], person: ANNA });
  await act(() => accessWatch.check());

  fireEvent.click(screen.getByRole('button', { name: 'Copy my text' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('Task\nWrite the weekly notes\n\nWhat should it do?\nKeep notes'));
  field.remove();
});

it('answers at once when the closed workspace is not the one on the screen', async () => {
  lists = answer(200, { workspaces: [workspace('sales')], person: ANNA });
  saves = { ...answer(404, { code: 'UNKNOWN_WORKSPACE' }), url: 'http://localhost/api/flow?workspace=other', clone() { return this; } } as Response;
  expect((await save({}, '/api/flow?workspace=other')).status).toBe(404);
  expect(network).not.toHaveBeenCalledWith('/api/workspaces', expect.anything());
});

it('learns at once that somebody may only look from now on', async () => {
  lists = answer(200, { workspaces: [workspace('sales', ['read'])], person: ANNA });
  saves = answer(403, { code: 'TEAM_VIEW_ONLY' });
  expect((await save()).status).toBe(403);
  await waitFor(() => expect(knownWorkspaces.get()[0].may).toEqual(['read']));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
