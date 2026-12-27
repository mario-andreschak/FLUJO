/** @jest-environment ./jest.environment.jsdom.cjs */
import { fireEvent, screen, within } from '@testing-library/react';
import type { LinkedMachine } from '@/shared/types/fleet';
import type { MeetingMotion, MeetingRecord } from '@/shared/types/meeting';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';
import { meetingNamed, meetingSetup, memberNamed } from '../../chat/meetingFixtures';
import { asks } from '../../chat/talk/talkFixtures';
import { chatWithDetails, click, doing } from './detailsPage';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  letTheBrowserMeasure();
});

const three = ['Ana', 'Ben', 'Cleo'].map(name => memberNamed(name));

async function openMeeting(more: Partial<MeetingRecord> = {}, linked: LinkedMachine[] = [], exists = true) {
  const chat = chatWithDetails();
  chat.reads.give('/api/fleet/linked', { machines: linked });
  chat.server.addChat({ id: 'a', title: 'Launch', source: 'meeting', setup: meetingSetup(['Ana', 'Ben', 'Cleo']), messages: [asks('1', 'When?')] });
  for (const id of ['chat-of-ana', 'before']) chat.server.addChat({ id });
  if (exists) chat.server.meetings.set('a', meetingNamed('a', three, more));
  const openSetup = jest.fn();
  const followUp = jest.fn(async () => undefined);
  const page = await chat.show({ openSetup, followUp });
  await doing(() => page.details().open({ part: 'progress' }));
  return { ...chat, page, openSetup, followUp };
}

const part = (name: string | RegExp) => within(screen.getByRole('region', { name }));
const write = (label: string | RegExp, value: string) =>
  doing(() => fireEvent.change(screen.getByLabelText(label, { selector: 'input, textarea' }), { target: { value } }));

it('explains when the meeting cannot be read and lets the person try again', async () => {
  const { server } = await openMeeting({}, [], false);

  expect(await screen.findByRole('alert')).toHaveTextContent('This is not there any more.');
  server.meetings.set('a', meetingNamed('a', three));
  await click(screen.getByRole('button', { name: 'Try again' }));

  expect(await screen.findByRole('region', { name: 'Meeting' })).toBeTruthy();
});

it('lets a meeting that is over go on for as many rounds as the person says, or begin anew about the same', async () => {
  const { server, followUp } = await openMeeting({ roundNumber: 3 });
  expect(part('Meeting').getByText('3 rounds done')).toBeTruthy();
  await write(/^More rounds/, '3');
  await click(part('Meeting').getByRole('button', { name: 'Go on' }));
  expect(server.wishes).toEqual([['a', { rounds: 3 }]]);
  await click(part('Meeting').getByRole('button', { name: 'New meeting about this' }));
  expect(followUp).toHaveBeenCalledWith('a');
});

it.each([
  ['one-failed', 'Somebody could not answer, and you wanted the meeting to wait for you then.'],
  ['all-failed', 'Nobody could answer. Let it go on to ask them again, or take somebody else.'],
  ['waiting-for-guests', 'It waits for Ben, who is busy or switched off.'],
] as const)('says in plain words why it does not go on: %s', async (errorCode, words) => {
  await openMeeting({ status: 'error', error: 'raw words', errorCode, waitsFor: 'ben' });
  expect(part('Meeting').getByText(words)).toBeTruthy();
  expect(screen.queryByText('raw words')).toBeNull();
});

it('names everybody who is there, says why somebody is not, and leads to who takes part', async () => {
  const [ana, ben, cleo] = three;
  const { openSetup } = await openMeeting({
    participants: [ana, { ...ben, status: 'error', error: 'raw words', errorCode: 'gone' }, { ...cleo, status: 'left' }], moderatorParticipantId: 'ana',
  });
  const who = part(/^Who takes part/);
  expect(who.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([expect.stringContaining('Ana'), expect.stringContaining('Ben')]);
  expect(who.getAllByRole('listitem')[1].textContent).not.toContain('raw words');
  await click(who.getByRole('button', { name: 'Change who takes part and how it goes' }));
  expect(openSetup).toHaveBeenCalled();
  await click(who.getByRole('button', { name: /Ana/ }));
  expect(screen.getByText('Talk of chat-of-ana')).toBeTruthy();
});

it('says of somebody whose computer is away since when, and shows it on their picture', async () => {
  const awaySince = new Date(2026, 0, 2, 7, 46).toISOString();
  const [ana, ben, cleo] = three;
  const elsewhere = { fleet: { machineId: 'laptop', target: 'brain', targetKind: 'model' as const } };
  await openMeeting({
    participants: [ana, { ...ben, ...elsewhere, unreachable: true }, { ...cleo, status: 'error', errorCode: 'gone', ...elsewhere }],
  }, [{ machineId: 'laptop', name: 'Laptop', awaySince }]);
  const who = part(/^Who takes part/);
  await who.findByText(/^Not reachable since/);
  const rows = who.getAllByRole('listitem');
  expect(rows.map(row => row.querySelector('[data-away]') !== null)).toEqual([false, true, true]);
  expect(rows[2].textContent).not.toContain('Not reachable');
});

it('puts something to the vote, and shows what came out of it with who voted how', async () => {
  const motion = {
    id: 'm', kind: 'finish', status: 'accepted', reason: 'We agree', openedAt: 1,
    votes: [{ participantId: 'ana', choice: 'yes', rationale: 'Good' }, { participantId: 'ben', choice: 'no' }],
  } as unknown as MeetingMotion;
  const { server } = await openMeeting({ motions: [motion] });
  const votes = part('Votes');
  expect(votes.getByText(/We agree/)).toBeTruthy();
  await click(votes.getByText('Who voted what'));
  expect(votes.getByText(/Good/).textContent).toContain('Ana');
  await click(votes.getByRole('button', { name: 'Put something to the vote' }));
  await click(votes.getByRole('button', { name: 'Let them vote' }));
  expect(server.wishes).toEqual([['a', { motion: { kind: 'finish', proposal: undefined } }]]);
});

it('lets some of them talk among themselves once there are two and a topic', async () => {
  const { server } = await openMeeting();
  const groups = part('Small groups');
  await click(groups.getByRole('button', { name: 'Let some talk among themselves' }));
  const begin = groups.getByRole<HTMLButtonElement>('button', { name: 'Let them talk' });
  await write(/^What they talk about/, 'The price');
  await click(groups.getByRole('checkbox', { name: /Ana/ }));
  expect(begin.disabled).toBe(true);
  await click(groups.getByRole('checkbox', { name: /Cleo/ }));
  await click(begin);
  expect(server.wishes).toEqual([['a', { group: { participantIds: ['ana', 'cleo'], topic: 'The price' } }]]);
});

it('keeps what the person writes down for themselves', async () => {
  await openMeeting();
  const notes = part('Your notes');
  await click(notes.getByRole('button', { name: 'Write a note' }));
  await write(/^Note/, 'Ask Ben again');
  await click(notes.getByRole('button', { name: 'Keep it' }));
  expect(part('Your notes').getByText('Ask Ben again')).toBeTruthy();
});

it('leads to the meeting this one goes on from', async () => {
  await openMeeting({ parentMeetingId: 'before' });
  await click(screen.getByRole('button', { name: 'Open the meeting before' }));
  expect(screen.getByText('Talk of before')).toBeTruthy();
});
