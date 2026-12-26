/** @jest-environment ./jest.environment.jsdom.cjs */
import { useEffect, useState } from 'react';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { SetupSheetOfChat } from '@/frontend/chat/setup/SetupSheet';
import { useChatActions } from '@/frontend/chat/store/react';
import type { SetupServices } from '@/frontend/chat/setup/services';
import { useTyping } from '@/frontend/chat/setup/useTyping';
import type { ProjectInfo } from '@/frontend/chat/setup/projects';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import type { ModelConfigurationCapabilities } from '@/shared/types/model/provider';
import { installChangeStream } from '../../../helpers/changeStream';
import { StandInServer } from '../standInServer';
import { heldAnswer, showPart, tryAgainNow } from './setupPage';
import { localAisNow, standInServices } from './standInServices';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';

beforeAll(letTheBrowserMeasure);
beforeEach(() => {
  window.localStorage.clear();
  installChangeStream();
});

const claude: ChatSetup = {
  answerer: { kind: 'ai', id: 'claude', name: 'Claude Sonnet' },
  apps: [],
  level: 'ask',
};

function OpenChat() {
  const { openChat } = useChatActions();
  useEffect(() => openChat('trip'), [openChat]);
  const [isOpen, setIsOpen] = useState(true);
  return <SetupSheetOfChat chatId="trip" at={isOpen ? 'setup' : undefined} onClose={() => setIsOpen(false)} />;
}

async function openSetup(setup: Partial<ChatSetup> = {}, services: Partial<SetupServices> = {}) {
  const server = new StandInServer();
  server.addChat({ id: 'trip', title: 'Trip', setup: { ...claude, ...setup } });
  const part = await showPart(<OpenChat />, { server, services });
  const sheet = within(await screen.findByRole('dialog', { name: 'Setup of this chat' }));
  await sheet.findByRole('button', { name: /^Who answers/ });
  return { ...part, sheet, saved: () => server.openChat('trip', {}).setup };
}

const agent = { kind: 'agent', id: 'agent-mail', name: 'Mail helper', version: '3' } as const;

it('offers no apps for an agent with memory, which has its own', async () => {
  const { sheet } = await openSetup({ answerer: { kind: 'memory', id: 'jim', name: 'Jim' } });
  expect(sheet.queryByRole('button', { name: /^Apps/ })).toBeNull();
  const other = await openSetup();
  expect(other.sheet.getByRole('button', { name: /^Apps/ })).toBeTruthy();
});

const choose = async (combobox: HTMLElement, option: string) => {
  fireEvent.mouseDown(combobox);
  fireEvent.click(await screen.findByRole('option', { name: option }));
};

const websiteOn = (branch: string, copies: string[] = [], changes = 0): ProjectInfo => ({
  path: '/projects/website',
  name: 'website',
  git: {
    repoRoot: '/projects/website', branch, head: 'a', changes, upstream: null, ahead: 0, behind: 0,
    branches: ['main', 'new-look'], remoteBranches: [],
    worktrees: [
      { path: '/projects/website', branch, head: 'a', main: true, managed: false },
      ...copies.map(name => ({ path: `/copies/${name}`, branch: name, head: 'a', main: false, managed: true })),
    ],
  },
});
const inWebsite = { folder: { path: '/projects/website', name: 'website', branch: 'main' } };

test('every change is saved at once, without a button for all of them', async () => {
  const { sheet, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('radio', { name: /Ask when it matters/ }));
  await waitFor(() => expect(saved().level).toBe('matters'));

  fireEvent.change(sheet.getByLabelText('Instructions'), { target: { value: 'Keep it short.' } });
  fireEvent.blur(sheet.getByLabelText('Instructions'));
  await waitFor(() => expect(saved().instructions).toBe('Keep it short.'));

  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^website/ }));
  await waitFor(() => expect(saved().folder).toMatchObject({ name: 'website', branch: 'main' }));
  expect(saved()).toMatchObject({ level: 'matters', instructions: 'Keep it short.', answerer: { id: 'claude' } });
});

