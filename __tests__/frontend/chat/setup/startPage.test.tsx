/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DemoBoxOfNewChat } from '@/frontend/chat/StartDemo';
import { StartPage } from '@/frontend/chat/StartPage';
import { NEW_CHAT } from '@/frontend/chat/store';
import type { ProjectInfo } from '@/frontend/hooks/useProjects';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import { heldAnswer, letTheBrowserMeasure, showPart, tryAgainNow } from './setupPage';
import { StandInServer } from '../standInServer';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

beforeAll(letTheBrowserMeasure);
beforeEach(() => window.localStorage.clear());

async function start(options: Parameters<typeof showPart>[1] = {}) {
  const onOpenChat = jest.fn();
  const part = await showPart(
    <StartPage onOpenChat={onOpenChat} renderBox={box => <DemoBoxOfNewChat {...box} />} />,
    options,
  );
  const opened = () => onOpenChat.mock.calls.at(-1)?.[0] as string;
  return { ...part, onOpenChat, setupOf: () => part.server.openChat(opened(), {}).setup };
}

const box = () => screen.getByLabelText('Message');
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }));
const question = () => screen.findByRole('region', { name: 'Who should answer?' });
const sheetOf = async (name: string) => within(await screen.findByRole('dialog', { name }));
const ai = (id: string, displayName: string): Model => ({ id, name: id, displayName, ApiKey: '' });

/** Uses the start page once, so that the next one finds what it left on the device. */
async function useOnce(options?: Parameters<typeof showPart>[1], before?: () => Promise<void>) {
  const page = await start(options);
  await before?.();
  write('Hello');
  send();
  await waitFor(() => expect(page.onOpenChat).toHaveBeenCalled());
  page.unmount();
}

test('a message starts a chat with the best connected AI and opens it at once', async () => {
  const { onOpenChat, server, setupOf } = await start();
  write('Tidy up my desktop');
  send();
  await waitFor(() => expect(onOpenChat).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(server.gotText('Tidy up my desktop')).toBe(true));
  expect(setupOf()).toMatchObject({ answerer: { kind: 'ai', id: 'claude', name: 'Claude Sonnet' }, level: 'matters', apps: [] });
});

