/** A window hears on one connection what changed, and reads only that again. */
import type { ReactElement } from 'react';
import { act, render } from '@testing-library/react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { reach } from '@/frontend/services/reach';
import { ENCRYPTION_UNLOCKED_EVENT } from '@/frontend/utils/encryptionLock';
import type { ChangeTopic } from '@/shared/types/changes';
import { ChangeStream, installChangeStream } from '../../helpers/changeStream';

const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
let shown: DocumentVisibilityState = 'visible';
const show = (state: DocumentVisibilityState) => act(async () => {
  shown = state;
  document.dispatchEvent(new Event('visibilitychange'));
});

let stream: ReturnType<typeof installChangeStream>;

function Piece({ topics, read, apartMs = 2_000, workspace }: { topics: ChangeTopic[]; read: () => unknown; apartMs?: number; workspace?: string }) {
  useUpToDate(topics, read, { apartMs, workspace });
  return null;
}

async function openPage(page: ReactElement) {
  const shown = render(page);
  await act(async () => undefined);
  return shown;
}

beforeEach(() => {
  jest.useFakeTimers();
  shown = 'visible';
  jest.spyOn(document, 'visibilityState', 'get').mockImplementation(() => shown);
  stream = installChangeStream();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('opens one connection for the whole window and reads only what changed', async () => {
  const goals = jest.fn();
  const teams = jest.fn();
  const { unmount } = await openPage(<><Piece topics={['goals']} read={goals} /><Piece topics={['teams', 'workflows']} read={teams} /></>);
  expect(stream.open()).toHaveLength(1);
  await act(async () => { stream.open()[0].hello(); });
  await passTime(5_000);
  await act(async () => { stream.open()[0].changed('workflows'); });
  await passTime(0);
  expect(goals).toHaveBeenCalledTimes(1);
  expect(teams).toHaveBeenCalledTimes(2);
  unmount();
  expect(stream.open()).toHaveLength(0);
});

it('stays quiet for ten minutes when nothing changes, and hears the next change', async () => {
  const goals = jest.fn();
  await openPage(<Piece topics={['goals']} read={goals} />);
  const [connection] = stream.open();
  await act(async () => { connection.hello(); });
  for (let minute = 0; minute < 10 * 4; minute += 1) {
    await passTime(15_000);
    await act(async () => { connection.ping(); });
  }
  expect(goals).toHaveBeenCalledTimes(1);
  expect(ChangeStream.opened).toHaveLength(1);
  await act(async () => { connection.changed('goals'); });
  await passTime(0);
  expect(goals).toHaveBeenCalledTimes(2);
});

it('never reads twice at once, keeps its distance, and reads once more for what changed meanwhile', async () => {
  let finish = () => {};
  const read = jest.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  await openPage(<Piece topics={['personas']} read={read} />);
  const [connection] = stream.open();
  await act(async () => { connection.hello(); finish(); });
  await passTime(5_000);
  for (let word = 0; word < 5; word += 1) await act(async () => { connection.changed('personas'); });
  await passTime(10_000);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => { connection.changed('personas'); connection.changed('personas'); finish(); });
  await passTime(2_000);
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => { finish(); });
  await passTime(10_000);
  expect(read).toHaveBeenCalledTimes(3);
});

it('holds no connection while nobody sees the window, and reads what changed meanwhile when it is seen again', async () => {
  const goals = jest.fn();
  const teams = jest.fn();
  await openPage(<><Piece topics={['goals']} read={goals} /><Piece topics={['teams']} read={teams} /></>);
  await act(async () => { stream.open()[0].hello(); });
  await show('hidden');
  expect(stream.open()).toHaveLength(0);
  await passTime(3_600_000);
  expect(ChangeStream.opened).toHaveLength(1);
  await show('visible');
  await act(async () => { stream.open()[0].hello({ goals: 60_000 }); });
  await passTime(0);
  expect(goals).toHaveBeenCalledTimes(2);
  expect(teams).toHaveBeenCalledTimes(1);
});

it('opens a broken or silent connection again with longer pauses, and reads for itself meanwhile', async () => {
  const read = jest.fn();
  await openPage(<Piece topics={['chats']} read={read} />);
  await act(async () => { stream.open()[0].hello(); });
  await passTime(30_000);
  expect(stream.open()).toHaveLength(0);
  await passTime(1_000);
  expect(stream.open()).toHaveLength(1);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await act(async () => { stream.open()[0]?.onerror?.(); });
    await passTime(60_000);
  }
  const attempts = ChangeStream.opened.length;
  expect(attempts).toBeLessThanOrEqual(20);
  expect(read.mock.calls.length).toBeGreaterThan(5);
  await passTime(1);
  read.mockClear();
  await act(async () => { stream.open()[0].hello(); });
  await passTime(15_000);
  await act(async () => { stream.open()[0].ping(); });
  await passTime(15_000);
  expect(read).not.toHaveBeenCalled();
});