test('words typed right before the sheet is closed are saved', async () => {
  const { sheet, saved } = await openSetup();
  fireEvent.change(sheet.getByLabelText('Instructions'), { target: { value: 'Only in Spanish.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(saved().instructions).toBe('Only in Spanish.'));
});

test('another AI goes on with the settings of the chat, and an agent does not', async () => {
  const { sheet, saved } = await openSetup({ options: { effort: 'high' } });
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^ChatGPT/ }));
  await waitFor(() => expect(saved().answerer).toMatchObject({ kind: 'ai', id: 'chatgpt' }));
  expect(saved().options).toEqual({ effort: 'high' });
  expect(sheet.getByRole('button', { name: /^Who answers/ }).textContent).toContain('ChatGPT');
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^Mail helper/ }));
  await waitFor(() => expect(saved().answerer).toMatchObject({ kind: 'agent' }));
  expect(saved().options).toBeUndefined();
});

test('single tools of an app are chosen on a page of their own', async () => {
  const { sheet, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Apps and tools/ }));
  fireEvent.click(await sheet.findByRole('checkbox', { name: /^Files/ }));
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files' }]));

  const chooseTools = sheet.getByRole('button', { name: 'Choose tools of Files' });
  act(() => chooseTools.focus());
  fireEvent.click(chooseTools);
  fireEvent.click(await sheet.findByRole('checkbox', { name: /^send_message/ }));
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files', tools: ['search_files', 'read_file', 'write_file'] }]));
  fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(chooseTools);
});

test('AIs in an order become who answers', async () => {
  const { sheet, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Put AIs in an order' }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Claude Sonnet' }));
  fireEvent.click(sheet.getByRole('button', { name: 'ChatGPT' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Put ChatGPT earlier' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Use this order' }));
  await waitFor(() => expect(saved().answerer).toMatchObject({ kind: 'choice', name: 'ChatGPT → Claude Sonnet' }));
});

test('an agent says that there is a newer version, and one button takes it', async () => {
  const { sheet, saved } = await openSetup({ answerer: agent, newerVersion: true });
  expect(sheet.queryByRole('button', { name: /^Save as agent/ })).toBeNull();
  fireEvent.click(sheet.getByRole('button', { name: 'Use it' }));
  await waitFor(() => expect(saved().answerer).toEqual({ kind: 'agent', id: 'agent-mail', name: 'Mail helper' }));
  await waitFor(() => expect(sheet.queryByText('This agent has a newer version.')).toBeNull());
});

test('the setup becomes an agent, and the chat stays as it is', async () => {
  const { server, sheet, saved } = await openSetup({ instructions: 'Plan trips.' });
  const before = saved();
  fireEvent.click(sheet.getByRole('button', { name: /^Save as agent/ }));
  fireEvent.change(sheet.getByLabelText('Name of the agent'), { target: { value: 'Travel' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Save as agent' }));
  expect(await sheet.findByText('Travel is saved.')).toBeTruthy();
  expect([...server.savedAgents.values()]).toEqual([
    { chat: 'trip', name: 'Travel', setup: expect.objectContaining({ instructions: 'Plan trips.' }) },
  ]);
  expect(saved()).toEqual(before);
});

test('an agent that is saved again after a lost answer is the same agent, and the next one is another', async () => {
  const { server, network, sheet } = await openSetup();
  network.loseNextAnswer('saveAsAgent');
  const save = (name: string) => {
    fireEvent.change(sheet.getByLabelText('Name of the agent'), { target: { value: name } });
    fireEvent.click(sheet.getByRole('button', { name: 'Save as agent' }));
  };
  fireEvent.click(sheet.getByRole('button', { name: /^Save as agent/ }));
  save('Travel');
  expect(await sheet.findByRole('alert')).toBeTruthy();
  save('Travel');
  await sheet.findByText('Travel is saved.');
  save('Mail');
  await sheet.findByText('Mail is saved.');
  expect([...server.savedAgents.values()].map(({ name }) => name)).toEqual(['Travel', 'Mail']);
});

test('while the agent works, the sheet says from when a change counts', async () => {
  const { sheet, server } = await openSetup();
  expect(sheet.queryByText(/Changes count from the next message/)).toBeNull();
  await act(async () => server.startRun('trip'));
  expect(await sheet.findByText('The agent is working. Changes count from the next message.')).toBeTruthy();
});

test('a change the server does not take is said on the page the person is on', async () => {
  const { sheet, network, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Apps and tools/ }));
  const files = await sheet.findByRole('checkbox', { name: /^Files/ });
  network.refuseNext('changeSetup', 400);
  fireEvent.click(files);
  expect((await sheet.findByRole('alert')).textContent).toBe('The new settings of this chat were not saved. The old ones are back.');
  await waitFor(() => expect(files).toHaveProperty('checked', false));

  fireEvent.click(files);
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files' }]));
  await waitFor(() => expect(sheet.queryByRole('alert')).toBeNull());
});

test('a change on a page of the sheet survives a lost connection', async () => {
  const { sheet, network, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Apps and tools/ }));
  const files = await sheet.findByRole('checkbox', { name: /^Files/ });
  network.offline = true;
  fireEvent.click(files);
  await waitFor(() => expect(files).toHaveProperty('checked', true));
  expect(saved().apps).toEqual([]);
  network.offline = false;
  await tryAgainNow();
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files' }]));
  expect(files).toHaveProperty('checked', true);
});

