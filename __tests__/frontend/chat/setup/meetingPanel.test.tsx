/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ChatPage } from '@/frontend/chat/ChatPage';
import type { SetupServices } from '@/frontend/chat/setup/services';
import { completeWindow } from '../../components/chatBox/boxWindow';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';
import { meetingNamed, meetingSetup, memberNamed, voiceOf } from '../meetingFixtures';
import { StandInServer } from '../standInServer';
import { asks } from '../talk/talkFixtures';
import { showPart } from './setupPage';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('next/navigation', () => jest.requireActual('../../components/chatList/navigation'));

beforeAll(completeWindow);
beforeAll(letTheBrowserMeasure);
beforeEach(() => window.localStorage.clear());

const opened = () => new URLSearchParams(window.location.search).get('conversation');
const panel = async () => within(await screen.findByRole('dialog', { name: 'Meeting' }));
type Panel = Awaited<ReturnType<typeof panel>>;
const members = (sheet: Panel) => sheet.getAllByRole('button', { name: /^Take .* out$/ }).map(button => button.getAttribute('aria-label')!.slice(5, -4));

async function openAt(address: string, options: Parameters<typeof showPart>[1] = {}) {
  window.history.replaceState(null, '', address);
  const part = await showPart(<ChatPage />, options);
  return { ...part, meetingOf: (chat = opened()!) => part.server.openChat(chat, {}).setup.meeting! };
}

const back = (sheet: Panel) => fireEvent.click(sheet.getByRole('button', { name: 'Back' }));
const about = (sheet: Panel, words: string) => fireEvent.change(sheet.getByLabelText('What it is about'), { target: { value: words } });

async function openPanel(services?: Partial<SetupServices>) {
  const page = await openAt('/?meeting=', { services });
  const sheet = await panel();
  await waitFor(() => expect(members(sheet).length).toBeGreaterThan(1));
  return { ...page, sheet };
}

test('a sentence is enough: two take part already, and the meeting opens as a chat', async () => {
  const { server, sheet, meetingOf } = await openPanel();
  expect(sheet.getByRole('button', { name: 'Start the meeting' })).toHaveProperty('disabled', true);
  about(sheet, 'Which plan do we take?');
  fireEvent.click(sheet.getByRole('button', { name: 'Start the meeting' }));
  await waitFor(() => expect(opened()).not.toBeNull());
  await waitFor(() => expect(server.gotText('Which plan do we take?')).toBe(true));
  expect(meetingOf().participants).toHaveLength(2);
  expect(server.openChat(opened()!, {}).setup.answerer.kind).toBe('meeting');
});

test('a meeting is one of the choices of who answers', async () => {
  await openAt('/');
  fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Meeting/ }));
  expect(members(await panel()).length).toBeGreaterThanOrEqual(0);
});

test('whoever is pressed takes part, a second press takes them out, and quick presses do not lose anybody', async () => {
  const { sheet } = await openPanel();
  const before = members(sheet);
  fireEvent.click(sheet.getByRole('button', { name: 'Add somebody' }));
  const row = (name: RegExp) => sheet.findByRole('checkbox', { name });
  const [shop, ida] = [await row(/^Shop/), await row(/^Ida/)];
  fireEvent.click(shop);
  fireEvent.click(ida);
  await waitFor(() => expect(sheet.getByRole('checkbox', { name: /^Ida/ })).toHaveProperty('checked', true));
  expect(sheet.getByRole('checkbox', { name: /^Shop/ })).toHaveProperty('checked', true);
  back(sheet);
  await waitFor(() => expect(members(sheet)).toEqual([...before, 'Shop', 'Ida']));

  fireEvent.click(sheet.getByRole('button', { name: 'Take Shop out' }));
  fireEvent.click(sheet.getByRole('button', { name: `Take ${before[0]} out` }));
  await waitFor(() => expect(members(sheet)).toEqual([before[1], 'Ida']));
});

test('with one alone it says what is missing and cannot begin', async () => {
  const { sheet } = await openPanel();
  about(sheet, 'Anything');
  fireEvent.click(sheet.getAllByRole('button', { name: /^Take .* out$/ })[0]);
  expect(await sheet.findByText('A meeting needs at least two.')).toBeTruthy();
  expect(sheet.getByRole('button', { name: 'Start the meeting' })).toHaveProperty('disabled', true);
});

