/** @jest-environment jsdom */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DemoBoxOfNewChat } from '@/frontend/chat/StartDemo';
import { StartPage } from '@/frontend/chat/StartPage';
import { NEW_CHAT } from '@/frontend/chat/store';
import type { Model } from '@/shared/types/model';
import { letTheBrowserMeasure, showPart } from './setupPage';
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
  const first = await start();
  write('Hello');
  send();
  await waitFor(() => expect(first.onOpenChat).toHaveBeenCalled());
  first.unmount();

  const ais = async () => [{ id: 'other', name: 'other', displayName: 'Another one', ApiKey: '' }];
  await start({ services: { ais } });
  expect(await screen.findByRole('button', { name: 'Who answers: Another one' })).toBeTruthy();
});

test('a message sent before it is known who answers goes out as soon as it is', async () => {
  let tell: (ais: Model[]) => void = () => undefined;
  const ais = () => new Promise<Model[]>(resolve => { tell = resolve; });
  const { onOpenChat, server } = await start({ services: { ais } });
  write('Quick');
  send();
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: 'Who should answer?' })).toBeNull();
  await act(async () => tell([{ id: 'claude', name: 'claude', displayName: 'Claude Sonnet', ApiKey: '' }]));
  await waitFor(() => expect(server.gotText('Quick')).toBe(true));
});

test('an example fills the box and sends nothing', async () => {
  const { onOpenChat } = await start();
  fireEvent.click(await screen.findByRole('button', { name: 'Build a small website' }));
  expect(box()).toHaveProperty('value', 'Build a small website');
  expect(document.activeElement).toBe(box());
  expect(onOpenChat).not.toHaveBeenCalled();
});

test('three things that wait or go on stand on Start, the one that waits longest first', async () => {
  const server = new StandInServer();
  for (const title of ['One', 'Two', 'Three', 'Four']) {
    server.addChat({ id: title, title });
    server.startRun(title);
  }
  server.ask('Three', 'later', { title: 'Three', text: 'Asked first' });
  server.ask('One', 'latest', { title: 'One', text: 'Asked second' });
  const { onOpenChat } = await start({ server });

  const goesOn = within(await screen.findByRole('region', { name: 'Waiting or working' }));
  const rows = goesOn.getAllByRole('button').map(button => button.textContent);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toContain('Asked first');
  expect(rows[1]).toContain('Asked second');
  expect(goesOn.getByText('1 more is in your chat list.')).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Examples' })).toBeNull();
  fireEvent.click(goesOn.getByRole('button', { name: /Asked first/ }));
  expect(onOpenChat).toHaveBeenCalledWith('Three');
});
