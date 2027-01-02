/** @jest-environment ./jest.environment.jsdom.cjs */
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { AppFrame } from '@/frontend/components/ui';
import type { SetupComputer } from '@/frontend/chat/setup/connecting';
import type { SetupServices } from '@/frontend/chat/setup/services';
import { NEW_CHAT } from '@/frontend/chat/store';
import StorageContext from '@/frontend/contexts/StorageContext';
import type { ProjectInfo } from '@/frontend/chat/setup/projects';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { ticketService } from '@/frontend/services/ticket';
import type { ChatSetup, NewChat } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import type { LocalAiCapability } from '@/shared/types/model/localAis';
import { completeWindow } from '../../components/chatBox/boxWindow';
import { heldAnswer, showPart, tryAgainNow } from './setupPage';
import { localAisNow, thisComputer } from './standInServices';
import { StandInServer } from '../standInServer';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';
import { stubMatchMedia } from '../../../helpers/scrollStub';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => jest.requireActual('../../components/chatList/navigation'));

beforeAll(completeWindow);
beforeAll(letTheBrowserMeasure);
beforeEach(() => window.localStorage.clear());

const level = () => screen.getByRole('button', { name: /^When it asks you/ });
const opened = () => new URLSearchParams(window.location.search).get('conversation');

type Installation = ComponentProps<typeof StorageContext.Provider>['value'];

async function start({ installation, ...options }: Parameters<typeof showPart>[1] & { installation?: Installation } = {}) {
  window.history.replaceState(null, '', '/');
  const page = installation ? <StorageContext.Provider value={installation}><ChatPage /></StorageContext.Provider> : <ChatPage />;
  const part = await showPart(page, options);
  return { ...part, setupOf: () => part.server.openChat(opened()!, {}).setup };
}

const box = () => screen.getByLabelText('Message');
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }));
const question = () => screen.findByRole('region', { name: 'Who should answer?' });
const sheetOf = async (name: string) => within(await screen.findByRole('dialog', { name }));
const wholeSetup = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Whole setup' }));
  return sheetOf('Setup of this chat');
};
const ai = (id: string, displayName: string): Model => ({ id, name: id, displayName, ApiKey: '' });

test('a message starts a chat with the best connected AI and opens it at once', async () => {
  const { server, setupOf } = await start();
  write('Tidy up my desktop');
  send();
  await waitFor(() => expect(opened()).not.toBeNull());
  await waitFor(() => expect(server.gotText('Tidy up my desktop')).toBe(true));
  expect(setupOf()).toMatchObject({ answerer: { kind: 'ai', id: 'claude', name: 'Claude Sonnet' }, level: 'matters', apps: [] });
});

test('offers the whole setup only beside the choice of who answers', async () => {
  await start();
  fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
  expect(await screen.findByRole('button', { name: 'Whole setup' })).toBeTruthy();
  fireEvent.click((await sheetOf('Who answers')).getByRole('button', { name: /Claude Sonnet/ }));
  fireEvent.click(level());
  expect(screen.queryByRole('button', { name: 'Whole setup' })).toBeNull();
});

test('without an AI the person types first, and one more click connects and sends', async () => {
  const { server, setupOf } = await start({ isNew: true });
  expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  write('What is in this folder?');
  send();

  const ways = within(await question());
  expect(ways.getAllByRole('listitem')[0].textContent).toContain('Your sign-in was found on this computer');
  expect(document.activeElement).toBe(ways.getByRole('heading', { name: 'Who should answer?' }));
  expect(opened()).toBeNull();
  expect(box()).toHaveProperty('value', 'What is in this folder?');

  fireEvent.click(ways.getByRole('button', { name: 'Claude: Use and send' }));
  await waitFor(() => expect(server.gotText('What is in this folder?')).toBe(true));
  expect(setupOf().answerer).toMatchObject({ id: 'claude' });
});