test('numbers are saved in every spelling, and also when Escape closes the sheet', async () => {
  const offered: ModelConfigurationCapabilities = { maxOutputTokens: true, creativity: { min: 0, max: 1, step: 0.1 } };
  const { sheet, saved } = await openSetup({}, { optionsOf: async () => offered, listedOptionsOf: async () => offered });
  const creativity = await sheet.findByLabelText('Creativity');
  fireEvent.change(creativity, { target: { value: '7' } });
  fireEvent.blur(creativity);
  expect(sheet.getByText('Enter a number from 0 to 1.')).toBeTruthy();
  expect(saved().options).toBeUndefined();
  fireEvent.change(creativity, { target: { value: '0,7' } });
  fireEvent.blur(creativity);
  await waitFor(() => expect(saved().options).toEqual({ temperature: 0.7 }));

  const longest = sheet.getByLabelText('Longest answer (tokens)');
  fireEvent.change(longest, { target: { value: '5.000' } });
  fireEvent.keyDown(longest, { key: 'Escape' });
  await waitFor(() => expect(saved().options).toEqual({ temperature: 0.7, maxTokens: 5000 }));
});

test('what is saved with an AI can be set at once, and what its program lists comes later', async () => {
  const listed = heldAnswer<ModelConfigurationCapabilities>();
  const listedOptionsOf = jest.fn(() => listed.answer).mockRejectedValueOnce(new Error('It does not start'));
  const { sheet, saved } = await openSetup({}, {
    optionsOf: async () => ({ maxOutputTokens: false, effortLevels: ['low', 'high'] }), listedOptionsOf,
  });
  await choose(await sheet.findByRole('combobox', { name: 'How hard it thinks' }), 'High');
  await waitFor(() => expect(saved().options).toEqual({ effort: 'high' }));
  expect(sheet.getByText('More settings could not be loaded.')).toBeTruthy();

  fireEvent.click(sheet.getByRole('button', { name: 'Try again' }));
  await listed.give({ maxOutputTokens: false, effortLevels: ['low', 'high'], priority: true });
  await choose(await sheet.findByRole('combobox', { name: 'Speed' }), 'Fast');
  await waitFor(() => expect(saved().options).toEqual({ effort: 'high', speed: 'priority' }));
  expect(sheet.queryByText('More settings could not be loaded.')).toBeNull();
});

test('an agent starts at the chosen step and keeps its own apps', async () => {
  const { sheet, saved } = await openSetup({ answerer: agent });
  await choose(await sheet.findByRole('combobox', { name: 'Start at step' }), 'Draft the answers');
  await waitFor(() => expect(saved().options).toEqual({ startAt: 'step-2' }));
  const apps = sheet.getByRole('button', { name: /^Apps and tools/ });
  expect(apps.textContent).toContain('The agent’s own apps');
  fireEvent.click(apps);
  expect(sheet.getByText(/The agent keeps its own apps/)).toBeTruthy();
});

test('an agent with memory uses the chosen ability', async () => {
  const { sheet, saved } = await openSetup({ answerer: { kind: 'memory', id: 'memory-ida', name: 'Ida' } });
  await choose(await sheet.findByRole('combobox', { name: 'Uses the ability' }), 'Write letters');
  await waitFor(() => expect(saved().options).toEqual({ startAt: 'letters' }));
});

test('tools an app no longer has do not count and go away with the next choice', async () => {
  const { sheet, saved } = await openSetup({ apps: [{ server: 'files', tools: ['read_file', 'renamed', 'removed'] }] });
  fireEvent.click(sheet.getByRole('button', { name: /^Apps and tools/ }));
  const chooseTools = await sheet.findByRole('button', { name: 'Choose tools of Files' });
  await waitFor(() => expect(chooseTools.textContent).toBe('1 tool'));
  fireEvent.click(chooseTools);
  fireEvent.click(await sheet.findByRole('checkbox', { name: /^write_file/ }));
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files', tools: ['read_file', 'write_file'] }]));
  fireEvent.click(sheet.getByRole('checkbox', { name: /^search_files/ }));
  fireEvent.click(sheet.getByRole('checkbox', { name: /^send_message/ }));
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files' }]));
});

