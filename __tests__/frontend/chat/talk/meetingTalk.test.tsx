/** @jest-environment ./jest.environment.jsdom.cjs */
import { screen, within } from '@testing-library/react';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';
import { meetingNamed, meetingSetup, memberNamed, newsLine, voiceOf } from '../meetingFixtures';
import type { StandInServer } from '../standInServer';
import { click, openTalk, wait } from './openTalk';
import { asks } from './talkFixtures';

const ANA = memberNamed('Ana');
const BEN = memberNamed('Ben');
const CLEO = memberNamed('Cleo');

const openMeeting = (
  messages: FlujoChatMessage[], people: MeetingParticipant[], more: Partial<MeetingRecord> = {}, prepare?: (server: StandInServer) => void,
) => openTalk([], server => {
  server.addChat({ id: 'chat', title: 'Launch', source: 'meeting', setup: meetingSetup(people.map(({ name }) => name)), messages });
  server.meetings.set('chat', meetingNamed('chat', people, more));
  prepare?.(server);
});

const turnOf = (name: string) => ({
  depth: 1, laneRun: `turn-${name}`, laneIndex: 0, laneCount: 1, subflowId: name.toLowerCase(), laneTitle: name, laneConversationId: `chat-of-${name.toLowerCase()}`,
});
const roundFor = (people: MeetingParticipant[]): Partial<MeetingRecord> => ({
  status: 'running',
  activeRound: {
    id: 'round-1', number: 1, phase: 'discussion', status: 'running', snapshotSeq: 1, startedAt: 1,
    eligibleParticipantIds: people.map(({ id }) => id),
    participantTurnIds: Object.fromEntries(people.map(({ id, name }) => [id, `turn-${name}`])),
  } as MeetingRecord['activeRound'],
});
const now = () => within(screen.getByRole('region', { name: 'Who speaks now' }));

it('shows every voice with its name, the words of the person as theirs, and what happened as one line', async () => {
  await openMeeting([
    asks('1', 'When do we launch?'),
    newsLine('2', { type: 'round:started', round: { number: 1 } }),
    voiceOf('Ana', '3', 'In May.'),
    voiceOf('Ben', '4', 'In June.'),
    newsLine('5', { type: 'participant:silent', participantId: 'cleo', participantName: 'Cleo' }),
  ], [ANA, BEN, CLEO]);
  const messageOf = (words: string) => within(screen.getByText(words).closest<HTMLElement>('[data-message]')!);
  expect(messageOf('In May.').getByText('Ana')).toBeTruthy();
  expect(messageOf('In June.').getByText('Ben')).toBeTruthy();
  expect(messageOf('When do we launch?').queryByText('Ana')).toBeNull();
  expect(screen.getByText('Round 1')).toBeTruthy();
  expect(screen.getByText(/^Cleo/)).toBeTruthy();
});

it('says who works on an answer with the last line of it, who comes next, and when an AI that does not answer is asked again', async () => {
  const people = [ANA, BEN, { ...CLEO, status: 'waiting' as const }];
  const { server, onShow } = await openMeeting([asks('1', 'When do we launch?')], people, roundFor(people));
  server.startRun('chat');
  server.event('chat', { type: 'subflow:start', ...turnOf('Ana') } as never);
  server.event('chat', { type: 'subflow:start', ...turnOf('Ben') } as never);
  await wait();
  expect(now().getByText('Next: Cleo')).toBeTruthy();
  expect(now().getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
    expect.stringContaining('Ana'), expect.stringContaining('Ben'),
  ]);

  server.event('chat', { type: 'recovery:retry', ...turnOf('Ben'), attempt: 1, delayMs: 60_000, retryAt: Date.now() + 60_000 } as never);
  await wait();
  expect(now().getByRole('button', { name: /Ben/ }).textContent).toContain('The AI does not answer. Next try:');
  expect(now().getByRole('button', { name: /Ana/ }).textContent).not.toContain('Next try');

  await click(/^A?\s*Ana/, now());
  expect(onShow).toHaveBeenCalledWith({ kind: 'chat', id: 'chat-of-ana', title: 'Ana' });
});