describe('where every chat needs an agent', () => {
  const started = (services?: Partial<SetupServices>) => start({
    services,
    needsAgent: true,
    installation: { globalEnvVars: {}, settings: { modelAccess: { quickChat: false } } } as Installation,
  });

  test('the first agent answers, and no AI is offered', async () => {
    const { server, setupOf } = await started();
    expect(await screen.findByRole('button', { name: 'Who answers: Mail helper' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Who answers: Mail helper' }));
    const setup = await sheetOf('Who answers');
    expect(await setup.findByText('Here every chat needs an agent.')).toBeTruthy();
    expect(setup.queryByText('Claude Sonnet')).toBeNull();
    fireEvent.click(await setup.findByRole('button', { name: /^Shop/ }));
    write('Look at the orders');
    send();
    await waitFor(() => expect(server.gotText('Look at the orders')).toBe(true));
    expect(setupOf().answerer).toEqual({ kind: 'agent', id: 'agent-shop', name: 'Shop' });
  });

  test('without an agent the person learns where to make one, and the words wait', async () => {
    const { server } = await started({ agents: async () => [], agentsWithMemory: async () => [] });
    write('Look at the orders');
    send();
    const help = within(await screen.findByRole('region', { name: 'Here every chat needs an agent.' }));
    expect(help.getByRole('link', { name: 'Open Agents' }).getAttribute('href')).toContain('/flows');
    expect(help.getByRole('link', { name: 'Change this in Settings' })).toBeTruthy();
    expect(server.gotText('Look at the orders')).toBe(false);
    expect(box()).toHaveProperty('value', 'Look at the orders');
  });
});

test('words changed while the question is open are the words that are sent', async () => {
  const { server } = await start({ isNew: true });
  write('First thought');
  send();
  await question();
  write('Second thought');
  fireEvent.click(screen.getByRole('button', { name: 'Claude: Use and send' }));
  await waitFor(() => expect(server.gotText('Second thought')).toBe(true));
  expect(server.gotText('First thought')).toBe(false);
});

test('who chooses an AI before writing sends nothing with it', async () => {
  const { store } = await start({ isNew: true });
  write('Not finished yet');
  fireEvent.click(screen.getByRole('button', { name: 'Who answers: Choose an AI' }));
  await question();
  expect(screen.queryByRole('button', { name: /Use and send/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Claude: Use' }));
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  expect(opened()).toBeNull();
  expect(store.getState().drafts.get(NEW_CHAT)?.text).toBe('Not finished yet');
  await waitFor(() => expect(document.activeElement).toBe(box()));
});

test('an AI that needs a sign-in opens the way to it, and the words go out when one is connected', async () => {
  const { server, setupOf } = await start({ isNew: true });
  write('Hello');
  send();
  await question();
  fireEvent.click(screen.getByRole('button', { name: 'ChatGPT: Use and send' }));
  const sheet = await sheetOf('Connect an AI');
  expect(sheet.getByText(/^Your message waits\. /)).toBeTruthy();
  expect(await sheet.findByRole('link', { name: 'Sign in with ChatGPT' })).toBeTruthy();
  expect(opened()).toBeNull();

  fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
  fireEvent.click(sheet.getByRole('button', { name: /^OpenRouter/ }));
  fireEvent.change(sheet.getByLabelText(/OpenRouter/, { selector: 'input' }), { target: { value: 'made-up' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(server.gotText('Hello')).toBe(true));
  expect(setupOf().answerer).toMatchObject({ id: 'openrouter-paid' });
});

test('an AI connected before writing sends nothing', async () => {
  const { store } = await start({ isNew: true });
  write('Not finished yet');
  fireEvent.click(screen.getByRole('button', { name: 'Who answers: Choose an AI' }));
  await question();
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  const sheet = await sheetOf('Connect an AI');
  expect(sheet.queryByText(/^Your message waits/)).toBeNull();
  fireEvent.click(sheet.getByRole('button', { name: /^OpenAI/ }));
  fireEvent.change(sheet.getByLabelText('OpenAI key'), { target: { value: 'made-up' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Connect' }));
  await screen.findByRole('button', { name: 'Who answers: openai' });
  expect(opened()).toBeNull();
  expect(store.getState().drafts.get(NEW_CHAT)?.text).toBe('Not finished yet');
});

test('on a computer without an AI the main ways stand right there, and the message says that it waits', async () => {
  await start({ isNew: true, services: { subscriptions: async () => [] } });
  write('Hello');
  send();
  const ways = within(await question());
  expect(ways.getByText(/^Your message waits\. /)).toBeTruthy();
  await ways.findByRole('button', { name: 'ChatGPT: Sign in' });
  expect(ways.getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent)).toEqual([
    'ChatGPT: Sign in', 'I don’t pay for an AI: Start for free', 'Claude: Sign in', 'With a key: Connect', 'An AI that runs here: Set up', 'All ways',
  ]);
  expect(ways.queryByText('Another AI')).toBeNull();
  fireEvent.click(ways.getByRole('button', { name: 'With a key: Connect' }));
  const sheet = await sheetOf('Connect an AI');
  expect(sheet.getAllByRole('button', { name: /key/ })[0].textContent).toMatch(/^Claude/);
  fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
  expect(sheet.getByRole('button', { name: /^Google Antigravity/ })).toBeTruthy();
});

test('Antigravity is only asked for its sign-in after a press, because it can open the page of Google', async () => {
  const checkGoogleSignIn = jest.fn(async () => undefined);
  const connectSubscription = jest.fn(async () => undefined);
  await start({ isNew: true, services: { subscriptions: async () => [], checkGoogleSignIn, connectSubscription } });
  write('Hello');
  send();
  const ways = within(await question());
  fireEvent.click(await ways.findByRole('button', { name: 'All ways' }));
  const sheet = await sheetOf('Connect an AI');
  fireEvent.click(await sheet.findByRole('button', { name: /^Google Antigravity/ }));
  expect(await sheet.findByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
  expect(checkGoogleSignIn).not.toHaveBeenCalled();
  fireEvent.click(sheet.getByRole('button', { name: 'I am signed in' }));
  expect(await sheet.findByText(/^FLUJO does not see your sign-in yet\./)).toBeTruthy();
  expect(connectSubscription).toHaveBeenCalledWith('antigravity-cli');
});

test('a program that is here without a sign-in does not hide the other ways, and stands there once', async () => {
  await start({ isNew: true, services: {
    subscriptions: async () => [
      { provider: 'claude-subscription', found: true, ready: false, next: 'paste-token' },
      { provider: 'antigravity-cli', found: true, ready: false, next: 'not-allowed' },
    ],
  } });
  write('Hello');
  send();
  const ways = within(await question());
  const first = await ways.findByRole('button', { name: 'ChatGPT: Sign in' });
  expect(first.className).toContain('MuiButton-contained');
  expect(ways.getAllByRole('listitem').map(item => item.querySelector('strong')?.textContent ?? item.textContent)).toEqual([
    'Google Antigravity', 'ChatGPT', 'I don’t pay for an AI', 'Claude', 'With a key', 'An AI that runs here', 'All ways',
  ]);
  expect(ways.getAllByText('Found on this computer. Sign in once to use it.')).toHaveLength(1);
  expect(ways.queryByText('Another AI')).toBeNull();
});

test('the ways do not move under the person: they come when it is known who may sign in', async () => {
  const computer = heldAnswer<SetupComputer>();
  await start({ isNew: true, services: { subscriptions: async () => [], computer: () => computer.answer } });
  write('Hello');
  send();
  const ways = within(await question());
  expect(await ways.findByRole('status')).toHaveProperty('textContent', 'Looking for sign-ins on this computer…');
  expect(ways.queryAllByRole('button')).toEqual([]);
  await computer.give({ ...thisComputer, maySignIn: false });
  expect(ways.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toContain('Claude: Sign in');
});

test.each([
  ['no program may run', { mayUsePrograms: false, maySignIn: false }, []],
  ['the sign-in belongs to somebody else', { mayUsePrograms: true, maySignIn: false }, ['Claude: Set up']],
])('no sign-in is offered that cannot be used: %s', async (_why, may, offered) => {
  const computer = async () => ({ ...thisComputer, platform: 'linux', canInstall: false, hasClaude: false, isContainer: true, ...may });
  await start({ isNew: true, services: { subscriptions: async () => [], computer } });
  write('Hello');
  send();
  const ways = within(await question());
  await ways.findByRole('button', { name: 'With a key: Connect' });
  await waitFor(() => expect(ways.queryAllByRole('button', { name: /^(ChatGPT|Claude|Google.*): / }).map(button => button.getAttribute('aria-label'))).toEqual(offered));
});

test('an AI that is ready on this computer comes first, with one click', async () => {
  const { server } = await start({ isNew: true, services: { subscriptions: async () => [], localAis: async () => localAisNow({ wholeContext: ['newest', 'older'] }) } });
  write('Hello');
  send();
  const ways = within(await question());
  const use = await ways.findByRole('button', { name: 'newest: Use and send' });
  expect(ways.getAllByRole('button')[0]).toBe(use);
  expect(use.className).toContain('MuiButton-contained');
  expect(ways.getByText(/^Ready on this computer\./)).toBeTruthy();
  expect(ways.queryByRole('button', { name: /^An AI that runs here/ })).toBeNull();
  fireEvent.click(use);
  await waitFor(() => expect(server.gotText('Hello')).toBe(true));
});

test('an AI that Ollama only passes on is offered with where the chat goes, and one that runs here stays on offer', async () => {
  await start({ isNew: true, services: {
    subscriptions: async () => [],
    localAis: async () => localAisNow({ passedOn: [{ name: 'gemma4:cloud', host: 'ollama.com' }] }),
  } });
  write('Hello');
  send();
  const ways = within(await question());
  expect(await ways.findByText('Answers on the internet: what you write goes to ollama.com. It uses your Ollama account.')).toBeTruthy();
  expect(ways.queryByText(/^Ready on this computer\./)).toBeNull();
  expect(ways.getByRole('button', { name: 'gemma4:cloud: Use and send' }).className).toContain('MuiButton-contained');
  expect(ways.getByRole('button', { name: 'ChatGPT: Sign in' }).className).not.toContain('MuiButton-contained');
  expect(ways.getByRole('button', { name: /^An AI that runs here/ })).toBeTruthy();
});

test('an AI of another computer is not called one of this computer', async () => {
  await start({ isNew: true, services: {
    subscriptions: async () => [],
    localAis: async () => localAisNow({ wholeContext: ['newest'], isOllamaHere: false, ollamaUrl: 'http://192.168.1.20:11434' }),
  } });
  write('Hello');
  send();
  const ways = within(await question());
  expect(await ways.findByText('Ready in Ollama at http://192.168.1.20:11434. Costs nothing.')).toBeTruthy();
  expect(ways.queryByText(/this computer/)).toBeNull();
});

test('an Ollama on a computer that is off holds up nothing and is named with its address', async () => {
  const ollamaUrl = 'http://192.168.1.20:11434';
  const off = heldAnswer<LocalAiCapability>();
  await start({ isNew: true, services: {
    subscriptions: async () => [],
    computer: async () => ({ ...thisComputer, ollamaElsewhere: ollamaUrl }),
    localAis: () => off.answer,
  } });
  write('Hello');
  send();
  const ways = within(await question());
  expect(await ways.findByRole('button', { name: 'ChatGPT: Sign in' })).toBeTruthy();
  expect(ways.getByText(`Looking for Ollama at ${ollamaUrl}…`)).toBeTruthy();
  const order = () => ways.getAllByRole('button').map(({ textContent }) => textContent);
  const before = order();
  await off.give(localAisNow({ ollamaReachable: false, isOllamaHere: false, ollamaUrl }));
  expect(await ways.findByText(`Ollama does not answer at ${ollamaUrl}.`)).toBeTruthy();
  expect(order()).toEqual(before);
  expect(ways.queryByRole('button', { name: /^An AI that runs here/ })).toBeNull();
  fireEvent.click(ways.getByRole('button', { name: 'Ollama: Set up' }));
  expect(await screen.findByText(/^Ollama does not answer at .* Start it there, or change the address below\.$/)).toBeTruthy();
});

test('the World is not repeated below the message box', async () => {
  await start({ isNew: true });
  await screen.findByRole('group', { name: /./ });
  expect(screen.queryByRole('link', { name: 'Open the world' })).toBeNull();
  cleanup();
  await start();
  await screen.findByRole('group', { name: /./ });
  expect(screen.queryByRole('link', { name: 'Open the world' })).toBeNull();
});

test('Claude without its program says so before the click', async () => {
  await start({ isNew: true, services: { subscriptions: async () => [], computer: async () => ({ ...thisComputer, hasClaude: false }) } });
  write('Hello');
  send();
  const ways = within(await question());
  expect(await ways.findByRole('button', { name: 'Claude: Set up' })).toBeTruthy();
  expect(ways.getByText(/Needs the program Claude Code\./)).toBeTruthy();
});

test('nothing else wants an answer while a message waits for its first AI', async () => {
  const installation = { globalEnvVars: {}, settings: {}, settingsHydrated: true } as Installation;
  await start({ isNew: true, installation, services: { keysHaveNoPassword: async () => true } });
  expect(await screen.findByText(/^Your saved keys have no password yet/)).toBeTruthy();
  write('Hello');
  send();
  await question();
  expect(screen.queryByText(/^Your saved keys have no password yet/)).toBeNull();
});

test('a way that fails says so and can be tried again', async () => {
  const connectSubscription = jest.fn().mockRejectedValueOnce(new Error('No connection')).mockResolvedValue({
    id: 'claude', name: 'claude', displayName: 'Claude Sonnet', ApiKey: '',
  });
  const { server } = await start({ isNew: true, services: { connectSubscription } });
  write('Hello');
  send();
  await question();
  const use = () => screen.getByRole('button', { name: 'Claude: Use and send' });
  fireEvent.click(use());
  expect(await screen.findByText('This AI could not be connected. Try again.')).toBeTruthy();
  fireEvent.click(use());
  await waitFor(() => expect(server.gotText('Hello')).toBe(true));
});

test('a search for somebody who is not there says so', async () => {
  await start();
  fireEvent.click(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' }));
  const sheet = await sheetOf('Who answers');
  await sheet.findByRole('button', { name: /^Shop/ });
  expect(sheet.queryByText('Not found')).toBeNull();
  fireEvent.change(sheet.getByRole('searchbox'), { target: { value: 'nobody is called this' } });
  expect(sheet.getByText('Not found')).toBeTruthy();
});

test('Enter in the search takes the first one that was found, and nothing when nobody was', async () => {
  await start();
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
  const choices = await sheetOf('Who answers');
  const search = await choices.findByRole('searchbox');
  fireEvent.change(search, { target: { value: 'nobody has this name' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(screen.queryByRole('dialog', { name: 'Setup of this chat' })).toBeNull();
  fireEvent.change(search, { target: { value: 'mail' } });
  await choices.findByRole('button', { name: /^Mail helper/ });
  fireEvent.keyDown(search, { key: 'Enter' });
  await screen.findByRole('button', { name: 'Who answers: Mail helper' });
});

test('a new chat begins with what FLUJO says this person chose last, and shows no level before that is known', async () => {
  const known = heldAnswer<NewChat>();
  await start({ services: { newChat: () => known.answer } });
  expect(screen.queryByRole('button', { name: /^When it asks you/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Folder/ })).toBeNull();
  await known.give({ answerer: { kind: 'agent', id: 'agent-mail', name: 'Mail helper' }, level: 'ask', folder: { path: '/shop', name: 'Shop' } });
  expect(await screen.findByRole('button', { name: 'Who answers: Mail helper' })).toBeTruthy();
  expect(level().textContent).toBe('Ask first');
  expect(screen.getByRole('button', { name: /^Folder/ }).textContent).toBe('Shop');
});

test('an answerer that is gone is replaced by one that is there', async () => {
  const last = { answerer: { kind: 'ai', id: 'claude', name: 'Claude Sonnet' } } as const;
  await start({ last, services: { ais: async () => [ai('other', 'Another one')] } });
  expect(await screen.findByRole('button', { name: 'Who answers: Another one' })).toBeTruthy();
});

test('a new chat says who was deleted, until the person chooses somebody', async () => {
  const claude = { kind: 'ai', id: 'claude', name: 'Claude Sonnet' } as const;
  const missing = { kind: 'ai', id: 'old', name: 'Old AI', trashId: 'model~old', goesOnWith: { kind: 'ai', name: 'Claude Sonnet' } } as const;
  const { store } = await start({ services: { newChat: async chosen => ({ answerer: claude, level: 'matters', ...(chosen?.answerer ? {} : { missing }) }) } });
  expect(await screen.findByText(/Old AI/)).toBeTruthy();
  act(() => store.changeDraft(NEW_CHAT, { setup: { answerer: claude, apps: [], level: 'matters' } }));
  await waitFor(() => expect(screen.queryByText(/Old AI/)).toBeNull());
});

test('a message sent before it is known who answers goes out as soon as it is', async () => {
  const looking = heldAnswer<Model[]>();
  const { server } = await start({ services: { ais: () => looking.answer } });
  write('Quick');
  send();
  expect(opened()).toBeNull();
  expect(screen.getByText(/Your message goes out by itself/)).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  await looking.give([ai('claude', 'Claude Sonnet')]);
  await waitFor(() => expect(server.gotText('Quick')).toBe(true));
});

test('a message sent before it is known where a new chat works waits too, when only who answers was chosen', async () => {
  const known = heldAnswer<NewChat>();
  const claude = { kind: 'ai', id: 'claude', name: 'Claude Sonnet' } as const;
  const { server, store, setupOf } = await start({ services: { newChat: () => known.answer } });
  act(() => store.changeDraft(NEW_CHAT, { setup: { answerer: claude } }));
  write('Quick');
  send();
  expect(opened()).toBeNull();
  expect(screen.getByText(/Your message goes out by itself/)).toBeTruthy();
  await known.give({ answerer: claude, level: 'matters', folder: { path: '/shop', name: 'Shop' } });
  await waitFor(() => expect(server.gotText('Quick')).toBe(true));
  expect(setupOf()).toMatchObject({ answerer: claude, level: 'matters', folder: { path: '/shop' } });
});

test('words written after such a message are not sent with it, and wait in the new chat', async () => {
  const looking = heldAnswer<Model[]>();
  const { server, store } = await start({ services: { ais: () => looking.answer } });
  write('Quick');
  send();
  write('Quick and one more thing');
  await looking.give([ai('claude', 'Claude Sonnet')]);
  await waitFor(() => expect(server.gotText('Quick')).toBe(true));
  expect(store.getState().drafts.get(opened()!)?.text).toBe('and one more thing');
  expect(server.gotText('Quick and one more thing')).toBe(false);
});

test('a look-up that fails is not an installation without an AI', async () => {
  const ais = jest.fn().mockRejectedValueOnce(new Error('It restarts')).mockResolvedValue([ai('claude', 'Claude Sonnet')]);
  const { server } = await start({ services: { ais } });
  expect(screen.getByRole('button', { name: 'Who answers: Looking for your AIs…' })).toBeTruthy();
  write('Hello');
  send();
  expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  await tryAgainNow();
  await waitFor(() => expect(server.gotText('Hello')).toBe(true));
});

test('only when it is known that nobody is there, the question comes and the message waits', async () => {
  const looking = heldAnswer<Model[]>();
  await start({ isNew: true, services: { ais: () => looking.answer } });
  write('Hello');
  send();
  await looking.give([]);
  expect(within(await question()).getByRole('button', { name: 'Claude: Use and send' })).toBeTruthy();
  expect(opened()).toBeNull();
});

test('the setup opens while the AIs are looked up', async () => {
  await start({ services: { ais: () => heldAnswer<Model[]>().answer } });
  expect(await wholeSetup()).toBeTruthy();
});

test('an answer that comes after the person went back changes nothing', async () => {
  const connecting = heldAnswer<Model>();
  const { store } = await start({ isNew: true, services: { connectWithKey: () => connecting.answer } });
  write('Hello');
  send();
  await question();
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  const sheet = await sheetOf('Connect an AI');
  fireEvent.click(sheet.getByRole('button', { name: /^OpenRouter/ }));
  fireEvent.change(sheet.getByLabelText(/OpenRouter/, { selector: 'input' }), { target: { value: 'made-up' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Connect' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
  await connecting.give(ai('late', 'Late one'));
  expect(sheet.getByRole('button', { name: /^OpenRouter/ })).toBeTruthy();
  expect(store.getState().drafts.get(NEW_CHAT)?.setup).toBeUndefined();
  expect(opened()).toBeNull();
});

/** The way to an AI with a key, and a connection that ends when the test lets it end. */
async function connectSlowly() {
  const connecting = heldAnswer<Model>();
  const ais: Model[] = [];
  const page = await start({ isNew: true, services: { ais: async () => [...ais], connectWithKey: () => connecting.answer } });
  write('Hello');
  send();
  await question();
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  const sheet = await sheetOf('Connect an AI');
  fireEvent.click(sheet.getByRole('button', { name: /^OpenRouter/ }));
  fireEvent.change(sheet.getByLabelText(/OpenRouter/, { selector: 'input' }), { target: { value: 'made-up' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Connect' }));
  const isSaved = () => {
    ais.push(ai('late', 'Late one'));
    act(() => { window.dispatchEvent(new Event(MODEL_CATALOG_CHANGED_EVENT)); });
    return connecting.give(ais[0]);
  };
  return { ...page, sheet, ais, isSaved };
}

test('an AI that is ready after its sheet was closed answers, and nothing is sent by itself', async () => {
  const { sheet, isSaved, server } = await connectSlowly();
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await isSaved();
  expect(await screen.findByRole('button', { name: 'Who answers: Late one' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  expect(document.activeElement).toBe(box());
  expect(opened()).toBeNull();
  send();
  await waitFor(() => expect(server.gotText('Hello')).toBe(true));
});

test('an AI that was connected in another window answers when the person comes back', async () => {
  const { sheet, ais } = await connectSlowly();
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  ais.push(ai('elsewhere', 'From another window'));
  fireEvent.focus(window);
  expect(await screen.findByRole('button', { name: 'Who answers: From another window' })).toBeTruthy();
  expect(opened()).toBeNull();
});

test('a message that waited while the AIs were looked up is not sent by an AI that comes much later', async () => {
  const looking = heldAnswer<Model[]>();
  const ais = jest.fn(async () => [ai('later', 'Later one')]).mockReturnValueOnce(looking.answer);
  await start({ isNew: true, services: { ais } });
  write('Hello');
  send();
  await looking.give([]);
  await question();
  fireEvent.focus(window);
  expect(await screen.findByRole('button', { name: 'Who answers: Later one' })).toBeTruthy();
  expect(opened()).toBeNull();
});

test('a sheet shows what it was about until it is gone', async () => {
  await start();
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  const sheet = await wholeSetup();
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  expect(sheet.getByRole('button', { name: /^Who answers/ })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('who answers and where is checked again, also for a draft', async () => {
  const setup: ChatSetup = {
    answerer: { kind: 'agent', id: 'agent-mail', name: 'Old name' }, apps: [], level: 'ask',
    folder: { path: '/gone', name: 'gone' },
  };
  const { store } = await start();
  act(() => store.changeDraft(NEW_CHAT, { setup }));
  await screen.findByRole('button', { name: 'Who answers: Mail helper' });
  expect(level().textContent).toBe('Ask first');

  act(() => store.changeDraft(NEW_CHAT, { setup: { ...setup, answerer: { kind: 'agent', id: 'deleted', name: 'Deleted' } } }));
  expect(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' })).toBeTruthy();
});

test('a draft that says only a part of the setup leaves the rest as usual', async () => {
  const { store } = await start();
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  act(() => store.changeDraft(NEW_CHAT, { setup: { level: 'never' } }));
  await waitFor(() => expect(level().textContent).toBe('Don’t ask'));
});

const website: ProjectInfo = {
  path: '/projects/website',
  name: 'website',
  git: {
    repoRoot: '/projects/website', branch: 'main', head: 'a', changes: 0, upstream: null, ahead: 0, behind: 0,
    branches: ['main'], remoteBranches: [],
    worktrees: [
      { path: '/projects/website', branch: 'main', head: 'a', main: true, managed: false },
      { path: '/copies/look', branch: 'look', head: 'a', main: false, managed: true },
    ],
  },
};
const unreadable: ProjectInfo = { path: '/projects/website', name: 'website', git: null, gitFailed: true };
const setupIn = (folder: ChatSetup['folder']): ChatSetup =>
  ({ answerer: { kind: 'ai', id: 'claude', name: 'Claude Sonnet' }, apps: [], level: 'ask', folder });

/** The page "Folder and branch" of a new chat that works in the first project. */
async function chooseFolder() {
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  const sheet = await wholeSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^website/ }));
  await sheet.findByRole('combobox', { name: 'Branch' });
  const leave = async () => {
    fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  return { sheet, leave };
}

async function folderOfStartedChat({ setupOf }: Awaited<ReturnType<typeof start>>) {
  write('Go on');
  send();
  await waitFor(() => expect(opened()).not.toBeNull());
  return waitFor(() => setupOf().folder);
}

test('a new chat starts on the branch that was just chosen or made', async () => {
  const page = await start();
  const { sheet, leave } = await chooseFolder();
  fireEvent.mouseDown(sheet.getByRole('combobox', { name: 'Branch' }));
  fireEvent.click(await screen.findByRole('option', { name: 'new-look' }));
  const row = () => sheet.getByRole('button', { name: /^Folder and branch/, hidden: true });
  await waitFor(() => expect(row().textContent).toContain('website · new-look'));

  fireEvent.change(sheet.getByLabelText('New branch'), { target: { value: 'my-idea' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Start it in this folder' }));
  await waitFor(() => expect(row().textContent).toContain('website · my-idea'));
  await leave();
  expect(await folderOfStartedChat(page)).toMatchObject({ name: 'website', branch: 'my-idea' });
});

test('a member chooses among the folders of the team, and is not offered to add or remove one', async () => {
  const here = { name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [] };
  knownWorkspaces.set([{ ...here, may: ['read', 'edit', 'run'] }]);
  await start({ services: { projects: async () => [{ ...website, git: null }] } });
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  const sheet = await wholeSetup();
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^website/ }));
  expect(sheet.queryByRole('button', { name: 'Another folder' })).toBeNull();
  act(() => knownWorkspaces.set([here]));
  expect(sheet.getByRole('button', { name: 'Another folder' })).toBeTruthy();
});

test('the chooser shows that a folder is the right one, keeps hidden folders closed, and says what is meant', async () => {
  const folder = (name: string) => ({ name, path: `/home/person/${name}` });
  await start({ services: {
    folder: async path => path.endsWith('Invoices')
      ? { path, parent: '/home/person', home: '/home/person', drives: [], folders: [], files: ['R-0900.txt', 'R-1001.pdf', 'Shop.jpg'] }
      : { path: '/home/person', parent: '/home', home: '/home/person', drives: [], folders: ['Invoices', '.cache', '.config'].map(folder), files: [] },
  } });
  fireEvent.click(await screen.findByRole('button', { name: 'Folder: No folder' }));
  expect(screen.queryByRole('button', { name: 'Whole setup' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Another folder' })).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Choose a folder' }));
  const folders = within(await screen.findByRole('group', { name: 'Choose a folder' }));
  expect(folders.queryByRole('button', { name: '.cache' })).toBeNull();
  fireEvent.click(folders.getByRole('button', { name: '2 hidden folders' }));
  expect(folders.getByRole('button', { name: '.cache' })).toBeTruthy();
  fireEvent.click(folders.getByRole('button', { name: 'Invoices' }));
  expect(await screen.findByText('3 files: R-0900.txt, R-1001.pdf, Shop.jpg')).toBeTruthy();
  expect(screen.queryByText('This folder is empty.')).toBeNull();
});

test('a new chat works in the separate copy that was just made, also when Git cannot be read then', async () => {
  let projects = [website];
  const page = await start({ services: {
    projects: async () => projects,
    changeProjects: async () => {
      projects = [unreadable];
      return { projects, worktree: '/copies/my-idea' };
    },
  } });
  const { sheet, leave } = await chooseFolder();
  fireEvent.change(sheet.getByLabelText('New branch'), { target: { value: 'my-idea' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Make a separate copy' }));
  await sheet.findByText('/copies/my-idea');
  await leave();
  expect(await folderOfStartedChat(page)).toEqual({ path: '/copies/my-idea', name: 'website', branch: 'my-idea' });
});

describe('somebody asks for a separate copy and closes the choice before Git has made it', () => {
  const copy = { path: '/copies/my-idea', name: 'website', branch: 'my-idea' };
  const shop: ProjectInfo = { path: '/projects/shop', name: 'shop', git: null };
  const withCopy: ProjectInfo = {
    ...website,
    git: { ...website.git!, worktrees: [...website.git!.worktrees, { path: copy.path, branch: copy.branch, head: 'a', main: false, managed: true }] },
  };
  const folderButton = () => screen.findByRole('button', { name: /^Folder/ });
  const openChat = (id: string) => act(() => window.history.pushState(null, '', `/chat?conversation=${id}`));
  const waits = 'One moment… Your message goes out by itself.';

  /** `folderOf` tells where a chat worked when this message came in. */
  async function askForCopy({ chat, fails = false }: { chat?: string; fails?: boolean } = {}) {
    const server = new StandInServer();
    for (const id of ['garden', 'trip']) server.addChat({ id, title: id, setup: setupIn({ path: website.path, name: 'website' }) });
    const folders = new Map<string, string | undefined>();
    const take = server.send.bind(server);
    server.send = (id, message) => {
      const answer = take(id, message);
      folders.set(message.text, server.openChat(id, {}).setup.folder?.path);
      return answer;
    };
    const ready = heldAnswer<void>();
    let projects = [website, shop];
    const page = await start({ server, services: {
      projects: async () => projects,
      changeProjects: async () => {
        await ready.answer;
        if (fails) throw new Error('fatal: no room on the disk');
        projects = [withCopy, shop];
        return { projects, worktree: copy.path };
      },
    } });
    if (chat) openChat(chat);
    fireEvent.click(await folderButton());
    if (!chat) {
      fireEvent.click(await screen.findByRole('button', { name: /^website/ }));
      fireEvent.click(await folderButton());
    }
    fireEvent.change(await screen.findByLabelText('New branch'), { target: { value: copy.branch } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a separate copy' }));
    const choice = screen.getByRole('dialog', { name: 'Folder' });
    await within(choice).findByText('Preparing the folder…');
    fireEvent.keyDown(choice, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await folderButton()).textContent).toBe('Preparing the folder…');
    return { ...page, server, folderOf: (text: string) => folders.get(text), gitIsDone: () => ready.give() };
  }
  const sendAndWait = async (text: string) => {
    write(text);
    send();
    expect(await screen.findByText(waits)).toBeTruthy();
  };

  test.each([['a new chat', undefined], ['a chat', 'garden']])('the message of %s waits for the copy and works in it', async (_what, chat) => {
    const { server, folderOf, gitIsDone } = await askForCopy({ chat });
    await sendAndWait('Go on');
    expect(box()).toHaveProperty('value', 'Go on');
    expect(server.gotText('Go on')).toBe(false);
    await gitIsDone();
    await waitFor(() => expect(server.gotText('Go on')).toBe(true));
    expect(folderOf('Go on')).toBe(copy.path);
    expect(screen.queryByText(waits)).toBeNull();
    await waitFor(async () => expect((await folderButton()).textContent).toBe('website'));
  });

  test.each([['a new chat', undefined], ['a chat', 'garden']])('the message of %s also goes out while the person is in another one', async (_what, chat) => {
    const { server, folderOf, gitIsDone } = await askForCopy({ chat });
    await sendAndWait('Go on');
    openChat('trip');
    await waitFor(() => expect(box()).toHaveProperty('value', ''));
    await gitIsDone();
    await waitFor(() => expect(server.gotText('Go on')).toBe(true));
    expect(folderOf('Go on')).toBe(copy.path);
    expect(opened()).toBe('trip');
    expect(server.openChat('trip', {}).setup.folder?.path).toBe(website.path);
  });

  test('what was typed behind it stays in the box of the chat it began', async () => {
    const { server, gitIsDone } = await askForCopy();
    await sendAndWait('Go on');
    write('Go on and tidy up afterwards');
    await gitIsDone();
    await waitFor(() => expect(server.gotText('Go on')).toBe(true));
    await waitFor(() => expect(box()).toHaveProperty('value', 'and tidy up afterwards'));
    expect(opened()).not.toBeNull();
  });

  test('nothing goes out when the person took the words back, and closing another note sends nothing', async () => {
    const { server, gitIsDone } = await askForCopy({ chat: 'garden' });
    await sendAndWait('Go on');
    fireEvent.click(screen.getByRole('button', { name: 'Speak instead of typing' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(await screen.findByText(waits)).toBeTruthy();
    expect(server.gotText('Go on')).toBe(false);
    write('');
    await waitFor(() => expect(screen.queryByText(waits)).toBeNull());
    await gitIsDone();
    await waitFor(() => expect(server.openChat('garden', {}).setup.folder?.path).toBe(copy.path));
    expect(server.gotText('Go on')).toBe(false);
  });

  test('another folder that is chosen meanwhile counts, also when the copy is there later', async () => {
    const { server, folderOf, gitIsDone } = await askForCopy({ chat: 'garden' });
    await sendAndWait('Go on');
    fireEvent.click(await folderButton());
    fireEvent.click(await screen.findByRole('button', { name: /^shop/ }));
    await waitFor(() => expect(server.gotText('Go on')).toBe(true));
    expect(folderOf('Go on')).toBe(shop.path);
    await gitIsDone();
    await tryAgainNow();
    expect(server.openChat('garden', {}).setup.folder?.path).toBe(shop.path);
  });

  test('when Git could not, the words stay, a note says why, and the next message goes to the folder as it is', async () => {
    const { server, folderOf, gitIsDone } = await askForCopy({ chat: 'garden', fails: true });
    await sendAndWait('Go on');
    await gitIsDone();
    const note = within((await screen.findByText('This did not work. The folder is as it was before.')).closest<HTMLElement>('[role=status]')!);
    fireEvent.click(note.getByRole('button', { name: 'Details' }));
    expect(await note.findByText(/no room on the disk/)).toBeTruthy();
    expect(screen.queryByText(waits)).toBeNull();
    expect(box()).toHaveProperty('value', 'Go on');
    expect(server.gotText('Go on')).toBe(false);
    fireEvent.click(note.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByText('This did not work. The folder is as it was before.')).toBeNull());
    send();
    await waitFor(() => expect(server.gotText('Go on')).toBe(true));
    expect(folderOf('Go on')).toBe(website.path);
  });
});

test('the buttons that come up under the name of a new branch are scrolled into view', async () => {
  await start({ services: { projects: async () => [website] } });
  const { sheet } = await chooseFolder();
  const scrolled = jest.mocked(Element.prototype.scrollIntoView);
  scrolled.mockClear();
  fireEvent.change(sheet.getByLabelText('New branch'), { target: { value: 'my-idea' } });
  const button = await sheet.findByRole('button', { name: 'Make a separate copy' });
  expect(scrolled.mock.contexts.some(shown => (shown as Element).contains(button))).toBe(true);
});

test.each([
  ['below, where the box stands high', { top: 120, bottom: 160 }, '160px'],
  ['above, where it stands low', { top: 700, bottom: 740 }, '700px'],
])('the choices open on the side with more room: %s', async (_side, at, top) => {
  await start();
  const button = await screen.findByRole('button', { name: /^Folder/ });
  Object.defineProperty(button, 'offsetParent', { value: document.body });
  button.getBoundingClientRect = () => ({ ...at, left: 20, right: 120, width: 100, height: 40, x: 20, y: at.top, toJSON: () => at });
  fireEvent.click(button);
  expect((await screen.findByRole('dialog', { name: 'Folder' })).style.top).toBe(top);
});

test('a chosen folder stays while Git cannot say whether it is there, and goes when it is gone', async () => {
  const copy = { path: '/copies/look', name: 'website', branch: 'look' };
  const projects = jest.fn(async () => [unreadable]);
  const { store } = await start({ services: { projects } });
  act(() => store.changeDraft(NEW_CHAT, { setup: setupIn(copy) }));
  const folder = () => screen.getByRole('button', { name: /^Folder/ }).textContent;
  await waitFor(() => expect(projects).toHaveBeenCalled());
  await tryAgainNow();
  expect(folder()).toBe('website');

  projects.mockResolvedValue([{ ...website, git: { ...website.git!, worktrees: [website.git!.worktrees[0]] } }]);
  await tryAgainNow();
  await waitFor(() => expect(folder()).toBe('No folder'));
});

test('the branch of a project stays while Git of it cannot be read', async () => {
  const page = await start({ services: { projects: async () => [unreadable] } });
  const folder = { path: '/projects/website', name: 'website', branch: 'look' };
  act(() => page.store.changeDraft(NEW_CHAT, { setup: setupIn(folder) }));
  await tryAgainNow();
  expect(await folderOfStartedChat(page)).toEqual(folder);
});

test('two folders that differ only in capitals are two folders where the computer says so', async () => {
  const site = (path: string): ProjectInfo => ({ path, name: path.split(/[\\/]/).at(-1)!, git: null });
  const { store } = await start({ services: { projects: async () => [site('/srv/Site'), site('/srv/site'), site('C:\\Work\\Shop')] } });
  const folder = () => screen.getByRole('button', { name: /^Folder/ }).textContent;
  act(() => store.changeDraft(NEW_CHAT, { setup: setupIn({ path: '/srv/site', name: 'old name' }) }));
  await waitFor(() => expect(folder()).toBe('site'));
  act(() => store.changeDraft(NEW_CHAT, { setup: setupIn({ path: '/srv/SITE', name: 'gone' }) }));
  await waitFor(() => expect(folder()).toBe('No folder'));
  act(() => store.changeDraft(NEW_CHAT, { setup: setupIn({ path: 'c:/work/shop', name: 'old name' }) }));
  await waitFor(() => expect(folder()).toBe('Shop'));
});

test('an example fills the box and sends nothing', async () => {
  await start();
  fireEvent.click(await screen.findByRole('button', { name: 'Help me answer a customer who complains' }));
  expect(box()).toHaveProperty('value', 'Help me answer a customer who complains');
  expect(document.activeElement).toBe(box());
  expect(opened()).toBeNull();
});

const invoices = 'Go through my invoices: what is still open?';
const startWithInvoices = async (isNew: boolean) => {
  const page = await start({ isNew, services: { projects: async () => [website] } });
  fireEvent.click(await screen.findByRole('button', { name: invoices }));
  return { ...page, sheet: await sheetOf('Setup of this chat') };
};

test('an example about files asks for the folder and then goes on by itself', async () => {
  const { server, setupOf, sheet } = await startWithInvoices(false);
  expect(opened()).toBeNull();
  fireEvent.click(await sheet.findByRole('button', { name: /^website/ }));
  await waitFor(() => expect(server.gotText(invoices)).toBe(true));
  expect(setupOf().folder).toMatchObject({ path: '/projects/website' });
});

test('without an AI such an example asks for the folder, then who answers, and then goes out', async () => {
  const { server, sheet } = await startWithInvoices(true);
  fireEvent.click(await sheet.findByRole('button', { name: /^website/ }));
  const ways = within(await question());
  fireEvent.click(await ways.findByRole('button', { name: 'Claude: Use and send' }));
  await waitFor(() => expect(server.gotText(invoices)).toBe(true));
});

test('an example that has its folder before it is known who answers waits for the question', async () => {
  const looking = heldAnswer<Model[]>();
  const { server } = await start({ isNew: true, services: { ais: () => looking.answer } });
  fireEvent.click(await screen.findByRole('button', { name: invoices }));
  const sheet = within(await screen.findByRole('dialog'));
  fireEvent.click(await sheet.findByRole('button', { name: /^website/ }));
  await looking.give([]);
  fireEvent.click(within(await question()).getByRole('button', { name: 'Claude: Use and send' }));
  await waitFor(() => expect(server.gotText(invoices)).toBe(true));
});

test('who closes the choice of the folder keeps the words, and nothing is sent later', async () => {
  const { sheet } = await startWithInvoices(false);
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(box()).toHaveProperty('value', invoices);
  const again = await wholeSetup();
  fireEvent.click(again.getByRole('button', { name: /^Folder and branch/ }));
  fireEvent.click(await again.findByRole('button', { name: /^website/ }));
  fireEvent.click(again.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.getByRole('button', { name: /^Folder/ }).textContent).toBe('website'));
  expect(opened()).toBeNull();
});

describe('with several people', () => {
  const [here] = knownWorkspaces.get();
  afterEach(() => act(() => knownWorkspaces.set([here])));

  test('somebody who may only look sees the latest chats of the team, and no question', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'older', title: 'Prices of tea', updatedAt: 1_000 });
    server.addChat({ id: 'newer', title: 'Invoices of May', updatedAt: 2_000 });
    knownWorkspaces.set([{ ...here, may: ['read'] }]);
    await start({ server });
    expect(screen.getByRole('heading', { name: 'Latest chats of the team' })).toBeTruthy();
    const latest = within(await screen.findByRole('group', { name: 'Latest chats of the team' }));
    await waitFor(() => expect(latest.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      expect.stringMatching(/^Invoices of May/), expect.stringMatching(/^Prices of tea/),
    ]));
    expect(screen.queryByText('What should we do?')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Examples' })).toBeNull();
    fireEvent.click(latest.getByRole('button', { name: /^Invoices of May/ }));
    expect(opened()).toBe('newer');
    act(() => knownWorkspaces.set([here]));
  });

  test('of many chats only the latest stand there', async () => {
    const server = new StandInServer();
    for (const at of [3, 9, 1, 10, 5, 2, 8, 4, 7, 6]) server.addChat({ id: `chat-${at}`, title: `Chat ${at}`, updatedAt: at * 1_000 });
    knownWorkspaces.set([{ ...here, may: ['read'] }]);
    await start({ server });
    const latest = within(await screen.findByRole('group', { name: 'Latest chats of the team' }));
    await waitFor(() => expect(latest.getAllByRole('button').map(({ textContent }) => /^Chat \d+/.exec(textContent!)?.[0]))
      .toEqual([10, 9, 8, 7, 6, 5, 4, 3].map(at => `Chat ${at}`)));
    act(() => knownWorkspaces.set([here]));
  });

  test('somebody who may only look reads that there are no chats yet', async () => {
    knownWorkspaces.set([{ ...here, may: ['read'] }]);
    await start();
    expect(await screen.findByText(/^There are no chats here yet/)).toBeTruthy();
    act(() => knownWorkspaces.set([here]));
    expect(await screen.findByRole('group', { name: 'Examples' })).toBeTruthy();
  });

  test('without the right to use this computer the examples need no folder, and the choice of the folder says whom to ask', async () => {
    knownWorkspaces.set([{ ...here, may: ['read', 'edit'], admins: ['Ravi', 'Sara'] }]);
    await start();
    const examples = async () => within(await screen.findByRole('group', { name: 'Examples' })).getAllByRole('button').map(({ textContent }) => textContent);
    expect(await examples()).toEqual(['Help me answer a customer who complains', 'Plan quick dinners for this week', 'Explain in simple words how a loan works']);
    act(() => knownWorkspaces.set([{ ...here, may: ['read', 'edit'], admins: ['Ravi', 'Sara'], roots: ['/projects/website'] }]));
    expect(await examples()).toContain(invoices);
    fireEvent.click(screen.getByRole('button', { name: /^Folder/ }));
    expect(await screen.findByText('You need the right to use other folders of this computer. Ravi or Sara can give it to you.')).toBeTruthy();
  });
});

test('examples are not in the way of what the person has written', async () => {
  await start();
  expect(await screen.findByRole('group', { name: 'Examples' })).toBeTruthy();
  write('My own words');
  expect(screen.queryByRole('group', { name: 'Examples' })).toBeNull();
});

test('a search without a result does not bring the examples of the first visit', async () => {
  const server = new StandInServer();
  server.addChat({ id: 'one', title: 'One' });
  const { store } = await start({ server });
  await waitFor(() => expect(store.getState().list.total).toBe(1));
  act(() => store.showList({ q: 'nothing has this name' }));
  await waitFor(() => expect(store.getState().list).toMatchObject({ loaded: true, total: 0 }));
  expect(screen.queryByRole('group', { name: 'Examples' })).toBeNull();
});

test('three things that wait or go on stand on Start, the newest question first', async () => {
  const server = new StandInServer();
  for (const title of ['One', 'Two', 'Three', 'Four']) {
    server.addChat({ id: title, title });
    server.startRun(title);
    server.changeRow(title, { activity: { key: 'chat.step.read', values: { target: 'page.tsx' } } });
  }
  server.ask('Three', 'later', { title: 'Three', text: 'Asked first' });
  server.ask('One', 'latest', { title: 'One', text: 'Asked second' });
  await start({ server });

  const goesOn = within(await screen.findByRole('region', { name: 'Waiting or working' }));
  expect(goesOn.getAllByRole('group', { name: /^(One|Two|Three|Four)$/ }).map(card => card.textContent)).toEqual([
    expect.stringMatching(/^One.*Asked second/), expect.stringMatching(/^Three.*Asked first/),
  ]);
  expect(goesOn.getByRole('button', { name: /Reading page.tsx/ })).toBeTruthy();
  const moreWork = goesOn.getByRole('link', { name: '1 more is at work' });
  expect(moreWork.getAttribute('href')).toBe('/?list=working');
  expect(screen.queryByRole('group', { name: 'Examples' })).toBeNull();
  fireEvent.click(goesOn.getByRole('button', { name: 'Three' }));
  expect(opened()).toBe('Three');
});

test('more new automation answers can be opened from Start', async () => {
  const server = new StandInServer();
  for (const title of ['One', 'Two', 'Three', 'Four']) server.addChat({
    id: title,
    title,
    source: 'schedule',
    plannedExecutionId: title,
    finishedAt: 10,
    automation: { tell: 'always', newest: title, answer: `Answer ${title}` },
  });
  await start({ server });

  const answers = within(await screen.findByRole('region', { name: 'New answers' }));
  expect(answers.getAllByRole('button')).toHaveLength(3);
  const moreAnswers = answers.getByRole('link', { name: '1 new' });
  expect(moreAnswers.getAttribute('href')).toBe('/?list=answers');
});

const failedChats = (...titles: string[]) => {
  const server = new StandInServer();
  for (const title of titles) {
    server.addChat({ id: title, title });
    server.startRun(title);
    server.failRun(title, { message: '402', httpStatus: 402, provider: 'openrouter' });
  }
  return server;
};
const region = async () => within(await screen.findByRole('region', { name: 'Waiting or working' }));

test('one chat that could not finish has its own card, also when it is an automation that nobody is asked about', async () => {
  const server = failedChats();
  server.addChat({ id: 'Report', title: 'Report', source: 'schedule', plannedExecutionId: 'p', status: 'error', finishedAt: 5, lastError: { message: 'x', app: { kind: 'app-silent', app: 'mail' } } });
  await start({ server });
  const card = within((await region()).getByRole('group', { name: 'Report' }));
  expect(card.getByRole('heading', { name: 'App mail does not answer' })).toBeTruthy();
  expect(card.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

test('several chats that could not finish are one card, with the number of the list, and are put away together', async () => {
  const server = failedChats('One', 'Two', 'Three', 'Four', 'Five');
  server.addChat({ id: 'Asks', title: 'Asks' });
  server.ask('Asks', 'q', { title: 'Asks', text: 'Which one?' });
  const { store } = await start({ server });
  const card = within((await region()).getByRole('region', { name: '5 chats could not finish' }));
  expect((await region()).queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(card.getAllByRole('button').map(button => button.textContent)).toEqual([
    'FiveNo credit left at OpenRouter', 'FourNo credit left at OpenRouter', 'ThreeNo credit left at OpenRouter', 'Put all away',
  ]);
  expect(card.getByRole('link', { name: 'Show all' }).getAttribute('href')).toBe('/?list=failed');
  fireEvent.click(card.getByRole('button', { name: 'Put all away' }));
  await waitFor(() => expect(store.getState().list.needsYou).toBe(1));
  expect((await region()).queryByRole('region', { name: /could not finish/ })).toBeNull();
  expect(server.row('One')).toMatchObject({ status: 'error', seenAt: expect.any(Number) });
  const [id] = store.getState().undos.keys();
  await act(() => store.undo(id));
  await waitFor(() => expect(store.getState().list.needsYou).toBe(6));
});

test('a new question never takes the place of the one somebody is about to answer', async () => {
  const server = new StandInServer();
  const ask = (title: string) => {
    server.addChat({ id: title, title });
    server.ask(title, `of ${title}`, { title, text: 'Which one?' });
  };
  ['One', 'Two', 'Three'].forEach(ask);
  await start({ server });
  const goesOn = await region();
  const cards = () => goesOn.getAllByRole('group', { name: /^(One|Two|Three|Four)$/ }).map(card => card.getAttribute('aria-label'));
  expect(cards()).toEqual(['Three', 'Two', 'One']);
  const place = screen.getByRole('region', { name: 'Waiting or working' });
  fireEvent.pointerMove(place);
  act(() => ask('Four'));
  await waitFor(() => expect(goesOn.getByText('1 more needs you')).toBeTruthy());
  expect(cards()).toEqual(['Three', 'Two', 'One']);
  fireEvent.pointerLeave(place);
  expect(cards()).toEqual(['Four', 'Three', 'Two']);
});

test('one failure is put away as several are: only for this person, with its red mark, and with Undo', async () => {
  const server = failedChats('One');
  const { store } = await start({ server });
  fireEvent.click((await region()).getByRole('button', { name: 'Put away' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Waiting or working' })).toBeNull());
  await waitFor(() => expect(server.row('One')).toMatchObject({ status: 'error', seenAt: expect.any(Number), lastError: { httpStatus: 402 } }));
  const [id] = store.getState().undos.keys();
  await act(() => store.undo(id));
  expect((await region()).getByRole('heading', { name: 'No credit left at OpenRouter' })).toBeTruthy();
});

test('a meeting that could not finish offers no "Try again", which is for chats', async () => {
  const server = failedChats();
  server.addChat({ id: 'Talk', title: 'Talk', source: 'meeting', status: 'error', finishedAt: 5, lastError: { message: 'x', code: 'all-failed' } });
  await start({ server });
  const card = within((await region()).getByRole('group', { name: 'Talk' }));
  expect(card.getByRole('heading', { name: /^Nobody could answer\./ })).toBeTruthy();
  expect(card.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(card.getByRole('link', { name: 'Open the meeting' }).getAttribute('href')).toBe('/chat?conversation=Talk');
  expect(card.getByRole('button', { name: 'Put away' })).toBeTruthy();
});

test('a meeting that could not finish for a reason nobody knows says what the person can do there', async () => {
  const server = failedChats();
  server.addChat({ id: 'Talk', title: 'Talk', source: 'meeting', status: 'error', finishedAt: 5, lastError: { message: 'x' } });
  await start({ server });
  const card = within((await region()).getByRole('group', { name: 'Talk' }));
  expect(card.getByText('In the meeting you see what happened and can let it go on.')).toBeTruthy();
  expect(card.queryByText(/Try again/)).toBeNull();
});

test('a question of a chat that could not finish stands there as a question', async () => {
  const server = failedChats('One');
  server.ask('One', 'q', { title: 'One', text: 'Which one?' });
  server.changeRow('One', { waitingFor: 'question', waitingText: 'Which one?' });
  await start({ server });
  expect((await region()).getAllByRole('group', { name: 'One' }).map(card => card.textContent)).toEqual([expect.stringContaining('Which one?')]);
});

test('a question that comes after the last one was answered has its card, also when the focus was on that answer', async () => {
  const server = new StandInServer();
  const ask = (title: string) => {
    server.addChat({ id: title, title });
    server.ask(title, `of ${title}`, { title, kind: 'approval', text: 'write_file', actions: ['approve', 'reject'], options: { tool: 'write_file' } });
  };
  server.addChat({ id: 'Works', title: 'Works' });
  server.startRun('Works');
  ask('One');
  await start({ server });
  const allow = (await region()).getByRole('button', { name: 'Allow' });
  allow.focus();
  fireEvent.click(allow);
  await waitFor(() => expect(screen.queryByRole('group', { name: 'One' })).toBeNull());
  act(() => ask('Two'));
  await waitFor(async () => expect((await region()).getByRole('group', { name: 'Two' })).toBeTruthy());
});

test('what failed and what works stays under the hand when more of it comes, and the numbers go on', async () => {
  const server = failedChats('One');
  const work = (title: string) => {
    server.addChat({ id: title, title });
    server.startRun(title);
  };
  const fail = (title: string) => {
    work(title);
    server.failRun(title, { message: 'x' });
  };
  ['Work 1', 'Work 2', 'Work 3'].forEach(work);
  await start({ server });
  const place = await screen.findByRole('region', { name: 'Waiting or working' });
  const goesOn = within(place);
  const buttons = () => goesOn.getAllByRole('button').map(button => button.textContent);
  const before = buttons();
  expect(before.slice(0, 4)).toEqual(['One', 'Details', 'Try again', 'Put away']);
  fireEvent.pointerMove(place);
  act(() => { fail('Two'); work('Work 4'); });
  await waitFor(() => expect(goesOn.getByText('2 more are at work')).toBeTruthy());
  expect(buttons()).toEqual(before);
  fireEvent.pointerLeave(place);
  await waitFor(() => expect(goesOn.getByRole('region', { name: '2 chats could not finish' })).toBeTruthy());
  fireEvent.pointerMove(place);
  const named = () => within(goesOn.getByRole('region', { name: /chats could not finish/ })).getAllByRole('button').map(button => button.textContent);
  const two = named();
  act(() => fail('Three'));
  await waitFor(() => expect(goesOn.getByRole('region', { name: '3 chats could not finish' })).toBeTruthy());
  expect(named()).toEqual(two);
  fireEvent.pointerLeave(place);
  expect(named()).toHaveLength(two.length + 1);
});

test('says how many chats are at work when there is no room for one of them', async () => {
  const server = failedChats('Failed');
  for (const title of ['One', 'Two', 'Three']) {
    server.addChat({ id: title, title });
    server.ask(title, `of ${title}`, { title, text: 'Which one?' });
  }
  server.addChat({ id: 'Works', title: 'Works' });
  server.startRun('Works');
  await start({ server });
  expect((await region()).getByText('1 chat is at work')).toBeTruthy();
});

test('what goes on is the same as in the list, whatever the list shows now, and an archived chat waits quietly', async () => {
  const server = new StandInServer();
  for (const title of ['One', 'Two', 'Three', 'Four', 'Put aside']) {
    server.addChat({ id: title, title, ...(title === 'Put aside' ? { archivedAt: 5 } : {}) });
    server.startRun(title);
  }
  server.ask('Put aside', 'quiet', { title: 'Put aside', text: 'Asked in the archive' });
  const { store } = await start({ server });
  const goesOn = within(await screen.findByRole('region', { name: 'Waiting or working' }));
  const shown = () => goesOn.getAllByRole('button').length;
  expect(shown()).toBe(3);
  expect(store.getState().matters.size).toBe(1);
  expect(screen.queryByText('Asked in the archive')).toBeNull();
  act(() => store.showList({ q: 'Two' }));
  await waitFor(() => expect(store.getState().list).toMatchObject({ loaded: true, total: 1 }));
  expect(shown()).toBe(3);
});

test('what stands below the box comes at once when it is known, so nothing moves away under the hand', async () => {
  const tickets = heldAnswer<Awaited<ReturnType<typeof ticketService.listTickets>>>();
  const listTickets = jest.spyOn(ticketService, 'listTickets').mockReturnValue(tickets.answer);
  const server = new StandInServer();
  server.addChat({ id: 'One', title: 'One' });
  server.startRun('One');
  server.ask('One', 'asked', { title: 'One', text: 'Which one?' });
  const { store } = await start({ server });
  await waitFor(() => expect(store.getState().matters.size).toBe(1));
  expect(screen.queryByRole('region', { name: 'Waiting or working' })).toBeNull();
  await tickets.give({ items: [{ id: 't', title: 'Clean up', status: 'open', labels: [], createdAt: 1 }], total: 1 } as never);
  const card = await screen.findByRole('region', { name: 'Waiting or working' });
  const ticket = screen.getByText('Clean up');
  expect(card.compareDocumentPosition(ticket) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  listTickets.mockRestore();
});

test.each([[false, 'search'], [true, 'body']])('who chooses who answers can type a name at once, but no keyboard comes up over it (touch: %s)', async (isTouch, focused) => {
  const giveBack = stubMatchMedia(query => isTouch && query.includes('coarse'));
  await start();
  fireEvent.click(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' }));
  const sheet = await sheetOf('Who answers');
  const search = sheet.getByRole('searchbox');
  await waitFor(() => expect(document.activeElement === search).toBe(focused === 'search'));
  giveBack();
});

test.each([true, false])('says how far chats of other apps are where the list of chats is out of sight (phone: %s)', async isPhone => {
  const giveBack = stubMatchMedia(query => !isPhone && query.includes('min-width'));
  const usualFetch = global.fetch;
  const imports = [{ id: 'j', createdAt: 1, state: 'running', progress: 0.42, came: [], alreadyHere: 0, damaged: 0, notRead: [] }];
  const looks = jest.fn(() => ({ imports }));
  global.fetch = jest.fn(async (address: unknown) => (
    { ok: true, status: 200, json: async () => String(address).split('?')[0] === '/api/chat-imports' ? looks() : {} } as Response
  ));
  window.history.replaceState(null, '', '/');
  await showPart(<AppFrame column={null} waiting={0} isWorld={false}><ChatPage /></AppFrame>);
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  if (isPhone) await screen.findByRole('button', { name: 'Bringing in chats, 42%' });
  expect(looks.mock.calls.length > 0).toBe(isPhone);
  global.fetch = usualFetch;
  giveBack();
});

test('beside the steps of an agent it is only about this chat, which says that it only tries that agent', async () => {
  const around = document.createElement('iframe');
  around.setAttribute('data-flujo-avatar-panel', 'true');
  around.setAttribute('data-tried-agent', 'invoices');
  const inside = jest.spyOn(window, 'frameElement', 'get').mockReturnValue(around);
  const server = new StandInServer();
  server.addChat({ id: 'One', title: 'One' });
  server.startRun('One');
  const sent = jest.spyOn(server, 'send');
  await start({ server });
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  expect(screen.queryByRole('region', { name: 'Waiting or working' })).toBeNull();
  write('Try this');
  send();
  await waitFor(() => expect(opened()).not.toBeNull());
  await waitFor(() => expect(sent).toHaveBeenCalledWith(opened(), expect.objectContaining({ text: 'Try this', isTrial: true })));
  inside.mockRestore();
});

describe('a chat that was brought in while nobody could answer', () => {
  const nobody = { kind: 'ai', id: '', name: '' } as const;
  const broughtIn = async (options: Parameters<typeof showPart>[1] = {}) => {
    const server = new StandInServer();
    server.addChat({ id: 'old', title: 'Old chat', setup: { answerer: nobody, apps: [], level: 'matters' } });
    window.history.replaceState(null, '', '/chat?conversation=old');
    return showPart(<ChatPage />, { server, isNew: true, ...options });
  };

  test('asks who should answer right there, and the message goes out afterwards', async () => {
    const { server } = await broughtIn();
    await screen.findByRole('button', { name: 'Who answers: Choose an AI' });
    write('Go on, please');
    send();
    const ways = within(await question());
    expect(box()).toHaveProperty('value', 'Go on, please');
    fireEvent.click(ways.getByRole('button', { name: 'Claude: Use and send' }));
    await waitFor(() => expect(server.gotText('Go on, please')).toBe(true));
    expect(server.openChat('old', {}).setup.answerer).toMatchObject({ id: 'claude' });
    expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  });

  test('the button asks too, and sends nothing', async () => {
    const { server } = await broughtIn();
    write('Not finished yet');
    fireEvent.click(await screen.findByRole('button', { name: 'Who answers: Choose an AI' }));
    fireEvent.click(within(await question()).getByRole('button', { name: 'Claude: Use' }));
    expect(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' })).toBeTruthy();
    expect(server.gotText('Not finished yet')).toBe(false);
  });
});

test('a chat whose folder is gone says so until the folder is back, and offers another one', async () => {
  const server = new StandInServer();
  const folder = { path: '/projects/old', name: 'old' };
  server.addChat({ id: 'trip', title: 'Trip', setup: { answerer: { kind: 'ai', id: 'claude', name: 'Claude' }, apps: [], level: 'ask', folder } });
  const folderState = jest.fn(async () => ({ missing: true, agentsCanWork: true }));
  window.history.replaceState(null, '', '/chat?conversation=trip');
  await showPart(<ChatPage />, { server, services: { folderState } });
  const note = await screen.findByText(/The folder “old” cannot be found/);
  fireEvent.click(within(note).getByRole('button', { name: 'Choose a folder' }));
  expect(await (await sheetOf('Setup of this chat')).findByRole('group', { name: 'Folder and branch' })).toBeTruthy();

  folderState.mockResolvedValue({ missing: false, agentsCanWork: true });
  fireEvent.focus(window);
  await waitFor(() => expect(screen.queryByText(/cannot be found/)).toBeNull());
});

test('what waits on another machine stands on Start with the name of the machine', async () => {
  const server = new StandInServer();
  server.askElsewhere({ id: 'm_studio', name: 'Studio' }, 'Trip', 'question');
  await start({ server });
  const card = await screen.findByRole('group', { name: 'Trip' });
  expect(card.textContent).toMatch(/Studio.*Which one\?/);
  fireEvent.click(within(card).getByRole('button', { name: 'Trip' }));
  expect(new URLSearchParams(window.location.search).get('conversation')).toBe('m_studio~Trip');
});
