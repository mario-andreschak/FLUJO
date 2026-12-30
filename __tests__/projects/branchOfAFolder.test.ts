/** A chat names the branch of its folder from the first look on, also after a restart and when that look goes wrong. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { waitUntil } from '../helpers/waitFor';

const tellSetup = jest.fn(async () => undefined);
jest.mock('@/backend/execution/flow/chatSetup/tellSetup', () => ({ tellSetup: (...args: unknown[]) => tellSetup(...args as []) }));

const warn = jest.fn();
jest.mock('@/utils/logger', () => ({ createLogger: () => ({ verbose() {}, debug() {}, info() {}, error() {}, warn: (...args: unknown[]) => warn(...args) }) }));

let folder: string;
beforeEach(async () => {
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-branch-')));
  await simpleGit(folder).raw(['init', '-b', 'main']);
  tellSetup.mockClear();
});
afterEach(() => fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const parts = () => ({
  ...require('@/backend/services/projects/lookForBranch') as typeof import('@/backend/services/projects/lookForBranch'),
  ...require('@/backend/services/projects/projectBranches') as typeof import('@/backend/services/projects/projectBranches'),
});
const isTold = (...chats: string[]) => waitUntil(() => tellSetup.mock.calls.length === chats.length, { waitingFor: 'the chats to be told' });

it('is looked at once for all chats that show the folder, and each of them hears of it', async () => {
  const { knownBranch, lookForBranch } = parts();
  expect(knownBranch(folder)).toBeUndefined();
  lookForBranch(folder, 'one');
  lookForBranch(folder, 'two');
  await isTold('one', 'two');
  expect(knownBranch(folder)).toBe('main');
  expect(tellSetup.mock.calls.flat().filter(told => typeof told === 'string').sort()).toEqual(['one', 'two']);
});

it('is looked at again soon when Git could not say it', async () => {
  const { knownBranch, lookForBranch } = parts();
  const head = path.join(folder, '.git', 'HEAD');
  const whole = await fs.readFile(head);
  await fs.writeFile(head, 'broken');
  lookForBranch(folder, 'one');
  await waitUntil(() => warn.mock.calls.length > 0, { waitingFor: 'the look that goes wrong' });
  expect(knownBranch(folder)).toBeUndefined();
  await fs.writeFile(head, whole);
  await isTold('one');
  expect(knownBranch(folder)).toBe('main');
});

it('is read without starting a program that the settings of the repository name', async () => {
  const { knownBranch, lookForBranch } = parts();
  const started = path.join(folder, 'started');
  await fs.writeFile(path.join(folder, 'page.txt'), 'hello');
  await simpleGit(folder).raw(['add', '.']);
  await fs.appendFile(path.join(folder, '.git', 'config'), `[core]\n\tfsmonitor = "echo x > '${started.replaceAll('\\', '/')}' #"\n`);
  lookForBranch(folder, 'one');
  await isTold('one');
  expect(knownBranch(folder)).toBe('main');
  await expect(fs.access(started)).rejects.toThrow();
  await simpleGit(folder).raw(['status']);
  await expect(fs.access(started)).resolves.toBeUndefined();
});

it('is not looked for again in a folder that has none', async () => {
  const { knownBranch, lookForBranch } = parts();
  await fs.rm(path.join(folder, '.git'), { recursive: true, maxRetries: 10, retryDelay: 100 });
  lookForBranch(folder, 'one');
  await isTold('one');
  expect(knownBranch(folder)).toBeNull();
});
