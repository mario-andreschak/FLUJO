/** The service with real programs. A stand-in system says which ones, and a stand-in agent when something works. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PUT, GET } from '@/app/api/keep-awake/route';
import { startStayingAwake } from '@/backend/services/stayAwake';
import type { KeepAwake } from '@/shared/keepAwake';
import { processAlive } from '@/utils/process/processAlive';
import { waitUntil } from '../helpers/waitFor';

let mockIsAtWork = false;
let mockIsOnBattery = false;
const mockWarn = jest.fn();
const mockDebug = jest.fn();
jest.mock('@/utils/logger', () => {
  const actual = jest.requireActual('@/utils/logger');
  return { ...actual, createLogger: (name: string) => ({ ...actual.createLogger(name), warn: (...told: unknown[]) => mockWarn(...told), debug: (...told: unknown[]) => mockDebug(...told) }) };
});
let mockFolder: string;
jest.mock('@/backend/services/stayAwake/atWork', () => ({ isAnythingAtWork: async () => mockIsAtWork }));
jest.mock('@/backend/services/stayAwake/computer', () => ({
  mayFallAsleep: () => true,
  programsThatKeepAwake: async ({ onlyPluggedIn }: { onlyPluggedIn: boolean }) => (onlyPluggedIn && mockIsOnBattery ? [] : [
    {
      command: process.execPath,
      args: ['-e', `require('fs').writeFileSync(${JSON.stringify(`${mockFolder}/`)} + process.pid, ''); setInterval(() => {}, 1000)`],
    },
    { command: 'a-program-this-computer-does-not-have', args: [] },
  ]),
}));
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockFolder && `${mockFolder}-data` }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => undefined }));

const started = async () => (await fs.readdir(mockFolder)).map(Number);
const alive = async () => (await started()).filter((pid) => processAlive(pid));
const passes = (seconds: number) => jest.advanceTimersByTimeAsync(seconds * 1000);
const choose = (keepAwake: KeepAwake | string) => PUT(new Request('http://localhost:4200/api/keep-awake', {
  method: 'PUT', body: JSON.stringify({ keepAwake }), headers: { host: 'localhost:4200', 'content-type': 'application/json' },
}) as never);
const staysAwake = () => waitUntil(async () => (await alive()).length === 1);
/** Ends a program from outside. FLUJO hears of it a moment after it is gone. */
const endFromOutside = async (pid: number) => {
  const heard = () => mockDebug.mock.calls.filter(([told]) => String(told).endsWith(' ended')).length;
  const before = heard();
  process.kill(pid, 'SIGKILL');
  await waitUntil(() => heard() > before);
};
const startsAnother = (before: number) => waitUntil(async () => (await started()).length > before);
const maySleep = () => waitUntil(async () => (await alive()).length === 0);

beforeAll(async () => {
  mockFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-stays-awake-'));
  await fs.mkdir(`${mockFolder}-data`);
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'performance', 'hrtime'] });
  await startStayingAwake();
});

afterAll(async () => {
  mockIsAtWork = false;
  await passes(80);
  await maySleep();
  jest.useRealTimers();
  await fs.rm(mockFolder, { recursive: true, maxRetries: 10, retryDelay: 100 });
  await fs.rm(`${mockFolder}-data`, { recursive: true, maxRetries: 10, retryDelay: 100 });
});

it('starts nothing at rest, holds the computer while something works, and lets it sleep a minute later', async () => {
  await passes(600);
  expect(await started()).toEqual([]);

  mockIsAtWork = true;
  await passes(10);
  await staysAwake();
  await passes(3600);
  expect(await started()).toHaveLength(1);

  mockIsAtWork = false;
  await passes(30);
  expect(await alive()).toHaveLength(1);
  await passes(40);
  await maySleep();
});

it('follows the choice of the person at once, and the battery', async () => {
  mockIsAtWork = true;
  await passes(10);
  await staysAwake();

  expect(await (await choose('never')).json()).toEqual({ keepAwake: 'never', mayFallAsleep: true });
  await maySleep();
  mockIsOnBattery = true;
  await choose('plugged-in');
  await passes(10);
  expect(await alive()).toEqual([]);
  await choose('always');
  await staysAwake();

  expect((await choose('sometimes')).status).toBe(400);
  const answer = await GET(new Request('http://localhost:4200/api/keep-awake', { headers: { host: 'localhost:4200' } }) as never);
  expect(await answer.json()).toEqual({ keepAwake: 'always', mayFallAsleep: true });
});

it('starts a program again at once when it had worked and was ended from outside', async () => {
  await passes(60);
  const [pid] = await alive();
  const before = (await started()).length;
  await endFromOutside(pid);
  await passes(10);
  await startsAnother(before);
  expect(await started()).toHaveLength(before + 1);
});

it('tries again after a while when nothing here can keep the computer awake, and says so once in the log', async () => {
  expect(mockWarn).not.toHaveBeenCalled();
  const [pid] = await alive();
  const before = (await started()).length;
  await endFromOutside(pid);
  await passes(300);
  expect(await started()).toHaveLength(before);
  await passes(400);
  await startsAnother(before);
  expect(await started()).toHaveLength(before + 1);
  expect(mockWarn).toHaveBeenCalledTimes(1);
  expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining('cannot be kept awake'), { programs: [process.execPath, 'a-program-this-computer-does-not-have'] });
});
