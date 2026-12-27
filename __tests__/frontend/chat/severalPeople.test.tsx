/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { screen, waitFor, within } from '@testing-library/react';
import { startAccessWatch } from '@/frontend/access/accessWatch';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { FrameWithChats } from '@/frontend/chat/ChatFrame';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { __resetWorkspaceSelectionForTests, WORKSPACE_STORAGE_KEY } from '@/frontend/utils/workspaceSelection';
import { letTheBrowserMeasure } from '../../helpers/browserParts';
import { stubMatchMedia } from '../../helpers/scrollStub';
import { completeWindow, user } from '../components/chatBox/boxWindow';
import { showPart } from './setup/setupPage';
import { StandInDevice, StandInServer } from './standInServer';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => jest.requireActual('../components/chatList/navigation'));

const ANNA = { id: 'u_anna', name: 'Anna' };
const BEN = { id: 'u_ben', name: 'Ben' };

beforeAll(completeWindow);
beforeAll(letTheBrowserMeasure);
beforeAll(() => { window.fetch ??= jest.fn(); });
beforeEach(() => {
  window.localStorage.clear();
  stubMatchMedia(query => query.includes('min-width: 1000px'));
});
afterEach(() => startAccessWatch(undefined));

function talkOfTwo() {
  const server = new StandInServer();
  server.addChat({
    id: 'trip', title: 'Trip', beganBy: { name: 'Anna' },
    messages: [
      { id: 't1', role: 'user', content: 'To Rome', timestamp: 10, writtenBy: ANNA },
      { id: 't2', role: 'user', content: 'By train', timestamp: 20, writtenBy: BEN },
      { id: 't3', role: 'user', content: 'From an older FLUJO', timestamp: 30 },
    ],
  });
  return server;
}
const openAt = async (address: string, server: StandInServer) => {
  window.history.replaceState(null, '', address);
  return showPart(<FrameWithChats><ChatPage /></FrameWithChats>, { server, device: new StandInDevice() });
};
const messageWith = async (text: string) => (await screen.findByText(text)).closest<HTMLElement>('[data-message]')!;

test('a message of somebody else has their name, for eyes and for ears, and an own or an old one does not', async () => {
  startAccessWatch(BEN.id);
  await openAt('/chat?conversation=trip', talkOfTwo());
  const anna = await messageWith('To Rome');
  expect(within(anna).getByText('Anna')).toBeInTheDocument();
  expect(within(anna).getByText(/^Anna, /)).toBeInTheDocument();
  expect(within(await messageWith('By train')).getByText(/^You, /)).toBeInTheDocument();
  expect(within(await messageWith('From an older FLUJO')).getByText(/^You, /)).toBeInTheDocument();
  expect(screen.queryByText('Ben')).not.toBeInTheDocument();
  expect(screen.getAllByText('Started by Anna').length).toBeGreaterThanOrEqual(2);
});

test('where one person uses FLUJO no name stands anywhere', async () => {
  await openAt('/chat?conversation=trip', talkOfTwo());
  expect(within(await messageWith('To Rome')).getByText(/^You, /)).toBeInTheDocument();
  expect(screen.queryByText('Anna')).not.toBeInTheDocument();
});

test.each([
  [undefined, ['All', 'Started by you']],
  [BEN.id, ['All', 'By me', 'By others', 'By a person']],
])('the filter of the list says only what is true (%s)', async (me, first) => {
  startAccessWatch(me);
  await openAt('/chat?conversation=trip', talkOfTwo());
  await user.click(screen.getByRole('button', { name: 'More for the chat list' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Filter and group…' }));
  const choices = within(await screen.findByLabelText('Started by')).getAllByRole('option').map(({ textContent }) => textContent);
  expect(choices.slice(0, first.length)).toEqual(first);
});

test('a chat that is not here says what is true for everybody, and is not asked for again', async () => {
  startAccessWatch(BEN.id);
  const server = new StandInServer();
  server.pingEvery = 20;
  let pings = 0;
  const listen = server.listen.bind(server);
  server.listen = (request, say, end) => listen(request, (word) => {
    say(word);
    if (word.type === 'ping') pings += 1;
  }, end);
  const { network } = await openAt('/chat?conversation=gone', server);
  expect(await screen.findByText('This chat is not here. Perhaps it was deleted for good, or you may not open it.')).toBeInTheDocument();
  const heard = pings;
  await waitFor(() => expect(pings).toBeGreaterThan(heard + 5));
  expect(network.count('openChat')).toBe(1);
});

describe('the workspace of a chat', () => {
  afterEach(__resetWorkspaceSelectionForTests);

  test('an old link to a chat in another workspace opens it there', async () => {
    window.history.replaceState(null, '', '/chat?conversation=diary');
    const failed = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await showPart(<ChatPage />, {
      server: new StandInServer(), device: new StandInDevice(),
      prepare: network => network.refuseNext('openChat', 404, 'This chat is in another workspace.', 'garden'),
    });
    expect(await screen.findByText('This chat is in another workspace. FLUJO opens it there.')).toBeInTheDocument();
    await waitFor(() => expect(String(failed.mock.calls)).toMatch(/navigation/i));
    failed.mockRestore();
  });

  test('stands in the address of every chat outside of the first one', () => {
    expect(chatAddress('trip')).toBe('/chat?conversation=trip');
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'garden');
    expect(chatAddress('trip')).toBe('/chat?conversation=trip&workspace=garden');
    expect(chatAddress()).toBe('/');
  });
});
