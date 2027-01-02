import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { mcpService } from '@/frontend/services/mcp';
import { namedInWords } from '@/frontend/utils/shippedApps';
import type { AppInstallation } from '@/shared/types/mcp/appInstallation';
import { app } from './app';
import { boxes, renderPage, rowNames, rows } from './appsPage';
import { showDetails } from '../../../helpers/showDetails';

jest.mock('next/navigation', () => {
  const { navigationOfTheWindow } = jest.requireActual<typeof import('../../navigationOfTheWindow')>('../../navigationOfTheWindow');
  let navigation: ReturnType<typeof navigationOfTheWindow> | undefined;
  const get = () => navigation ??= navigationOfTheWindow();
  return {
    useRouter: () => get().useRouter(), usePathname: () => get().usePathname(), useSearchParams: () => get().useSearchParams(),
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => <p>{children}</p> }));
jest.mock('remark-gfm', () => () => undefined);
jest.mock('@/frontend/components/Chat/McpAppFrame', () => () => null);
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ globalEnvVars: {} }) }));

const three = () => [app('mail'), app('calendar', { favorite: true }), app('search', { folder: 'Work' })];
const heading = (name: string) => screen.findByRole('heading', { level: 2, name });
const click = (element: HTMLElement) => { fireEvent.click(element); };
const type = (element: HTMLElement, value: string) => { fireEvent.change(element, { target: { value } }); };
const choose = (name: string) => click(screen.getByRole('menuitem', { name }));
const listMenu = () => click(screen.getByRole('button', { name: 'More for this list' }));
const wantedField = () => screen.findByRole('textbox', { name: /^What do you need/ });

// jsdom knows no container widths, so it shows one pane at a time. A person at a computer sees both.
configure({ defaultHidden: true });

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('shows one sentence and one button while there is no app', async () => {
  renderPage([]);
  expect(await screen.findByText('An app gives your agents something to work with, such as your mail or your files.')).toBeInTheDocument();
  click(screen.getByRole('button', { name: 'Add an app' }));
  expect(await wantedField()).toBeInTheDocument();
  expect(window.location.search).toBe('?add=menu');
});

it('shows starred apps first, then folders, and the first app beside the list', async () => {
  renderPage(three());
  expect(await heading('calendar')).toBeInTheDocument();
  expect(screen.queryByText('What your agents work with: files, the browser, mail and more.')).toBeNull();
  expect(rowNames()).toEqual(['calendar', 'mail', 'search']);
  expect(screen.getByRole('heading', { level: 2, name: 'Work 1' })).toBeInTheDocument();
  expect(window.location.search).toBe('');
  click(rows()[1]);
  expect(await heading('mail')).toBeInTheDocument();
  expect(window.location.search).toBe('?server=mail');
});

const shipped = (name: string) => namedInWords(app(name, { source: { type: 'marketplace', id: `@mario.andreschak/mcp-${name}` } }));

it('shows what comes with FLUJO in plain words, files first, and wakes nothing before a person wants to see every tool', async () => {
  renderPage(['bash', 'browser', 'filesystem', 'flujo'].map(shipped));
  expect(await heading('Files')).toBeInTheDocument();
  expect(rows().map(row => row.textContent)).toEqual([
    expect.stringContaining('BrowserOpens web pages, reads them, clicks and fills in forms.'),
    expect.stringContaining('CommandsRuns programs and commands on this computer'),
    expect.stringContaining('FilesReads and writes files in the folders you allow.'),
    expect.stringContaining('FLUJO itselfLets an agent set up FLUJO for you'),
  ]);
  expect(mcpService.listServerTools).not.toHaveBeenCalled();
  click(screen.getByRole('button', { name: 'What it can do, one by one' }));
  expect(await screen.findByText('find')).toBeInTheDocument();
});

it('switches an app off right in the list, and offers more only while nobody added one', async () => {
  const { flujo } = renderPage([shipped('bash')]);
  await heading('Commands');
  click(screen.getAllByRole('switch', { name: /: Commands$/ })[0]);
  await waitFor(() => expect(flujo.apps[0].disabled).toBe(true));
  click(screen.getByRole('button', { name: 'Connect mail, calendar or the web' }));
  expect(await wantedField()).toBeInTheDocument();
});

it('has no offer to connect more once a person added an app', async () => {
  renderPage([shipped('bash'), app('mail')]);
  await heading('Commands');
  expect(screen.queryByRole('button', { name: 'Connect mail, calendar or the web' })).toBeNull();
});

it('uses the plain name of a built-in app from another machine', async () => {
  const linked = namedInWords({ ...app('filesystem-laptop'), shownName: 'filesystem · Laptop' });
  renderPage([linked]);
  expect(await heading('Files · Laptop')).toBeInTheDocument();
});

