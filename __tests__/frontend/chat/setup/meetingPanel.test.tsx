/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ChatPage } from '@/frontend/chat/ChatPage';
import type { SetupServices } from '@/frontend/chat/setup/services';
import { NEW_CHAT } from '@/frontend/chat/store';
import type { NewChat } from '@/shared/types/chatPage';
import { completeWindow } from '../../components/chatBox/boxWindow';
import { letTheBrowserMeasure, wordsOf } from '../../../helpers/browserParts';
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

async function openPanel(services?: Partial<SetupServices>, last?: Partial<NewChat>) {
  const page = await openAt('/?meeting=', { services, last });
  const sheet = await panel();
  await waitFor(() => expect(members(sheet).length).toBeGreaterThan(1));
  return { ...page, sheet };
}

test('a sentence is enough: two take part already, and the meeting opens as a chat', async () => {
  const { server, sheet, meetingOf } = await openPanel();
  expect(sheet.getByRole('button', { name: 'Start the meeting' })).toHaveProperty('disabled', true);
  expect(sheet.getByText('Write what it is about first.')).toBeTruthy();
  about(sheet, 'Which plan do we take?');
  expect(sheet.queryByText('Write what it is about first.')).toBeNull();
  fireEvent.click(sheet.getByRole('button', { name: 'Start the meeting' }));
  await waitFor(() => expect(opened()).not.toBeNull());
  await waitFor(() => expect(server.gotText('Which plan do we take?')).toBe(true));
  expect(meetingOf().participants).toHaveLength(2);
  expect(server.openChat(opened()!, {}).setup.answerer.kind).toBe('meeting');
});

test('while its first words are on their way, nothing says that FLUJO was closed', async () => {
  const { network, sheet } = await openPanel();
  about(sheet, 'Which plan do we take?');
  network.held = [];
  fireEvent.click(sheet.getByRole('button', { name: 'Start the meeting' }));
  expect(await screen.findByText('Sending')).toBeTruthy();
  expect(screen.queryByText(/FLUJO was closed/)).toBeNull();
  await act(async () => network.release());
  await waitFor(() => expect(screen.queryByText('Sending')).toBeNull());
});

describe('a file whose text goes into what the meeting is about', () => {
  async function whileItIsRead() {
    const { sheet } = await openPanel();
    about(sheet, 'Before the file');
    const file = new File(['From the file'], 'Pasted text.txt', { type: 'text/plain' });
    const words = Promise.withResolvers<string>();
    const reading = jest.fn(() => words.promise);
    Object.defineProperty(file, 'text', { value: reading });
    const input = screen.getByRole('dialog', { name: 'Meeting' }).querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(await sheet.findByRole('button', { name: 'Put in the box as text' }));
    await waitFor(() => expect(reading).toHaveBeenCalled());
    return {
      sheet,
      isRead: () => act(async () => words.resolve('From the file')),
      text: () => (sheet.getByLabelText('What it is about') as HTMLTextAreaElement).value,
    };
  }

  test('comes behind what was typed while it was read', async () => {
    const { sheet, isRead, text } = await whileItIsRead();
    about(sheet, 'Before the file, and words typed while it is read');
    await isRead();
    await waitFor(() => expect(text()).toBe('Before the file, and words typed while it is read\nFrom the file'));
    expect(sheet.queryByText('Pasted text.txt')).toBeNull();
  });

  test('stays away when the person took the file out meanwhile', async () => {
    const { sheet, isRead, text } = await whileItIsRead();
    fireEvent.click(sheet.getByRole('button', { name: /^Remove/ }));
    await isRead();
    expect(text()).toBe('Before the file');
  });
});

test('a new meeting opened from anywhere works in the folder that was chosen last', async () => {
  const { server, sheet } = await openPanel({}, { folder: { path: '/home/person/projects/website', name: 'website' } });
  await waitFor(() => expect(sheet.getByRole('button', { name: /^Folder and branch/ }).textContent).toContain('website'));
  about(sheet, 'Which plan do we take?');
  fireEvent.click(sheet.getByRole('button', { name: 'Start the meeting' }));
  await waitFor(() => expect(opened()).not.toBeNull());
  expect(server.openChat(opened()!, {}).setup.folder).toMatchObject({ name: 'website' });
});

test('a meeting is only one of the choices of who answers', async () => {
  await openAt('/');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(screen.queryByRole('menuitem', { name: 'Meeting' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Meeting/ }));
  const sheet = await panel();
  await waitFor(() => expect(members(sheet)).toHaveLength(2));
});

