/** @jest-environment node */
import { execFile } from 'node:child_process';
import { endWindowsOrphans } from '@/utils/process/windowsPrograms';

jest.mock('node:child_process', () => ({ ...jest.requireActual('node:child_process'), execFile: jest.fn() }));

type Program = { pid: number; parent: number; startedAt: number; name?: string; survives?: number };
let programs: Program[];
let ended: number[];
let listings: number;
let failures: number;
const fileTime = (milliseconds: number) => String(BigInt(milliseconds + 11_644_473_600_000) * BigInt(10_000));

beforeEach(() => {
  ended = []; listings = 0; failures = 0;
  jest.mocked(execFile).mockImplementation(((file: string, args: string[], _options: unknown, answer: (error: unknown, stdout?: string) => void) => {
    const done = (error: unknown, stdout?: string) => setImmediate(answer, error, stdout);
    if (file === 'taskkill') {
      const pid = Number(args[args.indexOf('/PID') + 1]);
      ended.push(pid);
      const program = programs.find(entry => entry.pid === pid);
      if (program && !program.survives) programs = programs.filter(entry => entry !== program);
      else if (program) program.survives!--;
      done(null, '');
      return;
    }
    listings++;
    if (failures) { failures--; done(new Error('The query service is starting')); return; }
    const parent = Number(/ParentProcessId=(\d+)/.exec(args.at(-1)!)![1]);
    done(null, programs.filter(entry => entry.parent === parent)
      .map(entry => `${entry.pid} ${entry.parent} ${fileTime(entry.startedAt)} 0 0 ${entry.name ?? 'git.exe'}\r\n`).join(''));
  }) as never);
});

const life = { startedAt: 1_000_000, endedAt: 2_000_000 };

it('ends what a program left running and nothing that belongs to another program with the same number', async () => {
  programs = [
    { pid: 11, parent: 10, startedAt: 1_500_000 },
    { pid: 12, parent: 10, startedAt: 2_000_000 },
    { pid: 13, parent: 10, startedAt: 900_000 },
    { pid: 14, parent: 10, startedAt: 2_000_500 },
    { pid: 15, parent: 99, startedAt: 1_500_000 },
    { pid: 16, parent: 10, startedAt: 1_200_000, name: 'conhost.exe' },
  ];
  await expect(endWindowsOrphans(10, life, 10_000)).resolves.toBe(true);
  expect(ended.sort()).toEqual([11, 12]);
});

it('asks again until everything is gone, also after a listing that failed', async () => {
  programs = [{ pid: 11, parent: 10, startedAt: 1_500_000, survives: 1 }];
  failures = 1;
  await expect(endWindowsOrphans(10, life, 10_000)).resolves.toBe(true);
  expect(ended).toEqual([11, 11]);
  expect(listings).toBe(4);
});

it('says so when something cannot be ended, and nothing waits for it any longer', async () => {
  programs = [{ pid: 11, parent: 10, startedAt: 1_500_000, survives: Infinity }];
  await expect(endWindowsOrphans(10, life, 150)).resolves.toBe(false);
});