it('opens the first app where a person has added some, and finds what comes with FLUJO by what it does', async () => {
  renderPage([app('accounts'), shipped('browser'), shipped('filesystem')]);
  expect(await heading('accounts')).toBeInTheDocument();
  type(screen.getByRole('searchbox'), 'forms');
  expect(rowNames()).toEqual(['browser']);
});

it('keeps the list of tools open when the tool an address names is closed', async () => {
  renderPage(three(), { address: '/mcp?server=mail&tool=find' });
  const fold = await screen.findByRole('button', { name: 'What it can do, one by one' });
  await screen.findByText('words');
  click(screen.getByRole('button', { name: /^Close: / }));
  await waitFor(() => expect(window.location.search).toBe('?server=mail'));
  expect(fold).toHaveAttribute('aria-expanded', 'true');
  click(fold);
  expect(fold).toHaveAttribute('aria-expanded', 'false');
});

it('keeps the name a person gave to an app that comes with FLUJO', () => {
  const source = { type: 'marketplace' as const, id: '@mario.andreschak/mcp-bash' };
  expect(namedInWords(app('terminal', { source }))).not.toHaveProperty('shownName');
  expect(namedInWords(app('bash', { source, shownName: 'My shell' }))).toMatchObject({ shownName: 'My shell' });
  expect(namedInWords(app('bash'))).not.toHaveProperty('shownName');
});

it.each(['?server=search', '?app=search&appUri=ui%3A%2F%2Fsearch'])('opens the app the old address %s names', async address => {
  renderPage(three(), { address: `/mcp${address}` });
  expect(await heading('search')).toBeInTheDocument();
});

it('says so when the app an address names is gone', async () => {
  renderPage(three(), { address: '/mcp?server=gone' });
  expect(await screen.findByRole('heading', { name: 'This app does not exist any more.' })).toBeInTheDocument();
  expect(rowNames()).toHaveLength(3);
});

it('fills a tool from the address and runs it only after Try', async () => {
  const { callTool } = renderPage(three(), { address: `/mcp?server=mail&tool=find&args=${encodeURIComponent('{"words":"cats"}')}` });
  expect(await screen.findByText('cats')).toBeInTheDocument();
  expect(callTool).not.toHaveBeenCalled();
  click(screen.getAllByRole('button', { name: 'Try' }).at(-1)!);
  expect(await screen.findByText('three things')).toBeInTheDocument();
  expect(callTool.mock.calls[0].slice(0, 3)).toEqual(['mail', 'find', { words: 'cats' }]);
});

it('fills a tool with what stands behind the #, however long it is, until another tool is opened', async () => {
  const long = 'cat'.repeat(20_000);
  const { callTool } = renderPage(three(), { address: `/mcp?server=mail&tool=find#${new URLSearchParams({ args: JSON.stringify({ words: long }) })}` });
  expect(await screen.findByText(long)).toBeInTheDocument();
  click(screen.getAllByRole('button', { name: 'Try' }).at(-1)!);
  await waitFor(() => expect(callTool.mock.calls[0]?.slice(0, 3)).toEqual(['mail', 'find', { words: long }]));
  click(rows()[0]);
  expect(await heading('calendar')).toBeInTheDocument();
  expect(window.location.hash).toBe('');
});

it('keeps an open tool and what was typed into it while the app does not answer for a moment', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  const { flujo, stream } = renderPage(three(), { address: `/mcp?server=mail&tool=find&args=${encodeURIComponent('{"words":"cats"}')}` });
  const typed = await screen.findByText('cats');
  flujo.statuses = { mail: { status: 'error', message: 'Port 80 is taken' } };
  act(() => stream.changed('connections'));
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(typed).toBeInTheDocument();
});

it('keeps what an app can do in its place while the app starts again, also when it is opened right then', async () => {
  const { flujo, stream } = renderPage(three(), { address: '/mcp?server=mail' });
  const fold = await screen.findByRole('button', { name: 'What it can do, one by one' });
  flujo.statuses = { mail: { status: 'connecting' } };
  act(() => stream.changed('connections'));
  expect((await screen.findAllByText('Starting')).length).toBeGreaterThan(0);
  click(fold);
  expect(screen.getByText('Loading…')).toBeInTheDocument();
  flujo.statuses = {};
  act(() => stream.changed('connections'));
  expect(await screen.findByText('find')).toBeInTheDocument();
});

it('no longer says that an app did not start again once it runs', async () => {
  const { flujo, restart, stream } = renderPage(three(), { address: '/mcp?server=mail', statuses: { mail: { status: 'error', message: 'Port 80 is taken' } } });
  restart.mockResolvedValue({ error: 'Port 80 is taken' });
  click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('The app did not start again.')).toBeInTheDocument();
  flujo.statuses = {};
  act(() => stream.changed('connections'));
  await waitFor(() => expect(screen.queryByText('The app did not start again.')).not.toBeInTheDocument());
});