it('says that the machine of somebody who works on an answer cannot be reached', async () => {
  const people = [ANA, { ...BEN, unreachable: true as const }];
  const { server } = await openMeeting([asks('1', 'When do we launch?')], people, roundFor(people));
  server.startRun('chat');
  for (const { name } of people) server.event('chat', { type: 'subflow:start', ...turnOf(name) } as never);
  await wait();
  expect(now().getByRole('button', { name: /Ben/ }).textContent).toContain('cannot be reached now');
  expect(now().getByRole('button', { name: /Ana/ }).textContent).toContain('Thinking');
});

it('says whom it waits for while it cannot begin, and lets the person take somebody else', async () => {
  const waits = { status: 'paused', errorCode: 'waiting-for-guests', error: 'raw words', waitsFor: 'ben' } as const;
  const { server, onShow } = await openMeeting([asks('1', 'When do we launch?')], [ANA, BEN], waits);
  server.startRun('chat');
  await wait();
  expect(now().getByText('It waits for Ben, who is busy or switched off.')).toBeTruthy();
  await click('Take somebody else');
  expect(onShow).toHaveBeenCalledWith({ kind: 'people' });

  server.meetings.set('chat', meetingNamed('chat', [ANA, BEN], roundFor([ANA, BEN])));
  server.event('chat', { type: 'meeting:update' } as never);
  await wait();
  expect(now().queryByText(/^It waits for/)).toBeNull();
});

it('offers one more round and a meeting about this once it is over', async () => {
  const { server, onShow } = await openMeeting([asks('1', 'When?'), voiceOf('Ana', '2', 'In May.')], [ANA, BEN]);
  await click('One more round');
  expect(server.wishes).toEqual([['chat', { rounds: 1 }]]);
  await click('New meeting about this');
  expect(onShow).toHaveBeenCalledWith({ kind: 'follow-up' });
});

it('goes on in one way after an error', async () => {
  const { server } = await openMeeting([asks('1', 'When?')], [ANA, BEN], { status: 'error', error: 'raw words', errorCode: 'round-cut-off' },
    on => on.changeRow('chat', { status: 'error', lastError: { message: 'raw words' } }));
  expect(screen.queryByText('Something went wrong')).toBeNull();
  expect(screen.queryByText(/raw words/)).toBeNull();
  await click('Go on');
  expect(server.wishes).toEqual([['chat', { rounds: undefined }]]);
});

it('lets the person take somebody else while somebody is away, and no longer once they are back', async () => {
  const gone = newsLine('2', { type: 'participant:error', participantId: 'ben', participantName: 'Ben', error: 'raw words', errorCode: 'gone' });
  const { onShow } = await openMeeting([asks('1', 'When?'), gone], [ANA, { ...BEN, status: 'error' }]);
  expect(screen.getByText(/^Ben/).textContent).not.toContain('raw words');
  await click('Take somebody else');
  expect(onShow).toHaveBeenCalledWith({ kind: 'people' });
});

it('no longer offers somebody else for one who takes part again', async () => {
  const gone = newsLine('2', { type: 'participant:error', participantId: 'ben', participantName: 'Ben', error: 'used up' });
  await openMeeting([asks('1', 'When?'), gone], [ANA, BEN]);
  expect(screen.queryByRole('button', { name: 'Take somebody else' })).toBeNull();
});

it('asks for how a meeting stands only once it has begun', async () => {
  const { server, showChat } = await openMeeting([], [ANA, BEN]);
  const asked = jest.spyOn(server.meetings, 'get');
  await showChat('chat');
  expect(asked).not.toHaveBeenCalled();
  server.event('chat', { type: 'message', message: asks('1', 'When do we launch?') } as never);
  await wait();
  expect(asked).toHaveBeenCalled();
});

it('never offers Go on while a meeting is running without a live chat run yet', async () => {
  await openMeeting([asks('1', 'When do we launch?')], [ANA, BEN], roundFor([ANA, BEN]),
    on => on.changeRow('chat', { status: 'completed' }));
  expect(screen.queryByRole('button', { name: 'Go on' })).toBeNull();
  expect(now().getByText('The meeting goes on')).toBeTruthy();
});