it('reads what has no topic until it worked once, also while the connection is silent', async () => {
  const read = jest.fn().mockResolvedValue(true).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
  await openPage(<Piece topics={[]} read={read} />);
  await passTime(30 * 60_000);
  expect(read).toHaveBeenCalledTimes(3);
});

it('tries a failed read again with longer pauses, but not while nobody sees the window', async () => {
  const read = jest.fn(async () => { throw new Error('not now'); });
  await openPage(<Piece topics={['chats']} read={read} />);
  await act(async () => { stream.open()[0].hello(); });
  await passTime(2_000 + 4_000 + 8_000);
  expect(read).toHaveBeenCalledTimes(4);
  await show('hidden');
  await passTime(600_000);
  expect(read).toHaveBeenCalledTimes(4);
  await show('visible');
  await passTime(0);
  expect(read).toHaveBeenCalledTimes(5);
});

it('asks again as soon for what is rarely read as for everything else, and at once when another part can read again', async () => {
  const works = { numbers: false, goals: false };
  const numbers = jest.fn(async () => works.numbers);
  const goals = jest.fn(async () => works.goals);
  await openPage(<><Piece topics={['usage']} read={numbers} apartMs={10_000} /><Piece topics={['goals']} read={goals} /></>);
  await act(async () => { stream.open()[0].hello(); });
  await passTime(2_000);
  expect(numbers).toHaveBeenCalledTimes(2);
  await passTime(40_000);
  const [before, beforeGoals] = [numbers.mock.calls.length, goals.mock.calls.length];
  works.numbers = true;
  works.goals = true;
  await act(async () => { stream.open()[0].changed('goals'); });
  await passTime(100);
  expect(goals).toHaveBeenCalledTimes(beforeGoals + 1);
  expect(numbers).toHaveBeenCalledTimes(before + 1);
});

it.each<[string, () => void]>([
  ['FLUJO answers on the connection again', () => stream.open()[0].hello()],
  ['something changed', () => stream.open()[0].changed('chats')],
])('does not wait out the long pause after failed reads when %s', async (_what, word) => {
  const read = jest.fn(async () => { throw new Error('not now'); });
  await openPage(<Piece topics={['chats']} read={read} />);
  await act(async () => { stream.open()[0].hello(); });
  await stream.quiet(125_000, passTime);
  const failed = read.mock.calls.length;
  read.mockResolvedValue(undefined as never);
  await act(async () => { word(); });
  await passTime(0);
  expect(read).toHaveBeenCalledTimes(failed + 1);
  await stream.quiet(120_000, passTime);
  expect(read).toHaveBeenCalledTimes(failed + 1);
});

it('listens again at once in every workspace when it hears that FLUJO is back', async () => {
  const askers: Array<Parameters<typeof reach.ask>[0]> = [];
  jest.spyOn(reach, 'ask').mockImplementation(async (tell) => { askers.push(tell); });
  await openPage(<><Piece topics={['teams']} read={jest.fn()} /><Piece topics={['teams']} read={jest.fn()} workspace="second" /></>);
  expect(stream.open().map(({ url }) => url.includes('workspace=second')).sort()).toEqual([false, true]);
  const breakAll = () => act(async () => { for (const connection of stream.open()) connection.onerror?.(); });
  for (let minute = 0; minute < 6; minute += 1) {
    await breakAll();
    await passTime(60_000);
  }
  await breakAll();
  await passTime(1);
  expect(stream.open()).toHaveLength(0);
  await act(async () => { askers.at(-1)!(true); });
  expect(stream.open()).toHaveLength(2);
});

it.each<[string, string]>([
  ['the password was typed', ENCRYPTION_UNLOCKED_EVENT],
  ['the computer is online again', 'online'],
])('reads and listens again at once when %s', async (_what, event) => {
  const read = jest.fn(async () => { throw new Error('locked'); });
  await openPage(<Piece topics={['chats']} read={read} />);
  for (let minute = 0; minute < 10; minute += 1) {
    await act(async () => { stream.open()[0]?.onerror?.(); });
    await passTime(60_000);
  }
  await act(async () => { stream.open()[0]?.onerror?.(); });
  await passTime(1);
  expect(stream.open()).toHaveLength(0);
  const failed = read.mock.calls.length;
  read.mockResolvedValue(undefined as never);
  await act(async () => { window.dispatchEvent(new Event(event)); });
  await passTime(0);
  expect(read).toHaveBeenCalledTimes(failed + 1);
  expect(stream.open()).toHaveLength(1);
  await act(async () => { stream.open()[0].hello(); });
  await passTime(1_000);
  expect(read).toHaveBeenCalledTimes(failed + 1);
});
