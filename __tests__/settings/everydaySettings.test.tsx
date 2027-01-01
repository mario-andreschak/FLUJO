/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import '../helpers/pageBesideRealServer';
import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { chooseOption } from '../helpers/chooseOption';
import { SAVES_ITSELF } from '@/frontend/services/pageBuild';
import { StorageKey } from '@/shared/types/storage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

/** The stage has started FLUJO already, without its handlers for the end of the process. */
jest.mock('@/app/api/init/route', () => ({ GET: async () => Response.json({ success: true }) }));

jest.setTimeout(180_000);

let flujo: RealChatServer;

beforeAll(async () => {
  // FLUJO answers whenever it is ready, not within an `act`.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  configure({ getElementError: message => new Error(message?.split('\n')[0]) });
  letTheBrowserMeasure();
  stubMatchMedia(() => false);
  Object.assign(process.env, { NO_UPDATE_NOTIFIER: '1', FLUJO_TELEMETRY_URL: 'http://127.0.0.1:9' });
  flujo = await RealChatServer.start();
  process.env.FLUJO_RUNTIME_ENV_DIR = process.env.FLUJO_DATA_DIR;
});
afterEach(cleanup);
afterAll(() => flujo.close());

/** Opens the page anew, as after a reload. */
async function openSettings(section: string): Promise<void> {
  cleanup();
  window.history.replaceState(null, '', `/settings?section=${section}`);
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@/frontend/contexts/ThemeContext') as typeof import('@/frontend/contexts/ThemeContext');
  const { StorageProvider } = require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext');
  const { default: Settings } = require('@/frontend/components/Settings') as typeof import('@/frontend/components/Settings');
  await act(async () => { render(<I18nProvider><ThemeProvider><StorageProvider><Settings /></StorageProvider></ThemeProvider></I18nProvider>); });
}

const shows = (state: () => unknown, waitingFor: string) => waitUntil(async () => Boolean(await state()), { waitingFor });
const isSaved = (setting: HTMLElement) => shows(
  () => setting.closest(`[${SAVES_ITSELF}]`)?.querySelector('[role="status"]')?.textContent === 'Saved', 'the page to say "Saved"');

/** What the query finds, once it is there. */
async function found<Part>(find: () => Part | null, what: string): Promise<Part> {
  let part: Part | null = null;
  await waitUntil(() => (part = find()) !== null, { waitingFor: what });
  return part!;
}

/** The place of a setting that is still on its way does not count. */
const isThere = (part: HTMLElement) => !part.closest('[inert]');
const roleOf = <Part extends HTMLElement>(role: string, name: string | RegExp) => found(
  () => screen.queryAllByRole<Part>(role, { name }).find(isThere) ?? null, `the ${role} "${name}"`);
const settingOf = (name: string) => roleOf<HTMLInputElement>('switch', name);
const choiceOf = (name: string) => roleOf('combobox', name);
const fieldOf = (name: string) => found(
  () => screen.queryAllByLabelText<HTMLInputElement>(name).find(isThere) ?? null, `the field "${name}"`);
const words = (text: string) => found(() => screen.queryByText(text), `"${text}"`);

async function turn(name: string): Promise<void> {
  const setting = await settingOf(name);
  fireEvent.click(setting);
  await isSaved(setting);
}

async function turnOn(name: string): Promise<void> {
  if (!(await settingOf(name)).checked) await turn(name);
}

async function choose(name: string, option: string | RegExp): Promise<void> {
  const choice = await choiceOf(name);
  await chooseOption(name, option);
  await isSaved(choice);
}

async function typeInto(name: string, text: string): Promise<void> {
  const field = await fieldOf(name);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: 'Enter' });
}

const press = async (name: string | RegExp) => { fireEvent.click(await roleOf('button', name)); };