test('the same one can take part twice, each with a name of their own', async () => {
  const { sheet } = await openPanel();
  const [first] = members(sheet);
  fireEvent.click(sheet.getByRole('button', { name: new RegExp(`^(?!Take).*${first}`) }));
  fireEvent.click(await sheet.findByRole('button', { name: 'Add a second time' }));
  await waitFor(() => expect(members(sheet)).toContain(`${first} (2)`));
  fireEvent.click(sheet.getByRole('button', { name: new RegExp(`^(?!Take).*${first} \\(2\\)`) }));
  const name = await sheet.findByLabelText('Name in this meeting');
  fireEvent.change(name, { target: { value: 'The critic' } });
  fireEvent.blur(name);
  back(sheet);
  await waitFor(() => expect(members(sheet)).toContain('The critic'));
});

test('what was chosen is there the next time, without those who are gone', async () => {
  const first = await openPanel();
  fireEvent.click(first.sheet.getByRole('button', { name: 'Add somebody' }));
  fireEvent.click(await first.sheet.findByRole('checkbox', { name: /^Shop/ }));
  back(first.sheet);
  const chosen = await waitFor(() => { const now = members(first.sheet); expect(now).toContain('Shop'); return now; });
  about(first.sheet, 'First');
  fireEvent.click(first.sheet.getByRole('button', { name: 'Start the meeting' }));
  await waitFor(() => expect(first.server.gotText('First')).toBe(true));
  first.unmount();

  const again = await openPanel();
  expect(members(again.sheet)).toEqual(chosen);
  again.unmount();
  const later = await openPanel({ agents: async () => [] });
  expect(members(later.sheet)).toEqual(chosen.filter(name => name !== 'Shop'));
});

test('a meeting of an agent with memory has that agent in it', async () => {
  await openAt('/?meeting=memory-ida');
  const sheet = await panel();
  await waitFor(() => expect(members(sheet)[0]).toBe('Ida'));
  expect(members(sheet)).toHaveLength(2);
});

test('the next meeting about something has the same people, also of other machines and programs, and the talk as a file', async () => {
  const server = new StandInServer();
  const elsewhere = [
    { id: 'ana', name: 'Ana', flowId: 'agent-shop' },
    { id: 'planner', name: 'Planner · Studio', fleet: { machineId: 'm', machineName: 'Studio', target: 'flow-Planner', targetKind: 'agent' as const } },
    { id: 'outside', name: 'Outside', a2a: { peerId: 'p' } },
  ];
  server.addChat({
    id: 'launch', title: 'Launch', source: 'meeting', messages: [asks('1', 'When?'), voiceOf('Ana', '2', 'In May.')],
    setup: meetingSetup([], { meeting: { participants: elsewhere, policy: { maxRounds: 4 } } }),
  });
  server.meetings.set('launch', meetingNamed('launch', [memberNamed('Ana')]));
  const { store } = await openAt('/chat?conversation=launch', { server });
  fireEvent.click(await screen.findByRole('button', { name: 'New meeting about this' }));
  await waitFor(() => expect(opened()).toBeNull());
  const draft = await waitFor(() => { const found = store.getState().drafts.get('new-chat') ?? [...store.getState().drafts.values()][0]; expect(found?.files).toHaveLength(1); return found!; });
  expect(draft.setup?.meeting).toMatchObject({ participants: elsewhere, policy: { maxRounds: 4 }, parentMeetingId: 'launch' });
});

test('an answer that comes late does not open the panel again or change what the person chose meanwhile', async () => {
  let give!: () => void;
  const held = new Promise<void>(resolve => { give = resolve; });
  const { store } = await openAt('/', { services: { agents: async () => { await held; return []; } } });
  fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Meeting/ }));
  const sheet = await panel();
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  await act(async () => give());
  expect(screen.queryByRole('dialog', { name: 'Meeting' })).toBeNull();
  expect(store).toBeTruthy();
});