it('goes on saying why an app that runs was not started again', async () => {
  const { restart, stream } = renderPage(three(), { address: '/mcp?server=mail' });
  restart.mockResolvedValue({ error: 'You may not start programs on this computer' });
  await heading('mail');
  click(screen.getByRole('button', { name: 'More for mail' }));
  choose('Restart');
  expect(await screen.findByText('The app did not start again.')).toBeInTheDocument();
  act(() => stream.changed('connections'));
  await waitFor(() => expect(mcpService.loadStatuses).toHaveBeenCalledTimes(3));
  expect(screen.getByText('The app did not start again.')).toBeInTheDocument();
});

it('says in one line what an app has and whether it works, with the reason when it does not start', async () => {
  renderPage(three(), {
    statuses: { mail: { status: 'error', message: 'Error: listen EADDRINUSE: address already in use :::80' }, search: { status: 'disconnected', toolCount: 1 } },
    usage: { calendar: [{ kind: 'persona', id: 'j', name: 'Jim' }, { kind: 'automation', id: 'w', name: 'Weekly plan' }] },
  });
  await heading('calendar');
  expect(screen.getByRole('link', { name: 'Jim' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Weekly plan' })).toBeInTheDocument();
  await waitFor(() => expect(rows()[1]).toHaveTextContent('Another program already uses the port 80.'));
  expect(rows()[0]).toHaveTextContent('2 tools · used by 1 agent · starts 1 automation');
  expect(rows()[0]).toHaveTextContent('Works');
  expect(rows()[1]).toHaveTextContent('Does not start');
  expect(rows()[1]).toHaveTextContent('No agent uses it');
  expect(rows()[2]).toHaveTextContent('Starts when used');
  expect(rows()[2]).toHaveTextContent('1 tool ');
});

it('names the computer an app is on when that one is why it does not work, with a way to it and without asking an AI', async () => {
  const away = { machineId: 'm_laptop', app: 'notes', machine: 'Laptop', code: 'CLOCK_SKEW' as const, clockAheadMs: 3_600_000, said: 'The clocks differ.', since: '2026-11-02T08:00:00.000Z' };
  renderPage([app('notes')], { statuses: { notes: { status: 'error', message: 'The clocks differ.', errorCode: 'CLOCK_SKEW', away } } });
  await heading('notes');
  await waitFor(() => expect(rows()[0]).toHaveTextContent('Not available right now'));
  expect(rows()[0]).toHaveTextContent('Laptop: The clocks of the two machines are too far apart. Laptop is 1 hour ahead of this computer.');
  expect(screen.getByRole('link', { name: 'Show Laptop' })).toHaveAttribute('href', '/fleet?machine=m_laptop');
  expect(screen.queryByText('The clocks differ.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Let an AI look at it' })).toBeNull();
});

it('shows by itself what was added somewhere else', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  const { flujo, stream } = renderPage(three());
  await heading('calendar');
  flujo.apps = [...flujo.apps, app('weather')];
  act(() => stream.changed('servers'));
  await waitFor(() => expect(rowNames()).toContain('weather'));
});

it('reads only how the apps are doing when nothing else changed, and each thing once when it opens', async () => {
  const { stream } = renderPage(three());
  await heading('calendar');
  const asked = () => [mcpService.loadServerConfigs, mcpService.loadUsage, mcpService.loadStatuses].map(read => jest.mocked(read).mock.calls.length);
  await waitFor(() => expect(asked()).toEqual([1, 1, 1]));
  act(() => stream.changed('connections'));
  await waitFor(() => expect(asked()).toEqual([1, 1, 2]));
});

it('finds apps by name and shows them by state when asked to', async () => {
  renderPage(three(), { statuses: { search: { status: 'error', message: 'No idea' } } });
  await heading('calendar');
  type(screen.getByRole('searchbox', { name: 'Search' }), 'sea');
  expect(rowNames()).toEqual(['search']);
  type(screen.getByRole('searchbox', { name: 'Search' }), 'nothing like this');
  expect(screen.getByText('Nothing found.')).toBeInTheDocument();
  type(screen.getByRole('searchbox', { name: 'Search' }), '');
  click(screen.getByRole('button', { name: 'Sort and group' }));
  click(await screen.findByRole('radio', { name: 'State' }));
  await waitFor(() => expect(rowNames()).toEqual(['search', 'calendar', 'mail']));
  expect(screen.getByRole('heading', { level: 2, name: 'Needs you 1' })).toBeInTheDocument();
});

it('leaves the open app open while a new state, a search or a new name moves its row', async () => {
  renderPage(three());
  await heading('calendar');
  click(screen.getByRole('button', { name: 'Sort and group' }));
  click(await screen.findByRole('radio', { name: 'State' }));
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Sort and group' }), { key: 'Escape' });
  click(screen.getByRole('switch', { name: 'Agents may use it' }));
  await waitFor(() => expect(rowNames()).toEqual(['mail', 'search', 'calendar']));
  expect(await heading('calendar')).toBeInTheDocument();
  type(screen.getByRole('searchbox', { name: 'Search' }), 'mail');
  expect(rowNames()).toEqual(['mail']);
  expect(await heading('calendar')).toBeInTheDocument();
  type(screen.getByRole('searchbox', { name: 'Search' }), '');
  const name = screen.getByRole('textbox', { name: 'Name' });
  type(name, 'days');
  fireEvent.blur(name);
  expect(await heading('days')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('says at the name why it was not taken, and shows the name the app has', async () => {
  const { update } = renderPage([app('mail')], { address: '/mcp?server=mail' });
  await heading('mail');
  update.mockResolvedValueOnce({ success: false, error: 'The disk is full.', isRefused: true, isGone: false, hostAccessRequired: false });
  const name = screen.getByRole('textbox', { name: 'Name' });
  type(name, 'post');
  fireEvent.blur(name);
  await waitFor(() => expect(name).toHaveAccessibleDescription(/^Not saved\./));
  await showDetails();
  expect(name).toHaveAccessibleDescription(/The disk is full\./);
  expect(name).toHaveValue('mail');
});

describe('while a new name is being saved', () => {
  async function renaming() {
    const page = renderPage([app('mail', { env: { REGION: 'eu' } }), app('search')], { address: '/mcp?server=mail' });
    const save = page.update.getMockImplementation()!;
    let answer!: () => void;
    page.update.mockImplementation(async (name, changes) => {
      if (!page.flujo.apps.some(item => item.name === name)) return { success: false, error: 'Not found', isRefused: true, isGone: true, hostAccessRequired: false };
      const saved = await save(name, changes);
      if (changes.name) await new Promise<void>(resolve => { answer = resolve; });
      return saved;
    });
    await heading('mail');
    const name = screen.getByRole('textbox', { name: 'Name' });
    type(name, 'post');
    fireEvent.blur(name);
    await waitFor(() => expect(answer).toBeDefined());
    type(screen.getByDisplayValue('eu'), 'us');
    return { ...page, answer: () => act(async () => answer()) };
  }
  const saveValues = () => click(screen.getAllByRole('button', { name: 'Save' })[0]);

  it('keeps what is typed meanwhile', async () => {
    const { flujo, answer } = await renaming();
    await answer();
    expect(await heading('post')).toBeInTheDocument();
    expect(window.location.search).toBe('?server=post');
    expect(screen.getByDisplayValue('us')).toBeInTheDocument();
    saveValues();
    await waitFor(() => expect(flujo.apps[0]).toMatchObject({ name: 'post', env: { REGION: { value: 'us' } } }));
  });

  it('saves meanwhile what belongs to the app under its new name', async () => {
    const { flujo, answer } = await renaming();
    saveValues();
    await answer();
    await waitFor(() => expect(flujo.apps[0]).toMatchObject({ name: 'post', env: { REGION: { value: 'us' } } }));
    expect(await heading('post')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaves another app open that the person opened meanwhile', async () => {
    const { answer } = await renaming();
    click(rows()[1]);
    await heading('search');
    await answer();
    await waitFor(() => expect(rowNames()).toEqual(['post', 'search']));
    expect(await heading('search')).toBeInTheDocument();
    expect(window.location.search).toBe('?server=search');
  });
});

it('names every app that was not changed, and tries again', async () => {
  const { update, flujo } = renderPage(three());
  await heading('calendar');
  const refuse = { success: false, error: 'The disk is full', isRefused: true, isGone: false, hostAccessRequired: false } as const;
  update.mockResolvedValueOnce(refuse).mockResolvedValueOnce(refuse);
  listMenu();
  choose('Choose several');
  click(boxes()[0]);
  click(boxes()[1]);
  click(screen.getByRole('button', { name: 'Turn off' }));
  const notice = await screen.findByRole('alert');
  expect(notice).toHaveTextContent('Not changed: mail and calendar');
  await showDetails(notice);
  expect(within(notice).getByText('The disk is full')).toBeInTheDocument();
  expect(boxes()[0]).toHaveTextContent('Works');
  click(within(notice).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(flujo.apps.map(({ disabled }) => disabled)).toEqual([true, true, false]));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

it('takes an app out of its folder', async () => {
  const { flujo } = renderPage(three(), { address: '/mcp?server=search' });
  await heading('search');
  click(screen.getByRole('button', { name: 'More for search' }));
  choose('Folder');
  click(await screen.findByRole('menuitem', { name: 'Remove from folder' }));
  await waitFor(() => expect(flujo.apps[2].folder).toBe(''));
  expect(screen.queryByRole('heading', { level: 2, name: 'Work 1' })).not.toBeInTheDocument();
});

it('saves a list of only the chosen apps', async () => {
  renderPage(three());
  await heading('calendar');
  const saved: Blob[] = [];
  URL.createObjectURL = blob => { saved.push(blob as Blob); return 'blob:list'; };
  URL.revokeObjectURL = () => undefined;
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  listMenu();
  choose('Choose several');
  click(boxes()[1]);
  listMenu();
  click(screen.getAllByRole('menuitem', { name: /^Save a list for/ })[0]);
  const text = await new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(saved[0]);
  });
  expect(text).toContain('mail');
  expect(text).not.toContain('calendar');
});

it('says which agent added an app by itself, when and what for', async () => {
  renderPage([
    app('prices', { installedByItself: { at: '2026-12-24T10:00:00.000Z', agent: 'Reporter', chat: 'chat-1', why: 'To look up prices.' } }),
    app('mine'),
  ], { address: '/mcp?app=prices' });
  expect(await screen.findByText(/The agent “Reporter” added this app by itself on Dec 24/)).toBeInTheDocument();
  expect(screen.getByText('Reason: To look up prices.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open the chat it worked in' })).toHaveAttribute('href', chatAddress('chat-1'));
});

it('switches an app off at once and saves it by itself', async () => {
  const { update } = renderPage(three());
  await heading('calendar');
  click(screen.getByRole('switch', { name: 'Agents may use it' }));
  expect(rows()[0]).toHaveTextContent('Off');
  await waitFor(() => expect(update).toHaveBeenCalledWith('calendar', { disabled: true }));
});

it('shows only values a person can change, and keeps the ones FLUJO sets itself', async () => {
  const { update } = renderPage([app('mail', { env: { FLUJO_WORKSPACE: 'default-workspace', REGION: 'eu' } } as never)]);
  type(await screen.findByLabelText('REGION'), 'us');
  expect(screen.queryByLabelText('FLUJO_WORKSPACE')).toBeNull();
  click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(update).toHaveBeenCalled());
  expect(update.mock.calls[0][1].env).toEqual({
    FLUJO_WORKSPACE: { value: 'default-workspace', metadata: { isSecret: false } },
    REGION: { value: 'us', metadata: { isSecret: false } },
  });
});

it('keeps unsaved app values when another app is opened and the person comes back', async () => {
  renderPage([app('mail', { env: { REGION: 'eu' } }), app('search')], { address: '/mcp?server=mail' });
  type(await screen.findByLabelText('REGION'), 'us');
  click(rows()[1]);
  await heading('search');
  click(rows()[0]);
  await heading('mail');
  expect(screen.getByLabelText('REGION')).toHaveValue('us');
  click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByLabelText('REGION')).toHaveValue('eu');
});

it('forgets the unsaved values of an app that is deleted', async () => {
  renderPage([app('mail', { env: { REGION: 'eu' } }), app('search')], { address: '/mcp?server=mail' });
  type(await screen.findByLabelText('REGION'), 'us');
  click(screen.getByRole('button', { name: 'More for mail' }));
  choose('Delete');
  await waitFor(() => expect(rowNames()).toEqual(['search']));
  click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(rowNames()).toEqual(['mail', 'search']));
  click(rows()[0]);
  expect(await screen.findByLabelText('REGION')).toHaveValue('eu');
});

it('saves the folders an app may use only when they are typed to the end', async () => {
  const { update } = renderPage([app('files', { roots: ['/one'] })]);
  await heading('files');
  click(screen.getByRole('button', { name: 'Technical details' }));
  const field = await screen.findByRole('textbox', { name: /^Folders it should work in/ });
  type(field, '/one\n/tw');
  fireEvent(window, new Event('pagehide'));
  expect(update).not.toHaveBeenCalled();
  type(field, '/one\n/two');
  fireEvent.blur(field);
  await waitFor(() => expect(update).toHaveBeenCalledWith('files', { roots: ['/one', '/two'] }));
});

it('deletes without a question and brings the app back with Undo', async () => {
  const { flujo } = renderPage(three());
  await heading('calendar');
  click(screen.getByRole('button', { name: 'More for calendar' }));
  choose('Delete');
  await waitFor(() => expect(rowNames()).toEqual(['mail', 'search']));
  await waitFor(() => expect(flujo.apps).toHaveLength(2));
  click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(rowNames()).toEqual(['calendar', 'mail', 'search']));
});

