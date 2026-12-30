/** @jest-environment node */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRoomMissing } from '@/utils/diskRoom';
import { writePrivateFile } from '@/utils/privateFile';
import { writeFileAtomic } from '@/utils/storage/backend';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';

const MB = 1024 * 1024;
const refusal = (code: string) => Object.assign(new Error(`${code}: no space left on device, write`), { code });

let folder: string;
let free: number;
let told: string[];
let stopListening: () => void;

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-disk-room-'));
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  jest.spyOn(fs, 'statfs').mockImplementation(async () => ({ bavail: free, bsize: 1, files: 0, ffree: 0 }) as never);
  told = [];
  stopListening = followWorkspaceChanges(topic => { told.push(topic); });
  free = 0;
});

afterEach(async () => {
  free = Infinity;
  await writePrivateFile(path.join(folder, 'last'), 'x', 'test');
  await jest.advanceTimersByTimeAsync(5_000);
  stopListening();
  jest.restoreAllMocks();
  jest.useRealTimers();
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The disk takes the first bytes of the next file and then no more. */
function fullAtTheNextWrite(code = 'ENOSPC') {
  const write = fs.writeFile;
  jest.spyOn(fs, 'writeFile').mockImplementationOnce(async (file, content, options) => {
    await write(file, String(content).slice(0, 1), options);
    throw refusal(code);
  });
}

it('leaves nothing of a private file that could not be written, and says so until as much fits again', async () => {
  const file = path.join(folder, 'floors.json');
  fullAtTheNextWrite();
  await expect(writePrivateFile(file, 'x'.repeat(MB), 'test')).rejects.toThrow('ENOSPC');
  expect(await fs.readdir(folder)).toEqual([]);
  expect(isRoomMissing()).toBe(true);
  expect(told).toEqual(['fleet']);

  free = MB - 1;
  await jest.advanceTimersByTimeAsync(60_000);
  expect(isRoomMissing()).toBe(true);

  free = MB;
  await jest.advanceTimersByTimeAsync(5_000);
  expect(isRoomMissing()).toBe(false);
  expect(told).toEqual(['fleet', 'fleet']);
});

it('notices it for what a workspace keeps too, and forgets a used-up quota with the next save that works', async () => {
  const file = path.join(folder, 'settings.json');
  const open = fs.open;
  jest.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
    const handle = await open(...args);
    handle.writeFile = async () => { throw refusal('EDQUOT'); };
    return handle;
  });
  await expect(writeFileAtomic(file, '{}')).rejects.toThrow('EDQUOT');
  expect(isRoomMissing()).toBe(true);
  free = Infinity;
  await jest.advanceTimersByTimeAsync(60_000);
  expect(isRoomMissing()).toBe(true);
  await writeFileAtomic(file, '{}');
  expect(isRoomMissing()).toBe(false);
});

it('is not about a save that failed for another reason', async () => {
  fullAtTheNextWrite('EACCES');
  await expect(writePrivateFile(path.join(folder, 'floors.json'), 'x', 'test')).rejects.toThrow('EACCES');
  expect(await fs.readdir(folder)).toEqual([]);
  expect(isRoomMissing()).toBe(false);
});
