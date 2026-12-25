/** @jest-environment node */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { endLeftOverProgram, programAtWork } from '@/utils/process/programAtWork';
import { killProcessTreeAndWait } from '@/utils/process/killProcessTree';
import { waitUntil } from '../helpers/waitFor';

let child: ChildProcess;
const start = (code: string) => {
  child = spawn(process.execPath, ['-e', code], { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true });
  return child.pid!;
};
const hasEnded = () => child.exitCode !== null || child.signalCode !== null;
afterEach(() => killProcessTreeAndWait(child));

it('sees that a program works although it writes nothing, also when it only waits for one it started', async () => {
  const busy = 'const end = Date.now() + 60000; while (Date.now() < end) {}';
  const look = programAtWork(start(`require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(busy)}], { stdio: 'ignore' })`));
  let last = (await look()).used;
  for (let times = 0; times < 3; times += 1) {
    await waitUntil(async () => {
      const { used } = await look();
      const isOther = used !== last;
      last = used;
      return isOther;
    });
  }
}, 60_000);

it('ends what an earlier FLUJO left running, and never another program that got its number', async () => {
  const pid = start('setInterval(() => {}, 1000)');
  const { program } = await programAtWork(pid)();
  await endLeftOverProgram({ pid, started: '1' });
  expect(hasEnded()).toBe(false);
  const exit = once(child, 'exit');
  await endLeftOverProgram(program!);
  await exit;
  expect(hasEnded()).toBe(true);
}, 60_000);
