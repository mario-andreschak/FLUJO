import { talkToLauncher } from '@/backend/launcher';
import { saveUntilStored, waitingSaves } from '@/utils/durableSave';
import { waitUntil } from '../helpers/waitFor';

const told: Array<{ type: string; texts?: string[] }> = [];
const originalSend = process.send;
const before = { message: process.listeners('message'), disconnect: process.listeners('disconnect') };
const say = (type: string) => process.listeners('message').find(listener => !before.message.includes(listener))!({ type }, undefined);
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

it('ends when the launcher says so or is gone', () => {
  say('flujo:stop');
  expect(stop).toHaveBeenLastCalledWith('a stop request');
  process.listeners('disconnect').find(listener => !before.disconnect.includes(listener))!();
  expect(stop).toHaveBeenLastCalledWith('the end of its launcher');
});