test('an app that is not connected any more can be taken out', async () => {
  const { sheet, saved } = await openSetup({ apps: [{ server: 'files', tools: ['read_file'] }, { server: 'calendar' }] });
  const row = sheet.getByRole('button', { name: /^Apps and tools/ });
  await waitFor(() => expect(row.textContent).toContain('Files (some tools) and calendar'));
  fireEvent.click(row);
  const gone = await sheet.findByRole('checkbox', { name: /^calendar.*Not connected any more/ });
  fireEvent.click(gone);
  await waitFor(() => expect(saved().apps).toEqual([{ server: 'files', tools: ['read_file'] }]));
  fireEvent.click(sheet.getByRole('checkbox', { name: /^calendar/ }));
  await waitFor(() => expect(saved().apps).toContainEqual({ server: 'calendar' }));
});

test('a branch is changed and a separate copy is made without leaving the page', async () => {
  let projects = [websiteOn('main')];
  const changeProjects = jest.fn(async (action: string, { branch }: { branch: string }) => {
    const isCopy = action === 'addWorktree';
    projects = [isCopy ? websiteOn('new-look', [branch]) : websiteOn(branch)];
    return { projects, ...(isCopy ? { worktree: `/copies/${branch}` } : {}) };
  });
  const { sheet, saved } = await openSetup(inWebsite, {
    projects: async () => projects,
    changeProjects: changeProjects as unknown as SetupServices['changeProjects'],
  });
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  await choose(await sheet.findByRole('combobox', { name: 'Branch' }), 'new-look');
  await waitFor(() => expect(saved().folder).toMatchObject({ path: '/projects/website', branch: 'new-look' }));

  const newBranch = sheet.getByLabelText('New branch');
  fireEvent.change(newBranch, { target: { value: 'my idea' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Make a separate copy' }));
  await waitFor(() => expect(saved().folder).toEqual({ path: '/copies/my-idea', name: 'website', branch: 'my-idea' }));
  expect(changeProjects).toHaveBeenLastCalledWith('addWorktree', expect.objectContaining({ branch: 'my-idea', createBranch: true }));
  expect(sheet.getByRole('combobox', { name: 'Works in' }).textContent).toBe('Separate copy: my-idea');
  expect(sheet.getByLabelText('New branch')).toBe(newBranch);
  expect(newBranch).toHaveProperty('value', '');
  expect(document.activeElement).toBe(newBranch);
});

test('a branch that comes too late does not bring back a folder the person has left', async () => {
  const switching = heldAnswer<{ projects: ProjectInfo[] }>();
  const { sheet, saved } = await openSetup(inWebsite, {
    projects: async () => [websiteOn('main')], changeProjects: () => switching.answer,
  });
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  await choose(await sheet.findByRole('combobox', { name: 'Branch' }), 'new-look');
  fireEvent.click(sheet.getByRole('button', { name: /^No folder/ }));
  await waitFor(() => expect(saved().folder).toBeUndefined());
  await switching.give({ projects: [websiteOn('new-look')] });
  expect(saved().folder).toBeUndefined();
  fireEvent.click(sheet.getByRole('button', { name: /^website/ }));
  await waitFor(() => expect(saved().folder).toMatchObject({ branch: 'new-look' }));
});

test('the path of the folder is copied, also the one of a separate copy', async () => {
  const writeText = jest.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const { sheet } = await openSetup({ folder: { path: '/copies/my-idea', name: 'website', branch: 'my-idea' } });
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Copy path' }));
  expect(await sheet.findByText('Path copied')).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith('/copies/my-idea');
});

test('branches that could not be read say so and can be read again', async () => {
  const unreadable: ProjectInfo = { path: '/projects/website', name: 'website', git: null, gitFailed: true };
  const projects = jest.fn(async () => [websiteOn('main')]).mockResolvedValueOnce([unreadable]);
  const { sheet } = await openSetup(inWebsite, { projects });
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  expect(await sheet.findByText('The branches of this folder could not be read.')).toBeTruthy();
  fireEvent.click(sheet.getByRole('button', { name: 'Try again' }));
  expect(await sheet.findByRole('combobox', { name: 'Branch' })).toBeTruthy();
  expect(sheet.queryByText('The branches of this folder could not be read.')).toBeNull();
});

test('who may not choose folders is told so and is not asked to try again', async () => {
  const projects = jest.fn(async () => { throw Object.assign(new Error('No'), { status: 403 }); });
  const { sheet } = await openSetup({}, { projects });
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  expect(await sheet.findByText('You may not choose folders here. Ask an admin.')).toBeTruthy();
  expect(sheet.queryByRole('button', { name: 'Try again' })).toBeNull();
  await tryAgainNow();
  expect(projects).toHaveBeenCalledTimes(1);
});

function flujoKeepsAddresses(onSaved: (address: string) => void = () => undefined) {
  global.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') onSaved(JSON.parse(String(init.body)).value);
    return { ok: true, json: async () => ({ active: {}, configured: {} }) };
  }) as unknown as typeof fetch;
}

test('one AI of this computer is connected at a time, and one sees which', async () => {
  flujoKeepsAddresses();
  const connecting = heldAnswer<Model>();
  const connectLocal = jest.fn(() => connecting.answer);
  const { sheet, saved } = await openSetup({}, {
    connectLocal, localAis: async () => localAisNow({ wholeContext: ['small', 'big'] }),
  });
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Connect another AI' }));
  fireEvent.click(sheet.getByRole('button', { name: /^An AI that runs here/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'small: Use' }));
  expect(within(sheet.getByRole('button', { name: 'small: Use' })).getByRole('progressbar')).toBeTruthy();
  const other = sheet.getByRole('button', { name: 'big: Use' });
  expect(other).toHaveProperty('disabled', true);
  fireEvent.click(other);
  expect(connectLocal).toHaveBeenCalledTimes(1);
  await connecting.give({ id: 'small', name: 'small', ApiKey: '' });
  await waitFor(() => expect(saved().answerer).toMatchObject({ id: 'small' }));
});

test('an AI that another machine shares answers here, and one hears why that did not work', async () => {
  const machineId = 'm_abcdefghijklmnopqrstuvwxyz';
  let isAwake = false;
  const asked: unknown[] = [];
  const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), text: async () => JSON.stringify(body), json: async () => body });
  global.fetch = (async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/fleet/directory')) {
      return answer({ machines: [{
        machineId, name: 'Workshop', kind: 'desktop', isThis: false, state: 'online', scopesHeld: ['models'],
        offers: { models: [{ id: 'big', name: 'Big', callAs: 'model-Big' }], agents: [], tools: [] },
      }] });
    }
    if (!url.startsWith(`/api/fleet/machines/${machineId}/use`)) return answer([]);
    asked.push(JSON.parse(String(init?.body)));
    return isAwake
      ? answer({ kind: 'model', machineId, localId: 'here', name: 'Big', updated: false })
      : answer({ error: { code: 'PEER_UNREACHABLE', message: 'No answer', retryable: true } }, 502);
  }) as unknown as typeof fetch;
  const { sheet, saved } = await openSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Connect another AI' }));
  fireEvent.click(sheet.getByRole('button', { name: /^From another machine/ }));
  const machine = within(await sheet.findByRole('group', { name: 'Workshop' }));
  fireEvent.click(machine.getByRole('button', { name: 'Big' }));
  expect(await sheet.findByRole('alert')).toBeTruthy();
  expect(saved().answerer.id).not.toBe('here');

  isAwake = true;
  fireEvent.click(machine.getByRole('button', { name: 'Big' }));
  await waitFor(() => expect(saved().answerer).toEqual({ kind: 'ai', id: 'here', name: 'Big · Workshop' }));
  expect(asked.at(-1)).toEqual({ kind: 'model', id: 'model-Big' });
});