it('changes several at once from a bar below the list', async () => {
  const { flujo } = renderPage(three());
  await heading('calendar');
  listMenu();
  choose('Choose several');
  click(boxes()[0]);
  click(boxes()[1]);
  const bar = screen.getByRole('toolbar', { name: 'For the chosen ones' });
  expect(bar).toHaveTextContent('2 chosen');
  click(within(bar).getByRole('button', { name: 'Turn off' }));
  await waitFor(() => expect(flujo.apps.map(({ name, disabled }) => [name, disabled])).toEqual([['mail', true], ['calendar', true], ['search', false]]));
  click(within(bar).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('2 apps deleted')).toBeInTheDocument();
  click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(rowNames()).toHaveLength(3));
});

describe('adding', () => {
  const paste = async (text: string) => {
    const field = await wantedField();
    type(field, text);
    fireEvent.keyDown(field, { key: 'Enter' });
  };

  it('adds what a pasted command starts, opens it, and gives a taken name a number instead of refusing', async () => {
    const resolve = jest.spyOn(mcpService, 'resolveSource').mockResolvedValue({ config: app('mail'), missingInputs: [] });
    const { flujo } = renderPage(three(), { address: '/mcp?add=menu' });
    await paste('npx -y mail');
    expect(await heading('mail-2')).toBeInTheDocument();
    expect(resolve).toHaveBeenCalledWith('npx -y mail');
    expect(screen.getByText('There already is an app called mail, so this one is mail-2.')).toBeInTheDocument();
    click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(flujo.apps).toHaveLength(3));
  });

  it('takes a chosen file, also where nothing can be dropped', async () => {
    renderPage(three(), { address: '/mcp?add=menu' });
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const opened = jest.spyOn(picker, 'click');
    click(await screen.findByRole('button', { name: /Choose a file/ }));
    expect(opened).toHaveBeenCalled();
    const text = JSON.stringify({ mcpServers: { chosen: { command: 'chosen' } } });
    fireEvent.change(picker, { target: { files: [Object.assign(new File([text], 'apps.json'), { text: async () => text })] } });
    expect(await heading('chosen')).toBeInTheDocument();
  });

  it('adds every app of a pasted config', async () => {
    renderPage(three(), { address: '/mcp?add=menu' });
    await paste(JSON.stringify({ mcpServers: { one: { command: 'one' }, two: { url: 'https://two.example/mcp' } } }));
    expect(await screen.findByText('2 apps added')).toBeInTheDocument();
    expect(rowNames()).toEqual(expect.arrayContaining(['one', 'two']));
  });

  it('names what could not be added from a pasted config', async () => {
    renderPage(three(), { address: '/mcp?add=menu' });
    await paste(JSON.stringify({ mcpServers: { one: { command: 'one' }, half: { args: ['x'] } } }));
    expect(await screen.findByText('Added: one. Not added: half.')).toBeInTheDocument();
  });

  it('asks for what an app needs before adding it, and adds it without an answer too', async () => {
    jest.spyOn(mcpService, 'resolveSource').mockResolvedValue({ config: app('weather', { requiredValues: ['WEATHER_KEY'] }), missingInputs: ['WEATHER_KEY'] });
    const { create } = renderPage(three(), { address: '/mcp?add=menu' });
    await paste('npx -y weather');
    expect(await screen.findByText('WEATHER_KEY')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'weather', requiredValues: ['WEATHER_KEY'] })));
  });

  it('says what it did not understand and keeps the text', async () => {
    jest.spyOn(mcpService, 'resolveSource').mockResolvedValue({ error: 'No server found' });
    renderPage(three(), { address: '/mcp?add=menu' });
    await paste('https://nothing.example/');
    expect(await screen.findByText('FLUJO could not find an app in this.')).toBeInTheDocument();
    expect(await wantedField()).toHaveValue('https://nothing.example/');
  });

  it('shows the technical form only when a person asks for it, and says what is missing in it', async () => {
    const { create } = renderPage(three(), { address: '/mcp?add=menu' });
    await wantedField();
    expect(screen.queryByRole('textbox', { name: 'Command' })).not.toBeInTheDocument();
    click(screen.getByRole('button', { name: /^Enter everything myself/ }));
    const command = await screen.findByRole('textbox', { name: 'Command' });
    click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Enter the program FLUJO should start.')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    type(command, 'node');
    type(screen.getByRole('textbox', { name: 'Arguments' }), 'server.js\n--fast');
    type(screen.getAllByRole('textbox', { name: 'Name' }).at(-1)!, 'mine');
    click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'mine', command: 'node', args: ['server.js', '--fast'] })));
  });

  const myself = async () => {
    const page = renderPage(three(), { address: '/mcp?add=myself' });
    return { ...page, form: await screen.findByRole('dialog', { name: 'New app' }) };
  };

  it('has every setting of a new app in one window and saves them together', async () => {
    const { create, form } = await myself();
    type(within(form).getByRole('textbox', { name: 'Name' }), 'mine');
    type(within(form).getByRole('textbox', { name: 'Command' }), 'node');
    click(within(form).getByRole('button', { name: 'Add a value' }));
    fireEvent.paste(within(form).getAllByRole('textbox', { name: 'Name' }).at(-1)!, { clipboardData: { getData: () => 'PLACE=here\nA_KEY=secret' } });
    type(within(form).getByRole('textbox', { name: 'Command that installs it' }), 'npm ci');
    click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      name: 'mine', command: 'node', _installCommand: 'npm ci', env: { PLACE: expect.objectContaining({ value: 'here' }), A_KEY: { value: 'secret', metadata: { isSecret: true } } },
    })));
  });

  it('takes an app from GitHub whose folder is here already', async () => {
    renderPage(three(), { address: '/mcp?add=menu' });
    await paste('https://github.com/example/notes-app');
    click(await screen.findByRole('button', { name: 'I have its folder on this computer already' }));
    const form = await screen.findByRole('dialog', { name: 'New app' });
    expect(within(form).getByRole('textbox', { name: 'Name' })).toHaveValue('notes-app');
    expect(within(form).getByRole('textbox', { name: /^Folder it starts in/ })).toBeInTheDocument();
  });

  it('keeps what was typed when the window is closed and opened again', async () => {
    const { form } = await myself();
    type(within(form).getByRole('textbox', { name: 'Command' }), 'node');
    fireEvent.keyDown(form, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New app' })).toBeNull());
    click(screen.getByRole('button', { name: 'Add an app' }));
    await wantedField();
    click(screen.getByRole('button', { name: /^Enter everything myself/ }));
    expect(await screen.findByRole('textbox', { name: 'Command' })).toHaveValue('node');
  });

  it('tries an app before anything is saved, and says what came of it', async () => {
    const { create, form } = await myself();
    const test = jest.spyOn(mcpService, 'testConnection').mockResolvedValueOnce({ success: false, error: 'spawn nod ENOENT' }).mockResolvedValueOnce({ success: true, data: { toolCount: 2 } });
    click(within(form).getByRole('button', { name: 'Try it first' }));
    expect(test).not.toHaveBeenCalled();
    type(within(form).getByRole('textbox', { name: 'Name' }), 'mine');
    type(within(form).getByRole('textbox', { name: 'Command' }), 'node');
    click(within(form).getByRole('button', { name: 'Try it first' }));
    expect(await within(form).findByText('Does not start')).toBeInTheDocument();
    click(within(form).getByRole('button', { name: 'Try it first' }));
    expect(await within(form).findByText('Works, 2 tools')).toBeInTheDocument();
    expect(test).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'mine', command: 'node' }));
    expect(create).not.toHaveBeenCalled();
  });

  const dropFiles = (...texts: string[]) => {
    const files = texts.map((text, at) => Object.assign(new File(['{}'], `list-${at}.json`), { text: async () => text }));
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: { files, types: ['Files'] } });
    act(() => { window.dispatchEvent(drop); });
  };
  const listOf = (name: string) => JSON.stringify({ mcpServers: { [name]: { command: name } } });

  it('takes every file dropped anywhere on the page', async () => {
    renderPage(three());
    await heading('calendar');
    dropFiles(listOf('dropped'), listOf('second'));
    expect(await heading('second')).toBeInTheDocument();
    expect(rowNames()).toContain('dropped');
  });

  it('tells a file it cannot read from an app it may not add', async () => {
    const { create } = renderPage(three());
    jest.spyOn(mcpService, 'resolveSource').mockResolvedValue({ error: 'No server found' });
    await heading('calendar');
    dropFiles('nothing');
    expect(await screen.findByText('FLUJO found no apps in list-0.json.')).toBeInTheDocument();
    create.mockResolvedValueOnce({ success: false, error: 'No', hostAccessRequired: true } as never);
    dropFiles(listOf('mine'));
    expect(await screen.findByText(/^This app runs as a program on the computer of FLUJO/)).toBeInTheDocument();
  });

  it('goes back to the open app when the way to add one is closed', async () => {
    renderPage(three(), { address: '/mcp?server=search' });
    await heading('search');
    click(screen.getByRole('button', { name: 'Add an app' }));
    await wantedField();
    expect(window.location.search).toBe('?server=search&add=menu');
    click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(window.location.search).toBe('?server=search'));
    expect(await heading('search')).toBeInTheDocument();
  });
});