/** Another window, a program or a friend at another computer. */
async function elsewhere(method: string, address: string, body?: unknown): Promise<Response> {
  return fetch(address, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
}

describe('everyday work in Settings', () => {
  it('keeps what was chosen in "Running and limits", also after a restart', async () => {
    await openSettings('running');
    await turn('Go on with work after a restart');
    await choose('Size of an AI team', /^Large/);
    await choose('Shorten long results of tools', '32 KB');
    await press('Set the numbers yourself');
    await typeInto('Helpers working at once', '0');
    expect(await words('Use a whole number from 1 up, or leave it empty.')).toBeVisible();
    await typeInto('Helpers working at once', '7');
    await isSaved(await fieldOf('Helpers working at once'));
    await typeInto('Tell me when a month costs more than', '1,000');
    await turn('Pause automations then');

    await flujo.restart();
    await openSettings('running');
    expect(await settingOf('Go on with work after a restart')).not.toBeChecked();
    await shows(async () => (await choiceOf('Size of an AI team')).textContent?.startsWith('Large'), 'the saved size of a team');
    await shows(async () => (await choiceOf('Shorten long results of tools')).textContent === '32 KB', 'the saved limit');
    expect(await fieldOf('Helpers working at once')).toHaveValue('7');
    expect(await settingOf('Pause automations then')).toBeChecked();
    expect(await fieldOf('Tell me when a month costs more than')).toHaveValue('1000');

    await typeInto('Tell me when a month costs more than', '1.234,50');
    await isSaved(await fieldOf('Tell me when a month costs more than'));
    await typeInto('Helpers working at once', '');
    await isSaved(await fieldOf('Helpers working at once'));
    await openSettings('running');
    await shows(async () => (await fieldOf('Tell me when a month costs more than')).value === '1234.5', 'the new amount');
    await press('Set the numbers yourself');
    expect(await fieldOf('Helpers working at once')).toHaveValue('');
  });

  it('lets a second chat wait for its place when only one agent may work at once', async () => {
    await openSettings('agentCapacity');
    await typeInto('Agents working at once in one workspace', '1');
    await isSaved(await fieldOf('Agents working at once in one workspace'));
    flujo.ai.thinks = true;
    const send = (chat: string) => flujo.api().sendMessage(chat, { clientId: `message-${chat}`, text: `Count the ${chat}`, when: 'now', setup: realSetup });
    await send('apples');
    await waitUntil(() => flujo.ai.isThinkingAbout('Count the apples'), { waitingFor: 'the first chat to work' });
    await send('pears');
    await waitUntil(async () => (await flujo.api().openChat('pears', {})).run?.waitsFor === 'place', { waitingFor: 'the second chat to wait' });
    expect(flujo.ai.isThinkingAbout('Count the pears')).toBe(false);
    await flujo.ai.goOn('Count the apples');
    await waitUntil(() => flujo.ai.isThinkingAbout('Count the pears'), { waitingFor: 'the second chat to work' });
    flujo.ai.finishAll();
    await typeInto('Agents working at once in one workspace', '');
    await isSaved(await fieldOf('Agents working at once in one workspace'));
  });

  it('shows a shared value at once wherever it was added, and never takes away what somebody is typing', async () => {
    await openSettings('globalEnv');
    await press('Add a value');
    await typeInto('Name', 'CITY');
    fireEvent.change(await fieldOf('Value'), { target: { value: 'Bern' } });
    await press('Save');
    await waitUntil(() => screen.queryByLabelText('CITY') !== null, { waitingFor: 'the saved value' });

    const metadata = { isSecret: false };
    await elsewhere('POST', '/api/env', { action: 'setAll', variables: { COUNTRY: { value: 'Peru', metadata } } });
    expect(await fieldOf('COUNTRY')).toHaveValue('Peru');

    fireEvent.change(await fieldOf('CITY'), { target: { value: 'Lima' } });
    await elsewhere('POST', '/api/env', { action: 'setAll', variables: { CITY: { value: 'Cusco', metadata }, RIVER: { value: 'Ucayali', metadata } } });
    await press('Save');
    const question = await found(() => screen.queryByRole('dialog', { name: 'Changed in the meantime' }), 'the question');
    expect(question).toHaveTextContent('CITY is now “Cusco”.');
    fireEvent.click(within(question).getByRole('button', { name: 'Save mine' }));
    expect(await fieldOf('RIVER')).toHaveValue('Ucayali');

    await flujo.restart();
    await openSettings('globalEnv');
    expect(await fieldOf('CITY')).toHaveValue('Lima');
    expect(await fieldOf('COUNTRY')).toHaveValue('Peru');
  });

  it('shows the saved settings although FLUJO could not be reached when the page opened', async () => {
    await openSettings('running');
    if ((await settingOf('Go on with work after a restart')).checked) await turn('Go on with work after a restart');
    await flujo.restart(async () => {
      await openSettings('running');
      expect(await settingOf('Go on with work after a restart')).toBeChecked();
    });
    await shows(async () => !(await settingOf('Go on with work after a restart')).checked, 'the saved choice');
  });

  it('saves a choice FLUJO could not hear at first, although the page was left meanwhile', async () => {
    await openSettings('folderAccess');
    const ask = await settingOf('Ask before a view of an app opens');
    await flujo.restart(async () => {
      fireEvent.click(ask);
      expect(await words('Not saved yet. FLUJO keeps trying.')).toBeVisible();
      cleanup();
    });
    await waitUntil(async () => (await (await elsewhere('GET', '/api/storage?key=speech_settings&defaultValue=null')).json()).value?.mcp?.requireAppLaunchClick === true,
      { waitingFor: 'the choice to be saved' });
    await openSettings('folderAccess');
    await shows(async () => (await settingOf('Ask before a view of an app opens')).checked, 'the saved choice');
  });

  it('keeps the look of FLUJO, and speaks the chosen language at once and after a restart', async () => {
    await openSettings('appearance');
    await choose('Colors', 'Dark');
    expect(document.documentElement).toHaveClass('dark-theme');
    await choose('Landscape', 'Off');
    await choose('Show the work in chats', 'Everything');
    await chooseOption('Language', 'Deutsch');
    await choiceOf('Sprache');

    window.localStorage.removeItem('flujo-theme');
    await flujo.restart();
    await openSettings('appearance');
    await shows(async () => (await choiceOf('Farben')).textContent === 'Dunkel', 'the saved colors');
    await shows(async () => (await choiceOf('Landschaft')).textContent === 'Aus', 'the saved landscape');
    expect(await choiceOf('Arbeit in Chats zeigen')).toHaveTextContent('Alles');
    await chooseOption('Sprache', 'English');
    await choose('Colors', 'Same as my computer');
    expect(document.documentElement).not.toHaveClass('dark-theme');
  });

  it('keeps what agents and apps may do, also after a restart', async () => {
    await elsewhere('POST', '/api/mcp/app-consent', { serverName: 'filesystem', uri: 'ui://filesystem/files.html', decision: 'deny-always' });
    await openSettings('access');
    await choose('This computer asks at least', 'Before every use of a tool');
    await turn('Be counted once a day');
    await turnOn('Ask before a view of an app opens');
    await shows(async () => (await choiceOf('filesystem')).textContent === 'Stays closed', 'the decision for the app');
    await choose('filesystem', 'Opens by itself');

    await flujo.restart();
    await openSettings('access');
    await shows(async () => (await choiceOf('This computer asks at least')).textContent === 'Before every use of a tool', 'the saved rule');
    await shows(async () => !(await settingOf('Be counted once a day')).checked, 'the saved no');
    await shows(async () => (await choiceOf('filesystem')).textContent === 'Opens by itself', 'the changed decision');
    await chooseOption('filesystem', 'Ask again');
    await words('Nothing yet.');
  });

  it('keeps an app ready, and lets helpers from outside work in the chosen folder only', async () => {
    await openSettings('mcpStartup');
    await press(/^Choose apps \(0 of/);
    await turn('Files');
    await turn('Let teams use Claude Code or Codex as members');
    await typeInto('Folder for outside members', 'C:/work/team');
    await isSaved(await fieldOf('Folder for outside members'));
    await flujo.restart();
    await openSettings('mcpStartup');
    await press(/^Choose apps \(1 of/);
    expect(await settingOf('Files')).toBeChecked();
    await turn('Files');
    await openSettings('ultrateam');
    expect(await settingOf('Let teams use Claude Code or Codex as members')).toBeChecked();
    expect(await fieldOf('Folder for outside members')).toHaveValue('C:/work/team');
    await typeInto('Folder for outside members', '');
    await isSaved(await fieldOf('Folder for outside members'));
    await openSettings('ultrateam');
    expect(await fieldOf('Folder for outside members')).toHaveValue('');
  });

  it('offers the microphone once an AI understands speech, and keeps the chosen one', async () => {
    await openSettings('speech');
    await words('Add an AI model');
    const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
    const models = await loadItem<Record<string, unknown>[]>(StorageKey.MODELS, []);
    await saveItem(StorageKey.MODELS, [...models, ...['whisper-1', 'gpt-4o-transcribe'].map(name => ({ ...models[0], id: name, name }))]);
    await openSettings('speech');
    await choose('AI model that writes it down', 'gpt-4o-transcribe');
    await choose('Language you speak', 'Spanish');
    await flujo.restart();
    await openSettings('speech');
    await shows(async () => (await choiceOf('AI model that writes it down')).textContent === 'gpt-4o-transcribe', 'the saved AI');
    expect(await choiceOf('Language you speak')).toHaveTextContent('Spanish');
    await turn('Show the microphone at the message box');
    expect(screen.queryByRole('combobox', { name: 'Language you speak' })).toBeNull();
  });

  it('saves a value for the next start when the page is left, and says what cannot work', async () => {
    await openSettings('runtimeEnv');
    const name = 'FLUJO_MCP_APP_SANDBOX_PORT';
    await typeInto(name, 'abc');
    await shows(async () => (await fieldOf(name)).getAttribute('aria-invalid') === 'true', 'the problem at the field');
    fireEvent.change(await fieldOf(name), { target: { value: '4311' } });
    await chooseOption('Groups of settings', 'General');
    await choiceOf('Colors');
    await openSettings('runtimeEnv');
    await shows(async () => (await fieldOf(name)).value === '4311', 'the saved port');
  });

  it('allows a website that was turned away, and takes that back', async () => {
    const ask = async () => {
      const { NextRequest } = require('next/server') as typeof import('next/server');
      const { turnAwayWebsite } = flujo.part<typeof import('@/backend/services/websites/door')>('backend/services/websites/door');
      return turnAwayWebsite(new NextRequest('http://localhost:4200/v1/chat/completions', {
        method: 'POST', headers: { host: 'localhost:4200', origin: 'https://notes.example', 'sec-fetch-site': 'cross-site' },
      }), false);
    };
    await openSettings('websites');
    await words('No other website may use FLUJO.');
    expect((await ask())?.status).toBe(403);
    await press('Allow: https://notes.example');
    await words('https://notes.example may use FLUJO now.');
    expect(await ask()).toBeNull();
    await flujo.restart();
    expect(await ask()).toBeNull();
    await openSettings('websites');
    await press('Take back: https://notes.example');
    await words('https://notes.example may no longer use FLUJO.');
    expect((await ask())?.status).toBe(403);
  });

  it('tells how full the disk is and tidies up', async () => {
    await openSettings('storageUsage');
    await words('Free on this disk');
    await press('Tidy up now');
    await words('Nothing to tidy up. Everything stored still belongs to something.');
  });
});
