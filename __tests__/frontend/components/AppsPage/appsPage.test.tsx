import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { mcpService } from '@/frontend/services/mcp';
import { app } from './app';
import { renderPage, rowNames, rows } from './appsPage';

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

const SOON = { timeout: 5_000 };
const three = () => [app('mail'), app('calendar', { favorite: true }), app('search', { folder: 'Work' })];
const heading = (name: string) => screen.findByRole('heading', { level: 2, name });
const click = (element: HTMLElement) => { fireEvent.click(element); };
const type = (element: HTMLElement, value: string) => { fireEvent.change(element, { target: { value } }); };
const choose = (name: string) => click(screen.getByRole('menuitem', { name }));
const listMenu = () => click(screen.getByRole('button', { name: 'More for the list' }));
const wantedField = () => screen.findByRole('textbox', { name: /^What do you need/ });

// jsdom knows no container widths, so it shows one pane at a time. A person at a computer sees both.
configure({ defaultHidden: true });

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => window.localStorage.clear());
afterEach(() => jest.restoreAllMocks());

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
  expect(rowNames()).toEqual(['calendar', 'mail', 'search']);
  expect(screen.getByRole('heading', { level: 2, name: 'Work' })).toBeInTheDocument();
  expect(window.location.search).toBe('');
  click(rows()[1]);
  expect(await heading('mail')).toBeInTheDocument();
  expect(window.location.search).toBe('?server=mail');
});

it.each(['?server=search', '?app=search&appUri=ui%3A%2F%2Fsearch'])('opens the app the old address %s names', async address => {
  renderPage(three(), { address: `/mcp${address}` });
  expect(await heading('search')).toBeInTheDocument();
});

it('says so when the app an address names is gone', async () => {
  renderPage(three(), { address: '/mcp?server=gone' });
  expect(await screen.findByRole('alert')).toBeInTheDocument();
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

it('keeps an open tool and what was typed into it while the app does not answer for a moment', async () => {
  const { flujo, stream } = renderPage(three(), { address: `/mcp?server=mail&tool=find&args=${encodeURIComponent('{"words":"cats"}')}` });
  const typed = await screen.findByText('cats');
  flujo.statuses = { mail: { status: 'error', message: 'Port 80 is taken' } };
  act(() => stream.changed('servers'));
  expect(await screen.findByRole('button', { name: 'Try again' }, SOON)).toBeInTheDocument();
  expect(typed).toBeInTheDocument();
});

it('says in one line what an app has and whether it works, with the reason when it does not start', async () => {
  renderPage(three(), { statuses: { mail: { status: 'error', message: 'Port 80 is taken' }, search: { status: 'disconnected', toolCount: 1 } } });
  await heading('calendar');
  await waitFor(() => expect(rows()[1]).toHaveTextContent('Port 80 is taken'));
  expect(rows()[0]).toHaveTextContent('2 tools · no agent uses it');
  expect(rows()[0]).toHaveTextContent('Works');
  expect(rows()[1]).toHaveTextContent('Does not start');
  expect(rows()[1]).toHaveTextContent('No agent uses it');
  expect(rows()[2]).toHaveTextContent('Starts when used');
  expect(rows()[2]).toHaveTextContent('1 tool ');
});

it('shows by itself what was added somewhere else', async () => {
  const { flujo, stream } = renderPage(three());
  await heading('calendar');
  flujo.apps = [...flujo.apps, app('weather')];
  act(() => stream.changed('servers'));
  await waitFor(() => expect(rowNames()).toContain('weather'), SOON);
});

it('finds apps by name and shows them by state when asked to', async () => {
  renderPage(three(), { statuses: { search: { status: 'error', message: 'No answer' } } });
  await heading('calendar');
  type(screen.getByRole('searchbox', { name: 'Search apps' }), 'sea');
  expect(rowNames()).toEqual(['search']);
  type(screen.getByRole('searchbox', { name: 'Search apps' }), 'nothing like this');
  expect(screen.getByText('No app matches.')).toBeInTheDocument();
  type(screen.getByRole('searchbox', { name: 'Search apps' }), '');
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Show' }));
  click(await screen.findByRole('option', { name: 'By state' }));
  await waitFor(() => expect(rowNames()).toEqual(['search', 'calendar', 'mail']));
  expect(screen.getByRole('heading', { level: 2, name: 'Needs you' })).toBeInTheDocument();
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

it('deletes without a question and brings the app back with Undo', async () => {
  const { flujo } = renderPage(three());
  await heading('calendar');
  click(screen.getByRole('button', { name: 'More for calendar' }));
  choose('Delete');
  await waitFor(() => expect(rowNames()).toEqual(['mail', 'search']));
  expect(flujo.apps).toHaveLength(2);
  click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(rowNames()).toEqual(['calendar', 'mail', 'search']));
});

it('changes several at once from a bar below the list', async () => {
  const { flujo } = renderPage(three());
  await heading('calendar');
  listMenu();
  choose('Choose several');
  click(rows()[0]);
  click(rows()[1]);
  const bar = screen.getByRole('toolbar', { name: 'For the chosen apps' });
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

  it('takes a file dropped anywhere on the page', async () => {
    renderPage(three());
    await heading('calendar');
    const file = Object.assign(new File(['{}'], 'claude.json'), { text: async () => JSON.stringify({ mcpServers: { dropped: { command: 'dropped' } } }) });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: { files: [file], types: ['Files'] } });
    act(() => { window.dispatchEvent(drop); });
    expect(await heading('dropped')).toBeInTheDocument();
  });
});
