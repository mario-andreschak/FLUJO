import inspector from 'node:inspector';
import { sayAlive, startWithComputer, talkToLauncher } from '@/backend/launcher';
import { saveUntilStored, waitingSaves } from '@/utils/durableSave';
import { waitUntil } from '../helpers/waitFor';

const told: Array<{ type: string; texts?: string[]; wanted?: boolean; mayStandStill?: boolean }> = [];
const originalSend = process.send;
const before = { message: process.listeners('message'), disconnect: process.listeners('disconnect') };
const say = (type: string, more = {}) => process.listeners('message').filter(listener => !before.message.includes(listener)).forEach(listener => listener({ type, ...more }, undefined));
const stop = jest.fn();
let isFull = false;
const save = (kind: 'chat' | 'goal', id: string) => saveUntilStored(() => {
  if (isFull) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
}, { kind, id });

beforeAll(() => {
  process.send = ((message: typeof told[number]) => { told.push(message); return true; }) as typeof process.send;
  talkToLauncher({ stop });
});
afterAll(() => {
  process.send = originalSend;
  for (const listener of process.listeners('message')) if (!before.message.includes(listener)) process.off('message', listener);
  for (const listener of process.listeners('disconnect')) if (!before.disconnect.includes(listener)) process.off('disconnect', listener);
});

it('tells the launcher in every language what is not saved yet and why, tries again when it says so, and tells it when all is saved', async () => {
  await save('goal', 'x');
  expect(told).toEqual([]);
  isFull = true;
  const saved = Promise.all([save('chat', 'a'), save('chat', 'b'), save('goal', 'c')]);
  await waitUntil(() => waitingSaves().length === 3);
  const { type, texts } = told.at(-1)!;
  expect(type).toBe('flujo:notSaved');
  expect(texts).toHaveLength(7);
  expect(texts![0]).toBe('Not saved yet: the storage is full. Free some space. FLUJO keeps trying. Waiting: a chat, the goal of a chat.');
  expect(texts![2]).toContain('Wartet noch: ein Chat, das Ziel eines Chats.');
  isFull = false;
  say('flujo:saveNow');
  await saved;
  expect(told.at(-1)).toEqual({ type: 'flujo:notSaved', texts: undefined });
  expect(stop).not.toHaveBeenCalled();
});

it('asks the desktop app whether it starts with the computer, and knows without one that nobody can say', async () => {
  await expect(startWithComputer(true)).resolves.toBeNull();
  process.env.FLUJO_DESKTOP = '1';
  process.env.FLUJO_LAUNCHER = String(process.ppid);
  try {
    const answer = startWithComputer(true);
    expect(told.at(-1)).toEqual({ type: 'flujo:startWithComputer', wanted: true });
    say('flujo:startsWithComputer', { starts: true });
    await expect(answer).resolves.toBe(true);
  } finally {
    delete process.env.FLUJO_DESKTOP;
    delete process.env.FLUJO_LAUNCHER;
  }
});

it('says every ten seconds that it is alive, and that it may stand still while a debugger is open, but only to its launcher', () => {
  jest.useFakeTimers();
  const signs = () => told.splice(0).map(({ type, mayStandStill }) => [type, mayStandStill]);
  signs();
  try {
    sayAlive();
    expect(signs()).toEqual([]);
    process.env.FLUJO_LAUNCHER = String(process.ppid);
    sayAlive();
    sayAlive();
    expect(signs()).toEqual([['flujo:alive', false]]);
    jest.advanceTimersByTime(20_000);
    expect(signs()).toEqual([['flujo:alive', false], ['flujo:alive', false]]);
    inspector.open(0);
    jest.advanceTimersByTime(10_000);
    expect(signs()).toEqual([['flujo:alive', true]]);
  } finally {
    inspector.close();
    delete process.env.FLUJO_LAUNCHER;
    clearInterval(globalThis.__flujo_alive_timer);
    globalThis.__flujo_alive_timer = undefined;
    jest.useRealTimers();
  }
});

it('ends when the launcher says so or is gone', () => {
  say('flujo:stop');
  expect(stop).toHaveBeenLastCalledWith('a stop request');
  process.listeners('disconnect').find(listener => !before.disconnect.includes(listener))!();
  expect(stop).toHaveBeenLastCalledWith('the end of its launcher');
});
