/** @jest-environment jsdom */
/** The card of a team that works for a meeting follows the team, also after the meeting was stopped and continued. */
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import MeetingTeams, { CommissionTeamDialog } from '@/frontend/components/Meetings/MeetingTeams';
import type { MeetingRecord } from '@/shared/types/meeting';
import type { UltrateamView } from '@/shared/types/ultrateam';

jest.mock('@/frontend/components/Chat/ChatMarkdown', () => ({
  ChatMarkdownContent: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
const mockListTeams = jest.fn();
const mockCommission = jest.fn();
jest.mock('@/frontend/services/meetings', () => ({
  meetingsService: { listTeams: (id: string) => mockListTeams(id), commissionTeam: (...args: unknown[]) => mockCommission(...args) },
}));
const mockActOnTeam = jest.fn();
jest.mock('@/frontend/components/Ultrateam/api', () => ({
  ...jest.requireActual('@/frontend/components/Ultrateam/api'),
  actOnTeam: (...args: unknown[]) => mockActOnTeam(...args),
}));

const REFRESH_MS = 3_000;
const team = (over: Partial<UltrateamView>) => ({
  teamId: 'team-1', goal: 'Build it', status: 'working', members: [], messages: [], tasks: [], ...over,
}) as unknown as UltrateamView;
const meeting = (over: Partial<MeetingRecord>) => ({ id: 'm-1', teamIds: ['team-1'], status: 'running', lastEventSeq: 4, ...over }) as MeetingRecord;
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

beforeEach(() => { jest.useFakeTimers(); mockListTeams.mockReset(); });
afterEach(() => { jest.useRealTimers(); });

it('follows a team that continuing the meeting resumed, up to its result', async () => {
  const onProgress = jest.fn();
  mockListTeams.mockResolvedValue([team({})]);
  const card = (over: Partial<MeetingRecord>) => <MeetingTeams meeting={meeting(over)} onProgress={onProgress} />;
  const view = render(card({}));
  await wait(0);
  expect(screen.getByRole('button', { name: 'Pause team' })).toBeInTheDocument();

  mockListTeams.mockResolvedValue([team({ status: 'paused' })]);
  view.rerender(card({ status: 'cancelled', lastEventSeq: 5 }));
  await wait(REFRESH_MS);
  expect(screen.getByRole('button', { name: 'Resume team' })).toBeInTheDocument();

  // A stopped meeting with a paused team is not asked again and again.
  mockListTeams.mockClear();
  await wait(5 * REFRESH_MS);
  expect(mockListTeams).not.toHaveBeenCalled();

  // The meeting runs again a moment before its teams do: the first read still finds the team paused.
  view.rerender(card({ status: 'running', lastEventSeq: 6 }));
  await wait(0);
  expect(screen.getByRole('button', { name: 'Resume team' })).toBeInTheDocument();
  mockListTeams.mockResolvedValue([team({})]);
  await wait(REFRESH_MS);
  expect(screen.getByRole('button', { name: 'Pause team' })).toBeInTheDocument();

  view.rerender(card({ status: 'completed', lastEventSeq: 9 }));
  onProgress.mockClear();
  mockListTeams.mockResolvedValue([team({ status: 'finished', result: 'It is built.' })]);
  await wait(REFRESH_MS);
  expect(screen.getByText('It is built.')).toBeInTheDocument();
  expect(onProgress).toHaveBeenCalledTimes(1);
});

it('sees the resumed team when the continued round ended before the card heard that it ran', async () => {
  mockListTeams.mockResolvedValue([team({ status: 'paused' })]);
  const view = render(<MeetingTeams meeting={meeting({ status: 'completed', lastEventSeq: 5 })} />);
  await wait(0);
  mockListTeams.mockResolvedValue([team({})]);
  view.rerender(<MeetingTeams meeting={meeting({ status: 'completed', lastEventSeq: 9 })} />);
  await wait(0);
  expect(screen.getByRole('button', { name: 'Pause team' })).toBeInTheDocument();
});

it('shows the result of a team although every read takes longer than the time between two', async () => {
  mockListTeams.mockResolvedValue([team({})]);
  render(<MeetingTeams meeting={meeting({})} />);
  await wait(0);
  const reads: Array<(teams: UltrateamView[]) => void> = [];
  mockListTeams.mockImplementation(() => new Promise((resolve) => { reads.push(resolve); }));
  await wait(3 * REFRESH_MS);
  reads[0]([team({ status: 'finished', result: 'It is built.' })]);
  await wait(0);
  expect(screen.getByText('It is built.')).toBeInTheDocument();
  expect(reads).toHaveLength(1);
});

it('leaves the meeting the person switched to alone when an action in the last one ends late', async () => {
  mockListTeams.mockResolvedValue([team({})]);
  let paused!: () => void;
  mockActOnTeam.mockReturnValue(new Promise<void>((resolve) => { paused = resolve; }));
  const view = render(<MeetingTeams meeting={meeting({})} />);
  await wait(0);
  fireEvent.click(screen.getByRole('button', { name: 'Pause team' }));
  let show!: (teams: UltrateamView[]) => void;
  mockListTeams.mockReset().mockReturnValueOnce(new Promise((resolve) => { show = resolve; })).mockResolvedValue([]);
  view.rerender(<MeetingTeams meeting={meeting({ id: 'm-2', teamIds: ['team-2'], status: 'completed' })} />);
  await wait(0);
  paused();
  await wait(0);
  show([team({ teamId: 'team-2', status: 'finished', result: 'Of the other meeting.' })]);
  await wait(0);
  expect(screen.getByText('Of the other meeting.')).toBeInTheDocument();
  expect(mockListTeams.mock.calls).toEqual([['m-2']]);
});

it('tells its owner about a new state or result, not about messages inside the team', async () => {
  const onProgress = jest.fn();
  mockListTeams.mockResolvedValue([team({})]);
  render(<MeetingTeams meeting={meeting({})} onProgress={onProgress} />);
  await wait(0);
  mockListTeams.mockResolvedValue([team({ messages: [{ id: 'x' }] as unknown as UltrateamView['messages'] })]);
  await wait(REFRESH_MS);
  expect(onProgress).not.toHaveBeenCalled();
  mockListTeams.mockResolvedValue([team({ status: 'finished', result: 'It is built.' })]);
  await wait(REFRESH_MS);
  expect(onProgress).toHaveBeenCalledTimes(1);
});

it('starts one team, however often the start is pressed while it is on its way, and stays open meanwhile', async () => {
  let started!: (answer: { teamId: string }) => void;
  mockCommission.mockReturnValue(new Promise((resolve) => { started = resolve; }));
  const onClose = jest.fn();
  const onStarted = jest.fn();
  render(<CommissionTeamDialog open meeting={meeting({ title: 'Release day' })} suggestedGoal="Build it" onClose={onClose} onStarted={onStarted} />);
  const form = screen.getByRole('textbox').closest('form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  fireEvent.click(screen.getByRole('button', { name: 'Commission Ultrateam' }));
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  await wait(0);
  expect(mockCommission).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  started({ teamId: 'team-9' });
  await wait(0);
  expect(onStarted.mock.calls).toEqual([['team-9']]);
  expect(onClose).toHaveBeenCalledTimes(1);
});
