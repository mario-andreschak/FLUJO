/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { NEW_CHAT } from '@/frontend/chat/store';
import { BIG_TUTORIAL_EVENT, emitBigTutorialEvent, isBigTutorialEvent } from '@/frontend/components/Tour/bigTutorialEvents';
import { completeWindow } from '../components/chatBox/boxWindow';
import { heldAnswer, showPart } from './setup/setupPage';
import { StandInDevice, StandInServer } from './standInServer';
import { letTheBrowserMeasure } from '../../helpers/browserParts';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => jest.requireActual('../components/chatList/navigation'));

beforeAll(completeWindow);
beforeAll(letTheBrowserMeasure);
beforeEach(() => window.localStorage.clear());

function server() {
  const stand = new StandInServer();
  const said = (id: string, content: string, timestamp: number) => ({ id, role: 'user' as const, content, timestamp });
  stand.addChat({ id: 'garden', title: 'Garden', messages: [said('g1', 'Plan the garden', 10), said('g2', 'And the fence', 20)] });
  stand.addChat({ id: 'boss', title: 'Boss', messages: [said('b1', 'Ask others', 5)], helpers: { total: 1, working: 0, waiting: 0 } });
  stand.addChat({ id: 'reader', title: 'Reader', parentConversationId: 'boss', rootConversationId: 'boss' });
  return stand;
}

const openAt = (address: string, stand = server(), device = new StandInDevice()) => {
  window.history.replaceState(null, '', address);
  return showPart(<ChatPage />, { server: stand, device });
};
const here = () => window.location.pathname + window.location.search;
const question = () => screen.queryByRole('heading', { name: 'What should we do?' });
const details = () => within(screen.getByRole('complementary', { name: 'Details' }));

test.each(['/', '/chat', '/chat?new=qa-1'])('%s is the page where a new chat begins', async address => {
  await openAt(address);
  expect(question()).toBeInTheDocument();
  expect(screen.getByLabelText('Message')).toHaveFocus();
});

test('the address of a chat opens it, and going back and forward changes the chat', async () => {
  await openAt('/chat?conversation=garden');
  expect(await screen.findByText('Plan the garden')).toBeInTheDocument();
  act(() => window.history.pushState(null, '', '/chat?conversation=boss'));
  expect(await screen.findByText('Ask others')).toBeInTheDocument();
  expect(screen.queryByText('Plan the garden')).toBeNull();
  act(() => window.history.pushState(null, '', '/'));
  expect(question()).toBeInTheDocument();
});

test('what waits for the person can be read and answered in full where a new chat begins', async () => {
  const stand = server();
  stand.ask('garden', 'garden~ended', {
    kind: 'decision', text: '401', actions: ['retry', 'put-away'], options: { error: { message: '401 bad key', errorClass: 'authentication' } },
  });
  stand.ask('boss', 'many', {
    kind: 'approval', text: 'run_workflow', actions: ['approve', 'reject'],
    options: { tool: 'run_workflow', arguments: JSON.stringify({ script: "export const meta = { name: 'Check the shop', description: 'Reads it all' }" }) },
  });
  await openAt('/', stand);
  const failed = within(await screen.findByRole('region', { name: 'The AI did not accept your sign-in' }));
  fireEvent.click(failed.getByRole('button', { name: 'Details' }));
  expect(failed.getByText(/401 bad key/)).toBeVisible();
  fireEvent.click(failed.getByRole('button', { name: 'Details' }));
  expect(failed.queryByText(/401 bad key/)).toBeNull();
  expect(document.querySelectorAll('.MuiButton-contained')).toHaveLength(0);
  const putAway = failed.getByRole('button', { name: 'Put away' });
  putAway.focus();
  fireEvent.click(putAway);
  await waitFor(() => expect(screen.queryByRole('region', { name: 'The AI did not accept your sign-in' })).toBeNull());
  expect(document.activeElement).toHaveAttribute('data-asks');
  fireEvent.click(screen.getByRole('button', { name: /whole/i }));
  expect(screen.getByText(/export const meta/)).toBeVisible();
});

test('a link to a message shows which one is meant', async () => {
  const coloured: Element[] = [];
  jest.spyOn(Element.prototype, 'animate').mockImplementation(function colour(this: Element) {
    coloured.push(this);
    return {} as Animation;
  });
  await openAt('/chat?conversation=garden&message=g2');
  const message = (await screen.findByText('And the fence')).closest('[data-message]');
  await waitFor(() => expect(coloured).toEqual([message]));
});

test('a link to an agent begins a chat with it, and shows its steps when it asks for them', async () => {
  const { store, server: stand } = await openAt('/chat?flow=tidy&details=steps');
  await waitFor(() => expect(store.getState().drafts.get(NEW_CHAT)?.setup?.answerer).toMatchObject({ kind: 'agent', id: 'tidy' }));
  expect(new URLSearchParams(window.location.search).get('flow')).toBeNull();
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Begin' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(stand.gotText('Begin')).toBe(true));
  expect(await screen.findByRole('tab', { name: 'Steps', selected: true })).toBeInTheDocument();
});

