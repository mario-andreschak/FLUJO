/** @jest-environment node */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getRuntimeProcessIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import { getDataDir } from '@/utils/paths';
import { groupOf } from '../../bin/process-tree.mjs';

jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: jest.fn() }));

const saved = { mark: process.env.FLUJO_COMMAND, launcher: process.env.FLUJO_LAUNCHER };
const started: ChildProcess[] = [];
const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
let folder: string;

/** A program FLUJO number `run` started. */
async function startedBy(run: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', 'console.log("runs"); setTimeout(() => {}, 120_000)'], {
    env: { ...process.env, FLUJO_COMMAND: run }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  started.push(child);
  await once(child.stdout!, 'data');
  return child;
}

/** A new start of FLUJO with this data folder. */
async function start() {
  delete (globalThis as { __flujoOwnPrograms?: unknown }).__flujoOwnPrograms;
  const own = await import('@/backend/ownPrograms');
  await own.beginOwnPrograms();
  return { ...own, run: process.env.FLUJO_COMMAND! };
}

const noteOf = (run: string) => path.join(folder, 'running', `${run}.json`);
const notes = async () => (await fs.readdir(path.join(folder, 'running'))).map(file => path.parse(file).name).sort();

async function leaveNote(run: string, text: string) {
  await fs.mkdir(path.join(folder, 'running'), { recursive: true });
  await fs.writeFile(noteOf(run), text);
}

const gone = { pid: 2 ** 22 + 1 };

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-own-programs-'));
  jest.mocked(getDataDir).mockReturnValue(folder);
  delete process.env.FLUJO_COMMAND;
  delete process.env.FLUJO_LAUNCHER;
});

afterEach(async () => {
  for (const child of started.splice(0)) child.kill('SIGKILL');
  for (const [name, value] of [['FLUJO_COMMAND', saved.mark], ['FLUJO_LAUNCHER', saved.launcher]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await fs.rm(folder, { recursive: true, force: true });
});

it('ends at the next start what a killed FLUJO left at work, and nothing of a FLUJO that runs', async () => {
  const [left, damaged, other] = await Promise.all([startedBy('run-killed'), startedBy('run-damaged command-7'), startedBy('run-other')]);
  const owner = { ...await getRuntimeProcessIdentity(), ...gone };
  const group = await groupOf(process.pid);
  await leaveNote('run-killed', JSON.stringify({ owner, group }));
  await leaveNote('run-damaged', '{"owner":');
  await leaveNote('run-other', JSON.stringify({ owner: await getRuntimeProcessIdentity(), group }));

  const { run } = await start();

  expect(running(left)).toBe(false);
  expect(running(other)).toBe(true);
  if (process.platform === 'win32') expect(running(damaged)).toBe(false);
  expect(await notes()).toEqual(['run-other', run].sort());
}, 60_000);

it('ends everything it started when its window closes, and forgets its note', async () => {
  const { run, endOwnPrograms } = await start();
  const [tool, command, other] = await Promise.all([startedBy(run), startedBy(`${run} command-1`), startedBy('run-other')]);
  await endOwnPrograms();
  expect([tool, command, other].map(running)).toEqual([false, false, true]);
  expect(await notes()).toEqual([]);
}, 60_000);

it('gets a number of its own when a tool of another FLUJO started it', async () => {
  process.env.FLUJO_COMMAND = 'run-outer command-3';
  process.env.FLUJO_LAUNCHER = '1';
  const { run } = await start();
  expect(run).not.toContain('run-outer');
}, 60_000);