test('without an AI the person types first, and one more click connects and sends', async () => {
  const { onOpenChat, server, setupOf } = await start({ isNew: true });
  expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  write('What is in this folder?');
  send();

  const ways = within(await question());
  expect(ways.getAllByRole('listitem')[0].textContent).toContain('Your sign-in was found on this computer');
  expect(document.activeElement).toBe(ways.getByRole('heading', { name: 'Who should answer?' }));
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(box()).toHaveProperty('value', 'What is in this folder?');

  fireEvent.click(ways.getByRole('button', { name: 'Claude: Use and send' }));
  await waitFor(() => expect(server.gotText('What is in this folder?')).toBe(true));
  expect(setupOf().answerer).toMatchObject({ id: 'claude' });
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
  const { onOpenChat, store } = await start({ isNew: true });
  write('Not finished yet');
  fireEvent.click(screen.getByRole('button', { name: 'Who answers: Choose an AI' }));
  await question();
  expect(screen.queryByRole('button', { name: /Use and send/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Claude: Use' }));
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(store.getState().drafts.get(NEW_CHAT)?.text).toBe('Not finished yet');
  expect(document.activeElement).toBe(box());
});

test('an AI that needs a sign-in opens the way to it, and the words wait', async () => {
  const { onOpenChat, server } = await start({ isNew: true });
  write('Hello');
  send();
  await question();
  fireEvent.click(screen.getByRole('button', { name: 'ChatGPT: Use and send' }));
  const sheet = within(await screen.findByRole('dialog', { name: 'Connect an AI' }));
  expect(sheet.getByText('codex login')).toBeTruthy();
  fireEvent.click(sheet.getByRole('button', { name: 'I am signed in' }));
  expect(await sheet.findByText(/does not see your sign-in on this computer yet/)).toBeTruthy();
  expect(onOpenChat).not.toHaveBeenCalled();

  fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
  fireEvent.click(sheet.getByRole('button', { name: /^OpenRouter/ }));
  fireEvent.change(sheet.getByLabelText(/OpenRouter/, { selector: 'input' }), { target: { value: 'made-up' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Connect' }));
  await screen.findByRole('button', { name: 'Who answers: openrouter-paid' });
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(box()).toHaveProperty('value', 'Hello');
  send();
  await waitFor(() => expect(server.gotText('Hello')).toBe(true));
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

test('the next new chat starts like the last one', async () => {
  const first = await start();
  fireEvent.click(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' }));
  const sheet = within(await screen.findByRole('dialog', { name: 'Setup of this chat' }));
  fireEvent.click(sheet.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^Mail helper/ }));
  fireEvent.click(sheet.getByRole('radio', { name: /Ask first/ }));
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  write('Sort my mail');
  send();
  await waitFor(() => expect(first.onOpenChat).toHaveBeenCalled());
  first.unmount();

  await start();
  const line = await screen.findByRole('button', { name: 'Who answers: Mail helper' });
  expect(line.textContent).toBe('Mail helper · Ask first');
});

test('an answerer that is gone is replaced by one that is there', async () => {
  await useOnce();
  await start({ services: { ais: async () => [ai('other', 'Another one')] } });
  expect(await screen.findByRole('button', { name: 'Who answers: Another one' })).toBeTruthy();
});

test('a message sent before it is known who answers goes out as soon as it is', async () => {
  const looking = heldAnswer<Model[]>();
  const { onOpenChat, server } = await start({ services: { ais: () => looking.answer } });
  write('Quick');
  send();
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toContain('Your message goes out by itself');
  expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  await looking.give([ai('claude', 'Claude Sonnet')]);
  await waitFor(() => expect(server.gotText('Quick')).toBe(true));
});

test('words written after such a message are not sent with it, and wait in the new chat', async () => {
  const looking = heldAnswer<Model[]>();
  const { onOpenChat, server, store } = await start({ services: { ais: () => looking.answer } });
  write('Quick');
  send();
  write('Quick and one more thing');
  await looking.give([ai('claude', 'Claude Sonnet')]);
  await waitFor(() => expect(server.gotText('Quick')).toBe(true));
  expect(store.getState().drafts.get(onOpenChat.mock.calls[0][0])?.text).toBe('and one more thing');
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
  const { onOpenChat } = await start({ isNew: true, services: { ais: () => looking.answer } });
  write('Hello');
  send();
  await looking.give([]);
  expect(within(await question()).getByRole('button', { name: 'Claude: Use and send' })).toBeTruthy();
  expect(onOpenChat).not.toHaveBeenCalled();
});

test('the setup opens while the AIs are looked up', async () => {
  await start({ services: { ais: () => heldAnswer<Model[]>().answer } });
  fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
  expect(await screen.findByRole('dialog', { name: 'Setup of this chat' })).toBeTruthy();
});

test('an answer that comes after the person went back changes nothing', async () => {
  const connecting = heldAnswer<Model>();
  const { onOpenChat, store } = await start({ isNew: true, services: { connectWithKey: () => connecting.answer } });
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
  expect(onOpenChat).not.toHaveBeenCalled();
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
  const { sheet, isSaved, onOpenChat, server } = await connectSlowly();
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await isSaved();
  expect(await screen.findByRole('button', { name: 'Who answers: Late one' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  expect(document.activeElement).toBe(box());
  expect(onOpenChat).not.toHaveBeenCalled();
  send();
  await waitFor(() => expect(server.gotText('Hello')).toBe(true));
});

test('an AI that was connected in another window answers when the person comes back', async () => {
  const { sheet, ais, onOpenChat } = await connectSlowly();
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  ais.push(ai('elsewhere', 'From another window'));
  fireEvent.focus(window);
  expect(await screen.findByRole('button', { name: 'Who answers: From another window' })).toBeTruthy();
  expect(onOpenChat).not.toHaveBeenCalled();
});

test('a message that waited while the AIs were looked up is not sent by an AI that comes much later', async () => {
  const looking = heldAnswer<Model[]>();
  const ais = jest.fn(async () => [ai('later', 'Later one')]).mockReturnValueOnce(looking.answer);
  const { onOpenChat } = await start({ isNew: true, services: { ais } });
  write('Hello');
  send();
  await looking.give([]);
  await question();
  fireEvent.focus(window);
  expect(await screen.findByRole('button', { name: 'Who answers: Later one' })).toBeTruthy();
  expect(onOpenChat).not.toHaveBeenCalled();
});

test('a sheet shows what it was about until it is gone', async () => {
  await start();
  fireEvent.click(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' }));
  const sheet = await sheetOf('Setup of this chat');
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  expect(sheet.getByRole('button', { name: /^Who answers/ })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('on a device without a last setup, a new chat asks as often as the newest own chat', async () => {
  const server = new StandInServer();
  const claude = { kind: 'ai', id: 'claude', name: 'Claude' } as const;
  server.addChat({ id: 'older', setup: { answerer: claude, apps: [], level: 'never' } });
  server.addChat({ id: 'mine', setup: { answerer: claude, apps: [], level: 'ask' } });
  server.addChat({ id: 'by itself', source: 'schedule', setup: { answerer: claude, apps: [], level: 'never' } });
  await start({ server });
  const line = await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  await waitFor(() => expect(line.textContent).toBe('Claude Sonnet · Ask first'));
});

test('who answers and where is checked again, also for a draft', async () => {
  const setup: ChatSetup = {
    answerer: { kind: 'agent', id: 'agent-mail', name: 'Old name' }, apps: [], level: 'ask',
    folder: { path: '/gone', name: 'gone' },
  };
  const { store } = await start();
  act(() => store.changeDraft(NEW_CHAT, { setup }));
  expect((await screen.findByRole('button', { name: 'Who answers: Mail helper' })).textContent).toBe('Mail helper · Ask first');

  act(() => store.changeDraft(NEW_CHAT, { setup: { ...setup, answerer: { kind: 'agent', id: 'deleted', name: 'Deleted' } } }));
  expect(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' })).toBeTruthy();
});

test('a draft that says only a part of the setup leaves the rest as usual', async () => {
  const { store } = await start();
  const line = await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  act(() => store.changeDraft(NEW_CHAT, { setup: { level: 'never' } }));
  await waitFor(() => expect(line.textContent).toBe('Claude Sonnet · Don’t ask'));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' }));
  const sheet = await sheetOf('Setup of this chat');
  fireEvent.click(sheet.getByRole('button', { name: /^Folder and branch/ }));
  fireEvent.click(await sheet.findByRole('button', { name: /^website/ }));
  await sheet.findByRole('combobox', { name: 'Branch' });
  const leave = async () => {
    fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  return { sheet, leave };
}

async function folderOfStartedChat({ onOpenChat, setupOf }: Awaited<ReturnType<typeof start>>) {
  write('Go on');
  send();
  await waitFor(() => expect(onOpenChat).toHaveBeenCalled());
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

test('a chosen folder stays while Git cannot say whether it is there, and goes when it is gone', async () => {
  const copy = { path: '/copies/look', name: 'website', branch: 'look' };
  const projects = jest.fn(async () => [unreadable]);
  const { store } = await start({ services: { projects } });
  act(() => store.changeDraft(NEW_CHAT, { setup: setupIn(copy) }));
  const line = () => screen.getByRole('button', { name: 'Who answers: Claude Sonnet' });
  await waitFor(() => expect(projects).toHaveBeenCalled());
  await tryAgainNow();
  expect(line().textContent).toContain('website');

  projects.mockResolvedValue([{ ...website, git: { ...website.git!, worktrees: [website.git!.worktrees[0]] } }]);
  await tryAgainNow();
  await waitFor(() => expect(line().textContent).not.toContain('website'));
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
  const line = () => screen.getByRole('button', { name: 'Who answers: Claude Sonnet' }).textContent;
  act(() => store.changeDraft(NEW_CHAT, { setup: setupIn({ path: '/srv/site', name: 'old name' }) }));
  await waitFor(() => expect(line()).toContain('· site ·'));
  act(() => store.changeDraft(NEW_CHAT, { setup: setupIn({ path: '/srv/SITE', name: 'gone' }) }));
  await waitFor(() => expect(line()).toBe('Claude Sonnet · Ask first'));
  act(() => store.changeDraft(NEW_CHAT, { setup: setupIn({ path: 'c:/work/shop', name: 'old name' }) }));
  await waitFor(() => expect(line()).toContain('· Shop ·'));
});

test('the next new chat works in the folder itself and not in the separate copy of this one', async () => {
  const services = { projects: async () => [website] };
  await useOnce({ services }, async () => {
    const { sheet, leave } = await chooseFolder();
    fireEvent.mouseDown(sheet.getByRole('combobox', { name: 'Works in' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Separate copy: look' }));
    await leave();
  });

  const { onOpenChat, setupOf } = await start({ services });
  await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' });
  write('Next');
  send();
  await waitFor(() => expect(onOpenChat).toHaveBeenCalled());
  await waitFor(() => expect(setupOf().folder).toEqual({ path: '/projects/website', name: 'website', branch: 'main' }));
});

test('an example fills the box and sends nothing', async () => {
  const { onOpenChat } = await start();
  fireEvent.click(await screen.findByRole('button', { name: 'Build a small website' }));
  expect(box()).toHaveProperty('value', 'Build a small website');
  expect(document.activeElement).toBe(box());
  expect(onOpenChat).not.toHaveBeenCalled();
});

test('examples are not in the way of what the person has written', async () => {
  await start();
  expect(await screen.findByRole('group', { name: 'Examples' })).toBeTruthy();
  write('My own words');
  expect(screen.queryByRole('group', { name: 'Examples' })).toBeNull();
});

test('three things that wait or go on stand on Start, the one that waits longest first', async () => {
  const server = new StandInServer();
  for (const title of ['One', 'Two', 'Three', 'Four']) {
    server.addChat({ id: title, title });
    server.startRun(title);
    server.changeRow(title, { activity: { key: 'chat.step.read', values: { target: 'page.tsx' } } });
  }
  server.ask('Three', 'later', { title: 'Three', text: 'Asked first' });
  server.ask('One', 'latest', { title: 'One', text: 'Asked second' });
  const { onOpenChat } = await start({ server });

  const goesOn = within(await screen.findByRole('region', { name: 'Waiting or working' }));
  const rows = goesOn.getAllByRole('button').map(button => button.textContent);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toContain('Asked first');
  expect(rows[1]).toContain('Asked second');
  expect(rows[2]).toContain('Read page.tsx');
  expect(goesOn.getByText('1 more is in your chat list.')).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Examples' })).toBeNull();
  fireEvent.click(goesOn.getByRole('button', { name: /Asked first/ }));
  expect(onOpenChat).toHaveBeenCalledWith('Three');
});

test('what waits on another machine stands on Start with the name of the machine', async () => {
  const server = new StandInServer();
  server.askElsewhere({ id: 'm_studio', name: 'Studio' }, 'Trip', 'question', { text: 'Which day?' });
  const { onOpenChat } = await start({ server });
  fireEvent.click(await screen.findByRole('button', { name: /Trip.*Which day\? · Studio/ }));
  expect(onOpenChat).toHaveBeenCalledWith('m_studio~Trip');
});