describe('an app that FLUJO updates', () => {
  const during = (installation: object) => ({ mail: { status: 'disconnected', installation: { id: '1', kind: 'update', ...installation } as AppInstallation } });

  it('shows the same in the list and beside it, and can be stopped by anybody', async () => {
    const { endInstallation, flujo, stream } = renderPage([app('mail')], { statuses: during({ state: 'running', step: 'install' }) });
    await heading('mail');
    expect(screen.getAllByText('Installing')).toHaveLength(2);
    const log = jest.spyOn(mcpService, 'readInstallationLog').mockResolvedValue({ text: 'added 10 packages', next: 17 });
    click(screen.getByRole('button', { name: 'What the program wrote' }));
    expect(await screen.findByText('added 10 packages')).toBeInTheDocument();
    expect(log).toHaveBeenCalledWith('mail', 0);
    click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(endInstallation).toHaveBeenCalledWith('mail'));
    flujo.statuses = {};
    act(() => stream.changed('servers'));
    await waitFor(() => expect(screen.queryAllByText('Installing')).toHaveLength(0));
  });

  it('says that the app is still in use, and nobody has to wait for that', async () => {
    const { install } = renderPage([app('mail')], { statuses: during({ state: 'waiting', step: 'download', isInUse: true }) });
    await heading('mail');
    expect(screen.getAllByText('Waits until it is not in use')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    click(screen.getByRole('button', { name: 'Do not wait' }));
    await waitFor(() => expect(install).toHaveBeenCalledWith('mail', 'update', true));
  });

  it('offers to install a new version that is here but not installed', async () => {
    const { install } = renderPage([app('mail')], { statuses: during({ state: 'failed', error: 'npm ERR! 404', needsInstall: true }) });
    await heading('mail');
    expect(screen.getAllByText('The new version is here but not installed')).toHaveLength(2);
    click(screen.getAllByRole('button', { name: 'Try again' })[0]);
    await waitFor(() => expect(install).toHaveBeenCalledWith('mail', 'install'));
  });

  it('offers to install an app whose program is not here, or asks for the file it came from', async () => {
    const missing = { id: '', kind: 'install', state: 'stopped', needsInstall: true } as const;
    const { install } = renderPage([app('mail'), app('notes')], { statuses: {
      mail: { status: 'error', installation: missing }, notes: { status: 'error', installation: { ...missing, needsFile: true } },
    } });
    await heading('mail');
    expect(screen.getAllByText('Not installed yet')).toHaveLength(3);
    click(within(screen.getByRole('region', { name: 'Install and update' })).getByRole('button', { name: 'Install now' }));
    await waitFor(() => expect(install).toHaveBeenCalledWith('mail', 'install'));
    expect(screen.queryByText('What the program wrote')).not.toBeInTheDocument();

    click(rows()[1]);
    expect(await screen.findByText(/^This app came from a bundle file, and its program is not on this computer\./)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Install now' })).toHaveLength(1);
    const chooseFile = jest.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
    click(screen.getByRole('button', { name: 'Add from a file…' }));
    expect(chooseFile).toHaveBeenCalledTimes(1);
  });

  it('says which folder of the link is not in the repository', async () => {
    renderPage([app('mail')], { statuses: during({ kind: 'install', state: 'failed', error: 'no folder', missingFolder: 'src/mail', needsInstall: true }) });
    expect(await screen.findByText('The repository has no folder “src/mail”. Check the link.')).toBeInTheDocument();
  });

  it('says that an address leads nowhere any more, not what Git wrote', async () => {
    renderPage([app('mail')], { statuses: during({ kind: 'install', isNew: true, state: 'failed', error: 'fatal: repository not found', isGone: true, needsInstall: true }) });
    expect(await screen.findAllByText(/This address does not exist any more, or it is private/)).toHaveLength(3);
    expect(screen.queryByText(/fatal/)).not.toBeInTheDocument();
  });

  it('names a value apps share, and where it is entered', async () => {
    renderPage([app('mail')], { statuses: { mail: { status: 'requires_authentication', waitsFor: ['mail_key'] } } });
    expect(await screen.findByText('Enter mail_key in Settings. Then the app starts by itself.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Values apps share' })).toHaveAttribute('href', '/settings?section=globalEnv');
  });

  it('says that the version before is back, until the person has read it', async () => {
    const { endInstallation } = renderPage([app('mail')], { statuses: during({ state: 'failed', error: 'npm ERR! 404' }) });
    const alert = (await screen.findByText(/The version before is back/)).closest('[role="alert"]') as HTMLElement;
    await showDetails(alert);
    expect(alert).toHaveTextContent('npm ERR! 404');
    click(within(alert).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(endInstallation).toHaveBeenCalledWith('mail'));
  });
});

it('adds an app from GitHub at once and shows it, without waiting for its installation', async () => {
  const { flujo } = renderPage([], { address: '/mcp?add=menu' });
  jest.spyOn(mcpService, 'installFromRepository').mockImplementation(async () => {
    flujo.apps = [app('notes')];
    flujo.statuses = { notes: { status: 'disconnected', installation: { id: '1', kind: 'install', isNew: true, state: 'running', step: 'download' } } };
    return { name: 'notes' };
  });
  type(await wantedField(), 'https://github.com/acme/notes');
  click(await screen.findByText('github.com/acme/notes'));
  click(await screen.findByRole('button', { name: 'Add' }));
  await waitFor(() => expect(window.location.search).toBe('?server=notes'));
  expect(await screen.findAllByText('Downloading')).toHaveLength(2);
});