test('an Ollama on another machine is found through its address', async () => {
  let address = '';
  flujoKeepsAddresses(value => { address = value; });
  const { sheet } = await openSetup({}, {
    localAis: async () => localAisNow({ ollamaReachable: address === 'http://box:11434', wholeContext: address ? ['there'] : [] }),
  });
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Connect another AI' }));
  fireEvent.click(sheet.getByRole('button', { name: /^An AI that runs here/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Ollama runs on another computer' }));
  const field = await sheet.findByRole('textbox', { name: 'Address of Ollama' });
  fireEvent.change(field, { target: { value: 'http://box:11434' } });
  fireEvent.blur(field);
  expect(await sheet.findByText('there')).toBeTruthy();
});

test('an AI that is ready after its page was left is in the list', async () => {
  const connecting = heldAnswer<Model>();
  const { sheet, saved } = await openSetup({}, {
    connectWithKey: async kind => {
      await connecting.answer;
      return standInServices({ isNew: true }).connectWithKey(kind, { apiKey: '' });
    },
    ais: jest.fn(async () => [{ id: 'late', name: 'late', displayName: 'Late one', ApiKey: '' }]).mockResolvedValueOnce([]),
  });
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  expect(sheet.queryByRole('button', { name: 'Connect another AI' })).toBeNull();
  fireEvent.click(await sheet.findByRole('button', { name: 'Connect an AI' }));
  fireEvent.click(sheet.getByRole('button', { name: /^OpenRouter/ }));
  fireEvent.change(sheet.getByLabelText(/OpenRouter/, { selector: 'input' }), { target: { value: 'made-up' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Connect' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
  expect(sheet.queryByRole('button', { name: /^Late one/ })).toBeNull();
  await connecting.give({ id: 'late', name: 'late', ApiKey: '' });
  expect(await sheet.findByRole('button', { name: /^Late one/ })).toBeTruthy();
  expect(saved().answerer).toMatchObject({ id: 'claude' });
});

test('leaving a field does not write its old words over newer ones from another window', async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
  try {
    let value = '';
    const onSave = jest.fn(async (text: string) => { value = text; return true; });
    const { result, rerender } = renderHook(() => useTyping({ value, onSave }));
    act(() => result.current.type('From here'));
    await act(() => jest.advanceTimersByTimeAsync(5_000));
    expect(onSave.mock.calls).toEqual([['From here']]);
    value = 'From another window';
    rerender();
    expect(result.current.text).toBe('From here');
    act(() => result.current.leave());
    expect(result.current.text).toBe('From another window');
    expect(onSave).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test('what could not be read says so and can be read again', async () => {
  const no = Object.assign(new Error('No'), { status: 400 });
  const agents = jest.fn().mockRejectedValueOnce(no).mockResolvedValue([{ id: 'a', name: 'Mail helper' }]);
  const { sheet } = await openSetup({}, { agents });
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  expect(await sheet.findByText('Your agents could not be loaded.')).toBeTruthy();
  fireEvent.click(sheet.getByRole('button', { name: 'Try again' }));
  expect(await sheet.findByRole('button', { name: 'Mail helper' })).toBeTruthy();
  expect(agents).toHaveBeenCalledTimes(2);
});

test('a folder that is gone says so, and it can be taken off the list', async () => {
  const gone: ProjectInfo = { path: '/projects/old', name: 'old', git: null, missing: true };
  const changeProjects = jest.fn(async () => ({ projects: [websiteOn('main')] }));
  const { sheet, saved } = await openSetup({ folder: { path: '/projects/old', name: 'old' } }, {
    projects: async () => [gone, websiteOn('main')], changeProjects,
  });
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  expect((await sheet.findByRole('button', { name: /^old/ })).textContent).toMatch(/“\/projects\/old” cannot be found/);
  fireEvent.click(sheet.getByRole('button', { name: 'Take “old” off this list' }));
  await waitFor(() => expect(saved().folder).toBeUndefined());
  expect(changeProjects).toHaveBeenCalledWith('remove', { path: '/projects/old' });
  expect(sheet.queryByRole('button', { name: /^old/ })).toBeNull();
});

test('a separate copy can be deleted, and the chat goes back to the folder itself', async () => {
  const changeProjects = jest.fn(async () => ({ projects: [websiteOn('main')] }));
  const { sheet, saved } = await openSetup({ folder: { path: '/copies/idea', name: 'website', branch: 'idea' } }, {
    projects: async () => [websiteOn('main', ['idea'])], changeProjects,
  });
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Delete this copy, keep its branch' }));
  await waitFor(() => expect(saved().folder).toEqual({ path: '/projects/website', name: 'website', branch: 'main' }));
  expect(changeProjects).toHaveBeenCalledWith('removeWorktree', { path: '/projects/website', worktree: '/copies/idea' });
  expect(sheet.queryByRole('button', { name: 'Delete this copy, keep its branch' })).toBeNull();
});