test('a link to an agent changes nothing else of the new chat that was being prepared', async () => {
  const { store } = await openAt('/');
  const folder = { path: '/projects/shop', name: 'shop' };
  act(() => store.changeDraft(NEW_CHAT, { setup: { folder, level: 'ask', options: { effort: 'high' } } }));
  act(() => window.history.pushState(null, '', '/chat?flow=tidy'));
  await waitFor(() => expect(store.getState().drafts.get(NEW_CHAT)?.setup?.answerer?.id).toBe('tidy'));
  expect(store.getState().drafts.get(NEW_CHAT)?.setup).toEqual({ folder, level: 'ask', answerer: expect.anything() });
});

test('a link to a part of the details opens it, also in the chat that is open already', async () => {
  await openAt('/chat?conversation=garden');
  expect(await screen.findByText('Plan the garden')).toBeInTheDocument();
  expect(screen.queryByRole('complementary', { name: 'Details' })).toBeNull();
  act(() => window.history.pushState(null, '', '/chat?conversation=garden&details=files'));
  expect(await screen.findByRole('tab', { name: 'Files', selected: true })).toBeInTheDocument();
});

test('a link to an AI begins a chat with it', async () => {
  const { server: stand } = await openAt('/?ai=claude');
  expect(await screen.findByRole('button', { name: 'Who answers: Claude Sonnet' })).toBeInTheDocument();
  expect(here()).toBe('/');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Begin' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(stand.gotText('Begin')).toBe(true));
});

test('the tutorial asks its question on the start page and sees how the chat goes on', async () => {
  const { server: stand } = await openAt('/');
  const began = jest.fn();
  window.addEventListener(BIG_TUTORIAL_EVENT, event => { if (isBigTutorialEvent(event)) began(event.detail); });
  act(() => emitBigTutorialEvent({ type: 'send-example', message: 'What is new today?' }));
  await waitFor(() => expect(here()).toContain('conversation='));
  const chat = new URLSearchParams(window.location.search).get('conversation');
  expect(began).toHaveBeenCalledWith({ type: 'conversation-created', conversationId: chat });
  const shown = () => document.querySelector<HTMLElement>(`[data-chat="${chat}"]`)?.dataset.state;
  expect(shown()).toBe('working');
  await waitFor(() => expect(stand.gotText('What is new today?')).toBe(true));
  await act(async () => { stand.finishRun(chat!); });
  await waitFor(() => expect(shown()).toBe('done'));
});

test('the address names a new chat once this device has its message, so a reload never asks for a chat nobody knows', async () => {
  const device = new StandInDevice();
  await openAt('/', server(), device);
  const disk = heldAnswer<void>();
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Begin' } });
  device.busy = disk.answer;
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(document.querySelector('[data-message]')).toHaveTextContent('Begin'));
  expect(here()).toBe('/');
  await disk.give();
  await waitFor(() => expect(here()).toBe(`/chat?conversation=${document.querySelector<HTMLElement>('[data-chat]')!.dataset.chat}`));
});

describe('the address of the connected chats', () => {
  it('opens the chat with helpers that was used last, and all that belong to it', async () => {
    const stand = server();
    const helpers = { total: 1, working: 0, waiting: 0 };
    stand.addChat({ id: 'older', title: 'Older', updatedAt: 1, status: 'awaiting_tool_approval', waitingFor: 'approval', waitingSince: 1, helpers });
    await openAt('/?details=map', stand);
    await waitFor(() => expect(here()).toBe('/chat?conversation=boss&details=map'));
    await waitFor(() => expect(details().getByText('Main chat', { exact: false })).toBeVisible());
    expect(details().getByRole('button', { name: /Reader/ })).toBeVisible();
  });

  it('says so when no chats are connected', async () => {
    const stand = new StandInServer();
    stand.addChat({ id: 'alone', title: 'Alone' });
    await openAt('/?details=map', stand);
    expect(await screen.findByText(/^No chats are connected yet/)).toBeInTheDocument();
    expect(question()).toBeInTheDocument();
  });
});

test('Ctrl+F finds in the talk that has the keyboard, else in the opened chat', async () => {
  const stand = server();
  const pages = (name: string) => Array.from({ length: 300 }, (_, index) => (
    { id: `${name}${index}`, role: 'user' as const, content: `${name} ${index}`, timestamp: index }
  ));
  stand.addChat({ id: 'long', title: 'Long', messages: pages('long'), helpers: { total: 1, working: 0, waiting: 0 } });
  stand.addChat({ id: 'helper', title: 'Helper', messages: pages('helper'), parentConversationId: 'long', rootConversationId: 'long' });
  await openAt('/chat?conversation=long&details=progress', stand);
  await screen.findByText('long 299');
  fireEvent.click(await screen.findByRole('button', { name: /^Done.*Helper/ }));
  const inPanel = await details().findByText('helper 299');
  const talks = [...document.querySelectorAll('[data-talk]')];
  const finding = () => talks.map(talk => within(talk as HTMLElement).queryByRole('search') !== null);
  fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
  await waitFor(() => expect(finding()).toEqual([true, false]));
  act(() => inPanel.closest<HTMLElement>('[data-testid="talk-scroller"]')!.focus());
  fireEvent.keyDown(document.activeElement!, { key: 'f', ctrlKey: true });
  await waitFor(() => expect(finding()).toEqual([true, true]));
});
