/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/** What a person does on the Apps page day by day, and what the chats of the agents say about it. */
import '../../jest.setup.jsdom';
import { encodeTool, flujo, getAppConfig, mountAppsPage, mountChatPage, pageMcp, rootDir, withRealAppsPage } from '../helpers/appsPageStage';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';
import { waitUntil } from '../helpers/waitFor';

/** What the market answers, or why it does not. */
const market: { answer: unknown; asked: number } = { answer: new Error('getaddrinfo ENOTFOUND'), asked: 0 };
jest.mock('@/backend/utils/registryClient', () => ({
  ...jest.requireActual<typeof import('@/backend/utils/registryClient')>('@/backend/utils/registryClient'),
  registryGetJson: async () => {
    market.asked++;
    if (market.answer instanceof Error) throw market.answer;
    return market.answer;
  },
}));

withRealAppsPage();

/** Answers once the file it is started with is gone, and has one tool, which tells the version beside it. */
const PROGRAM = `
const { existsSync, readFileSync } = require('node:fs');
const send = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
const answerOnceGone = (file, answer) => existsSync(file) ? setTimeout(answerOnceGone, 20, file, answer) : answer();
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') answerOnceGone(process.argv[2] ?? '', () => send(id, {
    protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'played', version: '1' },
  }));
  else if (method === 'tools/list') send(id, { tools: [{ name: process.argv[3] ?? 'version', inputSchema: { type: 'object', properties: {} } }] });
  else if (method === 'tools/call') send(id, { content: [{ type: 'text', text: 'version ' + readFileSync(__dirname + '/version.txt', 'utf8') + ' of ' + process.pid }] });
  else if (id !== undefined) send(id, {});
}).on('close', () => process.exit());
`;
const BUILD = `
const { existsSync } = require('node:fs');
const wait = file => { if (existsSync(file)) setTimeout(wait, 20, file); };
wait(process.argv[2]);
`;

let folders = 0;
async function folderWith(files: Record<string, string>): Promise<string> {
  const folder = path.join(rootDir, `app-${++folders}`);
  await fs.mkdir(folder);
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(folder, name), text);
  return folder;
}
/** A program that runs only after `go`. */
async function slowProgram() {
  const folder = await folderWith({ 'notes.cjs': PROGRAM, 'version.txt': '1', hold: '' });
  const hold = path.join(folder, 'hold');
  const inCommand = (file: string) => `"${file.replaceAll('\\', '/')}"`;
  return { command: `node ${inCommand(path.join(folder, 'notes.cjs'))} ${inCommand(hold)}`, go: () => fs.rm(hold) };
}

const git = (folder: string, ...words: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...words], { cwd: folder });
const placesOfGit: string[] = [];
/** A repository on GitHub. Its app is being built while it is on hold. */
async function onGithub(name: string, files?: Record<string, string>) {
  const hold = path.join(rootDir, `hold-${name}`);
  const folder = await folderWith(files ?? {
    'README.md': `\`\`\`json\n{"mcpServers":{"${name}":{"command":"node","args":["app.cjs"]}}}\n\`\`\``,
    'package.json': JSON.stringify({ name, scripts: { build: `node build.cjs "${hold.replaceAll('\\', '/')}"` } }),
    'build.cjs': BUILD,
    'app.cjs': PROGRAM,
  });
  const link = `https://github.com/acme/${name}`;
  placesOfGit.push(`[url "${pathToFileURL(folder).href}"]\n\tinsteadOf = ${link}.git\n`);
  await fs.writeFile(path.join(process.env.HOME!, '.gitconfig'), placesOfGit.join(''));
  const publish = async (version: string) => {
    await fs.writeFile(path.join(folder, 'version.txt'), version);
    git(folder, 'add', '.');
    git(folder, 'commit', '-qm', version);
  };
  git(folder, 'init', '-q', '-b', 'main');
  await publish('1');
  return { folder, link, publish, hold: () => fs.writeFile(hold, ''), go: () => fs.rm(hold) };
}

const FIELD = 'What do you need? Or paste an address, a GitHub link or a command';
const rowOf = (app: string) => document.querySelector<HTMLElement>(`[data-app-name="${app}"]`);
const says = (app: string, words: string) =>
  waitUntil(() => rowOf(app)?.textContent?.includes(words) === true, { waitingFor: `"${words}" in the row of ${app}` });
