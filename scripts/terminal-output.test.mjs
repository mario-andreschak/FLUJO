import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { spawn } from '@lydell/node-pty';
import { removeFolder } from '../bin/remove-folder.mjs';
import { productionNodeArgs } from './launch-next.mjs';

const onWindows = process.platform === 'win32';
const bin = new URL('../bin/terminal-output.mjs', import.meta.url).href;

/** A program in a real terminal. Beside what it says there it writes down how far it is. */
async function inTerminal(t, { nodeArgs = [], work }) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'flujo-terminal-'));
  const program = path.join(folder, 'program.cjs');
  const report = path.join(folder, 'step');
  await writeFile(program, `const isAt = (step) => require('node:fs').writeFileSync(${JSON.stringify(report)}, String(step));\n${work}`);
  const terminal = spawn(process.execPath, [...nodeArgs, program], { cwd: folder, cols: 80, rows: 30, env: process.env });
  let said = '';
  terminal.onData((text) => { said += text; });
  const ended = new Promise((resolve) => { terminal.onExit(resolve); });
  t.after(async () => {
    terminal.kill();
    await ended;
    await removeFolder(folder);
  });
  return {
    terminal, ended,
    step: async () => Number(await readFile(report, 'utf8').catch(() => 0)),
    steps: () => [...stripVTControlCharacters(said).matchAll(/Schritt (\d+) ✓ 步骤/g)].map(([, step]) => Number(step)),
  };
}

const until = async (isSo) => { while (!await isSo()) await delay(10); };
const upTo = (last) => Array.from({ length: last }, (_, index) => index + 1);

/** A terminal keeps some of what nobody reads yet, so each step says more than one line. */
const COUNTS = `
let step = 0;
setInterval(() => {
  step += 1;
  (step % 2 ? console.log : console.error)('Schritt ' + step + ' ✓ 步骤' + ' .'.repeat(1_000));
  isAt(step);
}, 5);`;

test('a terminal that holds up what the server says does not hold up the server, and gets all of it afterwards', { timeout: 60_000 }, async (t) => {
  const { terminal, step, steps } = await inTerminal(t, { nodeArgs: productionNodeArgs(), work: COUNTS });
  await until(() => steps().length > 3);
  terminal.pause();
  const held = await step();
  await until(async () => await step() > held + 300);
  terminal.resume();
  const reached = await step();
  await until(() => steps().includes(reached));
  // Windows shows what is on the screen, and a fast program runs past it.
  if (!onWindows) assert.deepEqual(steps().slice(0, reached), upTo(reached));
});

for (const [how, end] of Object.entries({
  'ends with a number': 'process.exit(7);',
  ...(!onWindows && { 'is ended by a signal': 'untilPrinted(); process.kill(process.pid, "SIGTERM");' }),
})) test(`the last lines of a launcher that ${how} are there`, { timeout: 60_000 }, async (t) => {
  const { ended, steps } = await inTerminal(t, { work: `
    import(${JSON.stringify(bin)}).then(({ printBesideTheWork, untilPrinted }) => {
      printBesideTheWork();
      for (let step = 1; step <= 20; step += 1) console.log('Schritt ' + step + ' ✓ 步骤');
      ${end}
    });` });
  const { exitCode, signal } = await ended;
  assert.deepEqual([exitCode, signal || undefined], how === 'ends with a number' ? [7, undefined] : [0, os.constants.signals.SIGTERM]);
  await until(() => steps().includes(20));
  assert.deepEqual([...new Set(steps())], upTo(20));
});