test('who looks at a meeting and leaves has the chat as before', async () => {
  const { server } = await openAt('/');
  const lookAtMeeting = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Meeting/ }));
    return panel();
  };
  const sheet = await lookAtMeeting();
  await waitFor(() => expect(members(sheet)).toHaveLength(2));
  fireEvent.click(sheet.getAllByRole('button', { name: /^Take .* out$/ })[0]);
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  expect(screen.getByRole('button', { name: 'Who answers: Claude Sonnet' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Only for one' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(server.gotText('Only for one')).toBe(true));
  expect(server.openChat(opened()!, {}).setup.answerer.id).toBe('claude');
});

test('whoever is pressed takes part, a second press takes them out, and quick presses do not lose anybody', async () => {
  const { sheet } = await openPanel();
  const before = members(sheet);
  fireEvent.click(sheet.getByRole('button', { name: 'Add somebody' }));
  const row = (name: RegExp) => sheet.findByRole('checkbox', { name });
  const [shop, ida] = [await row(/^Shop/), await row(/^Ida/)];
  fireEvent.click(shop);
  fireEvent.click(ida);
  const isIn = (name: RegExp) => sheet.getByRole('checkbox', { name }).getAttribute('aria-checked');
  await waitFor(() => expect(isIn(/^Ida/)).toBe('true'));
  expect(isIn(/^Shop/)).toBe('true');
  back(sheet);
  await waitFor(() => expect(members(sheet)).toEqual([...before, 'Shop', 'Ida']));

  fireEvent.click(sheet.getByRole('button', { name: 'Take Shop out' }));
  fireEvent.click(sheet.getByRole('button', { name: `Take ${before[0]} out` }));
  await waitFor(() => expect(members(sheet)).toEqual([before[1], 'Ida']));
  expect(document.activeElement).toBe(sheet.getByRole('button', { name: 'Add somebody' }));
});

test('with one alone it says what is missing and cannot begin', async () => {
  const { sheet } = await openPanel();
  about(sheet, 'Anything');
  fireEvent.click(sheet.getAllByRole('button', { name: /^Take .* out$/ })[0]);
  expect(await sheet.findByText('A meeting needs at least two.')).toBeTruthy();
  expect(sheet.getByRole('button', { name: 'Start the meeting' })).toHaveProperty('disabled', true);
});

describe('while FLUJO still looks who takes part', () => {
  const NEEDS_TWO = 'A meeting needs at least two.';

  async function whileItLooks() {
    const found = Promise.withResolvers<[]>();
    const agentsWithMemory = jest.fn(() => found.promise);
    await openAt('/?meeting=', { services: { agentsWithMemory } });
    const sheet = await panel();
    await waitFor(() => expect(agentsWithMemory).toHaveBeenCalled());
    return { sheet, found };
  }

  test('it does not say that somebody is missing', async () => {
    const { sheet, found } = await whileItLooks();
    expect(sheet.getByRole('button', { name: 'Add somebody' })).toBeTruthy();
    expect(sheet.queryByText(NEEDS_TWO)).toBeNull();
    await act(async () => found.resolve([]));
    await waitFor(() => expect(members(sheet)).toHaveLength(2));
    expect(sheet.queryByText(NEEDS_TWO)).toBeNull();
  });

  test('two that are added by hand can begin already', async () => {
    const { sheet } = await whileItLooks();
    fireEvent.click(sheet.getByRole('button', { name: 'Add somebody' }));
    for (const name of [/^Claude Sonnet/, /^Shop/]) fireEvent.click(await sheet.findByRole('checkbox', { name }));
    back(sheet);
    await waitFor(() => expect(members(sheet)).toEqual(['Claude Sonnet', 'Shop']));
    about(sheet, 'Which plan do we take?');
    expect(sheet.getByRole('button', { name: 'Start the meeting' })).toHaveProperty('disabled', false);
  });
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
  const last = { meeting: first.meetingOf() };
  first.unmount();

  const again = await openPanel(undefined, last);
  expect(members(again.sheet)).toEqual(chosen);
  again.unmount();
  const later = await openPanel({ agents: async () => [] }, last);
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
    id: 'launch', title: 'Launch', source: 'meeting', messages: [asks('1', 'When?'), voiceOf('Ana', '2', 'In May.'), { ...voiceOf('Ana', '3', 'Do not tell Planner.'), notForAll: true }],
    setup: meetingSetup([], { meeting: { participants: elsewhere, policy: { maxRounds: 4 } } }),
  });
  server.meetings.set('launch', meetingNamed('launch', [memberNamed('Ana')]));
  const { store } = await openAt('/chat?conversation=launch', { server });
  fireEvent.click(await screen.findByRole('button', { name: 'New meeting about this' }));
  await waitFor(() => expect(opened()).toBeNull());
  await panel();
  const draft = () => store.getState().drafts.get(NEW_CHAT);
  await waitFor(() => expect(draft()?.files).toHaveLength(1));
  expect(draft()?.setup?.meeting).toMatchObject({ participants: elsewhere, policy: { maxRounds: 4 }, parentMeetingId: 'launch' });
  const [file] = draft()!.files;
  const talk = await wordsOf((await store.readDraftFile(file.id))!);
  expect(talk).toContain('In May.');
  expect(talk).not.toContain('Do not tell Planner.');
});

test('an answer that comes late does not open the panel again', async () => {
  let give!: () => void;
  const held = new Promise<void>(resolve => { give = resolve; });
  await openAt('/', { services: { agents: async () => { await held; return []; } } });
  fireEvent.click(screen.getByRole('button', { name: /^Who answers/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Meeting/ }));
  const sheet = await panel();
  fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
  const isAway = () => expect(screen.queryByRole('dialog', { name: 'Meeting' })).toBeNull();
  await waitFor(isAway);
  await act(async () => give());
  isAway();
});