const click = (name: string | RegExp, role = 'button') => screen.findByRole(role, { name }).then(found => { fireEvent.click(found); });
const choose = async (menu: string, entry: string) => { await click(menu); await click(entry, 'menuitem'); };
const openApp = async (name: string) => {
  fireEvent.click(within(rowOf(name)!).getByRole('link'));
  await screen.findByRole('heading', { level: 2, name });
};
const addApp = (config: Partial<MCPServerConfig> & { name: string }) => flujo.withApps(apps =>
  apps.updateServerConfig(config.name, { transport: 'stdio', command: 'node', args: [], env: {}, disabled: true, ...config } as MCPServerConfig, { add: true }));
const savedNames = async () => {
  const configs = await pageMcp().loadServerConfigs();
  return Array.isArray(configs) ? configs.map(({ name }) => name) : [];
};

const part = (id: string, type: string, properties = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const addAgent = (id: string, name: string, apps: string[]) =>
  flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.saveFlow({
    id, name,
    nodes: [part('start', 'start'), part('work', 'process', { boundModel: 'played', promptTemplate: 'Help.' }), ...apps.map(app => part(app, 'mcp', { boundServer: app }))],
    edges: [
      { id: 'begin', source: 'start', target: 'work', data: { edgeType: 'standard' } },
      ...apps.map(app => ({ id: `has-${app}`, source: app, target: 'work', data: { edgeType: 'mcp' } })),
    ],
  } as Flow);
const ask = (chat: string, text: string, agent: string) => flujo.api().sendMessage(chat, {
  clientId: chat, text, when: 'now', setup: { answerer: { kind: 'agent', id: agent, name: agent }, apps: [], level: 'never' },
});

type Row = readonly [promise: string, run: () => Promise<void>];
const ROWS: readonly Row[] = [
  ['Enter twice adds an app once, and an app that takes long to start can be deleted meanwhile', async () => {
    const slow = await slowProgram();
    await mountAppsPage('/mcp?add=menu');
    const field = await screen.findByRole('textbox', { name: FIELD });
    fireEvent.change(field, { target: { value: slow.command } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.keyDown(field, { key: 'Enter' });
    await says('notes', 'Starting');
    expect(await savedNames()).toEqual(expect.arrayContaining(['notes']));
    expect((await savedNames()).filter(name => name.startsWith('notes'))).toEqual(['notes']);

    await choose('More for notes', 'Delete');
    await waitUntil(async () => !(await savedNames()).includes('notes'), { waitingFor: 'the app to be deleted' });
    await click('Undo');
    await slow.go();
    await says('notes', 'Works');
  }],
  ['a file without apps is named where the person is, and does not stop the others', async () => {
    await mountAppsPage('/mcp?add=menu');
    const sheet = await screen.findByRole('dialog', { name: 'Add an app' });
    const take = (...files: File[]) => { fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } }); };
    const letter = new File(['hello'], 'letter.txt');
    take(letter, new File(['{}'], 'empty.json'));
    expect(await within(sheet).findByText(/FLUJO found no apps in letter\.txt and empty\.json\./)).toBeVisible();
    take(letter, new File(['{ // mine\n "mcpServers": { "from-file": { "command": "no-such-program" } }, }'], 'apps.json'));
    await screen.findByRole('heading', { level: 2, name: 'from-file' });
    await waitUntil(() => !screen.queryByRole('dialog'), { waitingFor: 'the sheet to close' });
    expect(await screen.findByText(/FLUJO found no apps in letter\.txt\./)).toBeVisible();
  }],
  ['what is typed into the technical details stays until it is saved or taken back', async () => {
    await addApp({ name: 'typed', args: ['one'] });
    await addApp({ name: 'other' });
    let page = await mountAppsPage('/mcp?server=typed');
    await click('Technical details');
    fireEvent.change(await screen.findByRole('textbox', { name: /^Arguments/ }), { target: { value: 'one\ntwo words' } });
    await openApp('other');
    await openApp('typed');
    expect(await screen.findByRole('textbox', { name: /^Arguments/ })).toHaveValue('one\ntwo words');
    await click('Save and restart');
    await waitUntil(async () => JSON.stringify(await getAppConfig('typed')).includes('["one","two words"]'), { waitingFor: 'the arguments to be saved' });
    page = await page.reload();
    await click('Technical details');
    expect(await screen.findByRole('textbox', { name: /^Arguments/ })).toHaveValue('one\ntwo words');
    expect(screen.queryByRole('button', { name: 'Save and restart' })).toBeNull();
    page.unmount();
  }],
  ['the ready-made apps come by themselves once the market answers', async () => {
    await flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend').saveItem(StorageKey.SPOTLIGHT_SERVERS, null);
    await mountAppsPage('/mcp?add=menu');
    const ready = await screen.findByRole('region', { name: 'Ready-made' });
    await within(ready).findByText(/The market does not answer right now\./);
    const maker = { name: 'com.zapier/mcp', title: 'Zapier', description: 'Mail', version: '1.0.0', remotes: [{ type: 'streamable-http', url: 'https://mail.example/mcp' }] };
    market.answer = { servers: [{ server: maker, _meta: {} }] };
    await within(ready).findAllByText('Mail and calendar');
    expect(within(ready).queryByText(/does not answer/)).toBeNull();
    const asked = market.asked;
    await (await mountAppsPage('/mcp?add=menu')).reload();
    await screen.findAllByText('Mail and calendar');
    expect(market.asked).toBe(asked);
  }],
  ['deleting a used app says so in its chats, and "Recently deleted" brings it back to its agent', async () => {
    await addApp({ name: 'shared', env: { REGION: 'eu' } });
    await addApp({ name: 'switched-off' });
    for (const place of [1, 2, 3, 4, 5, 6]) await addAgent(`user-${place}`, `User ${place}`, ['shared', 'switched-off']);
    const page = await mountAppsPage('/mcp?server=shared');
    const users = await screen.findByRole('region', { name: 'Used by' });
    await within(users).findByRole('link', { name: 'User 5' });
    expect(within(users).queryByRole('link', { name: 'User 6' })).toBeNull();
    fireEvent.click(within(users).getByRole('button', { name: 'Show more (1)' }));
    expect(within(users).getByRole('link', { name: 'User 6' })).toBeVisible();
    await choose('More for shared', 'Delete');
    await waitUntil(() => !rowOf('shared'), { waitingFor: 'the app to leave the list' });
    expect(screen.queryByRole('dialog')).toBeNull();
    page.unmount();

    flujo.ai.thinks = true;
    await ask('without', 'GO_ON_WITHOUT', 'user-1');
    await flujo.ai.goOn('GO_ON_WITHOUT', 'Done without them.');
    const chat = await mountChatPage('without');
    await screen.findByText('Done without them.');
    expect(await screen.findByText('Works without shared: this app is not here.')).toBeVisible();
    expect(screen.getByText('Works without switched-off: it is switched off.')).toBeVisible();
    chat.unmount();

    await mountAppsPage();
    await choose('More for this list', 'Recently deleted');
    const deleted = await screen.findByRole('dialog', { name: 'Recently deleted' });
    await within(deleted).findByText('shared');
    fireEvent.click(within(deleted).getByRole('button', { name: 'Restore' }));
    await waitUntil(() => rowOf('shared') !== null, { waitingFor: 'the app to be back' });
    expect(await getAppConfig('shared')).toMatchObject({ env: { REGION: 'eu' } });
    await openApp('shared');
    await screen.findByRole('link', { name: 'User 1' });
  }],
  ['what an app may do and who else may use it saves itself', async () => {
    await addApp({ name: 'rights' });
    const copied = jest.fn(async (_text: string) => undefined);
    Object.assign(navigator, { clipboard: { writeText: copied } });
    const page = await mountAppsPage('/mcp?server=rights');
    await click('What it may do');
    for (const name of ['Ask me questions', 'Show its own views', 'Offer skills']) expect(await screen.findByRole('switch', { name })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Use one of my AIs' })).not.toBeChecked();
    await click('Use one of my AIs', 'switch');
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Which AI it uses' }));
    await click(/played/, 'option');
    const often = screen.getByRole('textbox', { name: 'How often in a minute' });
    fireEvent.change(often, { target: { value: '15' } });
    fireEvent.blur(often);
    await click('Others may use it');
    await click('Let programs outside FLUJO use it', 'switch');
    await click('Copy the address');
    await click('Copy as JSON');
    await waitUntil(() => copied.mock.calls.length === 2, { waitingFor: 'both copies' });
    expect(copied.mock.calls[0][0]).toContain('/mcp-proxy/rights');
    expect(JSON.parse(copied.mock.calls[1][0])).toMatchObject({ mcpServers: { rights: { url: copied.mock.calls[0][0] } } });
    await waitUntil(async () => (await getAppConfig('rights'))?.sampling?.maxCallsPerMinute === 15, { waitingFor: 'the last choice to be saved' });
    expect(await getAppConfig('rights')).toMatchObject({ exposeAsMcpServer: true, sampling: { enabled: true, modelId: 'played' } });
    page.unmount();
  }],
  ['the menu of an app restarts, stars and copies, and keeps what another window changes', async () => {
    const folder = await folderWith({ 'app.cjs': PROGRAM, 'version.txt': '1' });
    await addApp({ name: 'menu', args: [path.join(folder, 'app.cjs')], disabled: false });
    const told = async () => JSON.stringify((await pageMcp().callTool('menu', 'version', {})).data);
    const before = await told();
    const copied = jest.fn(async (_text: string) => undefined);
    Object.assign(navigator, { clipboard: { writeText: copied } });
    await mountAppsPage('/mcp?server=menu');
    await choose('More for menu', 'Restart');
    await waitUntil(async () => {
      const now = await told();
      return now !== before && now?.includes('version 1 of') === true;
    }, { waitingFor: 'another program to answer' });
    await choose('More for menu', 'Star');
    await act(() => pageMcp().updateServerConfig('menu', { folder: 'Garden' }));
    await waitUntil(async () => (await getAppConfig('menu'))?.favorite === true, { waitingFor: 'the star to be saved' });
    expect(await getAppConfig('menu')).toMatchObject({ favorite: true, folder: 'Garden' });
    await choose('More for menu', 'Copy link');
    await waitUntil(() => copied.mock.calls.length === 1, { waitingFor: 'the link' });
    expect(copied.mock.calls[0][0]).toContain('/mcp?server=menu&workspace=');
  }],
  ['the list by place is there again after a reload, and search finds a folder and an address', async () => {
    await addApp({ name: 'far', transport: 'streamable', serverUrl: 'https://weather.example/mcp' } as Partial<MCPServerConfig> & { name: string });
    await addApp({ name: 'near', folder: 'Garden' });
    const page = await mountAppsPage();
    await waitUntil(() => rowOf('near') !== null, { waitingFor: 'the list' });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Show' }));
    await click('By where it runs', 'option');
    await screen.findByRole('heading', { level: 2, name: 'Somewhere else' });
    await page.reload('/mcp');
    await screen.findByRole('heading', { level: 2, name: 'On the computer of FLUJO' });
    const search = screen.getByRole('searchbox');
    for (const [words, found, hidden] of [['garden', 'near', 'far'], ['weather.example', 'far', 'near']]) {
      fireEvent.change(search, { target: { value: words } });
      await waitUntil(() => rowOf(found) !== null && !rowOf(hidden), { waitingFor: `"${words}" to find only ${found}` });
    }
  }],
  ['an agent asks for the browser in the chat, and the person takes that back later', async () => {
    const { command, args } = { command: 'node', args: [path.join(await folderWith({ 'browser.cjs': PROGRAM, 'version.txt': '7' }), 'browser.cjs'), '', 'browser_open'] };
    const shipped = flujo.part<typeof import('@/backend/services/mcp/shippedServers')>('backend/services/mcp/shippedServers');
    const browser = shipped.SHIPPED_MCP_SERVERS.find(({ defaultName }) => defaultName === 'browser')!;
    await flujo.withApps(apps => apps.updateServerConfig('browser', { ...shipped.createShippedServerConfig(browser), command, args, disabled: false }, { add: true }));
    await addAgent('scout', 'Scout', ['browser']);
    const page = await mountAppsPage();
    await choose('More for this list', 'Browser and screen');
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Use a browser' }));
    await click('Ask me first', 'option');
    await waitUntil(async () => !(await (await fetch('/api/agent-permissions')).json() as { browser: { everyone: boolean } }).browser.everyone, { waitingFor: 'the choice to be saved' });
    page.unmount();

    flujo.ai.thinks = true;
    await ask('asks', 'OPEN_A_PAGE', 'scout');
    await flujo.ai.goOn('OPEN_A_PAGE', [{ name: encodeTool('browser', 'browser_open'), args: {} }]);
    const chat = await mountChatPage('asks');
    const question = await screen.findByRole('region', { name: 'This agent wants to use a browser.' });
    for (const name of ['Always allow', 'Not now']) expect(within(question).getByRole('button', { name })).toBeEnabled();
    fireEvent.click(within(question).getByRole('button', { name: 'Allow for this agent' }));
    await flujo.ai.goOn('version 7', 'Saw the page.');
    await screen.findByText('Saw the page.');
    chat.unmount();

    await mountAppsPage();
    await choose('More for this list', 'Browser and screen');
    const allowed = await screen.findByRole('button', { name: /Scout/ });
    fireEvent.keyDown(allowed, { key: 'Delete' });
    fireEvent.keyUp(allowed, { key: 'Delete' });
    await waitUntil(() => screen.queryByRole('button', { name: /Scout/ }) === null, { waitingFor: 'the agent to leave the list' });
    await waitUntil(async () => !(await (await fetch('/api/agent-permissions')).json() as { browser: { agents: string[] } }).browser.agents.length, { waitingFor: 'that to be saved' });
  }],
  ['an app from GitHub opens at once, its newer version is offered, and chats wait for it', async () => {
    const repository = await onGithub('weather');
    await repository.hold();
    const page = await mountAppsPage('/mcp?add=menu');
    fireEvent.change(await screen.findByRole('textbox', { name: FIELD }), { target: { value: repository.link } });
    await click(/^Get this app from GitHub/);
    await click('Add');
    await screen.findByRole('heading', { level: 2, name: 'weather' });
    await says('weather', 'Building');
    await repository.go();
    await says('weather', 'Works');
    await click('Install and update');
    await screen.findByText('This is the newest version.');
    await repository.publish('2');
    await repository.hold();
    await click('Look for a newer version');
    await screen.findByText('There is a newer version.');
    await click('Update');
    await says('weather', 'Building');
    page.unmount();

    await addAgent('forecaster', 'Forecaster', ['weather']);

    flujo.ai.thinks = true;
    await ask('stopped', 'STOP_THE_WAITING', 'forecaster');
    await ask('patient', 'WAIT_FOR_IT', 'forecaster');
    const chat = await mountChatPage('stopped');
    await screen.findByText('weather is being updated. The chat goes on by itself when that is done.');
    await click('Stop');
    await waitUntil(async () => (await flujo.api().openChat('stopped', { limit: 5 })).row.status !== 'running', { waitingFor: 'the chat to stop' });
    chat.unmount();
    await repository.go();
    await flujo.ai.goOn('WAIT_FOR_IT', [{ name: encodeTool('weather', 'version'), args: {} }]);
    await flujo.ai.goOn('version 2', 'It is sunny.');
    await mountChatPage('patient');
    await screen.findByText('It is sunny.');
  }],
  ['a GitHub link that is not enough says what is missing, and another branch is an app of its own', async () => {
    const { link, folder, publish } = await onGithub('tides');
    await mountAppsPage();
    await act(async () => { await pageMcp().installFromRepository(link); });
    await says('tides', 'Works');
    git(folder, 'checkout', '-qb', 'beta');
    await publish('beta');
    const branch = await act(() => pageMcp().installFromRepository(`${link}/tree/beta`));
    const name = 'name' in branch ? branch.name : '';
    await says(name, 'Works');
    expect((await getAppConfig(name))?.rootPath).not.toBe((await getAppConfig('tides'))?.rootPath);

    const nowhere = await act(() => pageMcp().installFromRepository(`${link}/tree/main/packages/none`));
    await says('name' in nowhere ? nowhere.name : '', 'Not installed yet');
    await openApp('name' in nowhere ? nowhere.name : '');
    await screen.findByText('The repository has no folder “packages/none”. Check the link.');

    const mystery = await onGithub('mystery', { 'README.md': 'Words.' });
    await act(async () => { await pageMcp().installFromRepository(mystery.link); });
    await says('mystery', 'FLUJO does not know how it starts');
    await openApp('mystery');
    await click('Enter the rest myself');
    expect(await screen.findByRole('textbox', { name: /^Command/ })).toBeVisible();
  }],
];

it.each(ROWS)('%s', async (_promise, run) => { await run(); });
