// Kills a stand-in for the FLUJO server while its tools work, and checks by process id that nothing they started goes on.
// Build first: npm run build:mcp. The programs under test end by themselves when the test is over.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const onWindows = process.platform === 'win32';
const bin = pathToFileURL(path.join(import.meta.dirname, '..', 'bin', '/')).href;
let sandbox;

const isRunning = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};

const FILES = {
  'hold.cjs': `
const { existsSync, renameSync, writeFileSync } = require('node:fs');
const report = process.argv[2] + '.pid';
writeFileSync(report + '.tmp', String(process.pid));
renameSync(report + '.tmp', report);
setInterval(() => { if (existsSync('../test-is-over')) process.exit(); }, 250);
setTimeout(() => process.exit(), 180_000);`,
  // A tool that ignores the end of its input, and what it started through a program that is gone.
  'tool.cjs': `
const { spawn } = require('node:child_process');
const quiet = { stdio: 'ignore', windowsHide: true };
require('./hold.cjs');
if (process.platform === 'win32') {
  spawn('cmd', ['/d', '/c', 'start', '/b', 'node', 'hold.cjs', 'second'], quiet);
  spawn('cmd', ['/d', '/c', 'start', '/min', 'node', 'hold.cjs', 'window'], quiet);
} else {
  spawn('sh', ['-c', 'node hold.cjs second &'], quiet);
  spawn(process.execPath, ['hold.cjs', 'window'], { ...quiet, detached: true });
}`,
  'server.mjs': `
import { spawn } from 'node:child_process';
import { endProgramsOf } from '${bin}end-programs.mjs';
import { groupOf, OWN_MARK } from '${bin}process-tree.mjs';
spawn(process.execPath, ['tool.cjs', 'tool'], { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true });
process.on('message', async () => {
  process.send(await endProgramsOf([process.env[OWN_MARK]], { groups: [await groupOf(process.pid)], keeps: process.pid }));
});`,
  'launcher.mjs': `
import { spawn } from 'node:child_process';
import { OWN_MARK } from '${bin}process-tree.mjs';
import { stopServerWithLauncher, withLauncher } from '${bin}server-stop.mjs';
const launched = withLauncher();
const child = spawn(process.execPath, ['server.mjs'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, ...launched } });
const stopping = stopServerWithLauncher(child, { startedAt: Date.now(), run: launched[OWN_MARK], hearsMessages: true, onStop: () => {} });
process.on('message', () => child.send('end your programs'));
child.on('message', (message) => process.send({ ended: message }));
child.once('exit', async () => { await stopping.ended(); process.exit(); });
process.send({ server: child.pid });`,
};

/** A FLUJO at work with a folder of its own, in a process group of its own as in a terminal. */
async function atWork() {
  const folder = await fs.mkdtemp(path.join(sandbox, 'flujo-'));
  await Promise.all(Object.entries(FILES).map(([name, text]) => fs.writeFile(path.join(folder, name), text)));
  const launcher = spawn(process.execPath, ['launcher.mjs'], { cwd: folder, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true, detached: !onWindows });
  const [{ server }] = await once(launcher, 'message');
  const pids = { server };
  for (const name of ['tool', 'second', 'window']) {
    for (const until = Date.now() + 60_000; !pids[name]; await delay(50)) {
      assert.ok(Date.now() < until, `${name} did not start`);
      pids[name] = Number(await fs.readFile(path.join(folder, `${name}.pid`), 'utf8').catch(() => 0));
    }
  }
  return { launcher, pids };
}

const running = (pids) => Object.keys(pids).filter((name) => isRunning(pids[name]));

before(async () => { sandbox = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-ends-'))); });
after(async () => {
  await fs.writeFile(path.join(sandbox, 'test-is-over'), '');
  await delay(1_000);
  await fs.rm(sandbox, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

it('a killed server leaves only what stands apart from it, and another FLUJO works on', async () => {
  const [killed, other] = await Promise.all([atWork(), atWork()]);
  const ended = once(killed.launcher, 'exit');
  process.kill(killed.pids.server, 'SIGKILL');
  await ended;
  assert.deepEqual(running(killed.pids), ['window']);
  assert.deepEqual(running(other.pids), ['server', 'tool', 'second', 'window']);

  // As when its window is closed: the server goes on until its programs are gone.
  const answer = once(other.launcher, 'message');
  other.launcher.send('end');
  assert.deepEqual((await answer)[0], { ended: true });
  assert.deepEqual(running(other.pids), ['server', 'window']);
  const otherEnded = once(other.launcher, 'exit');
  process.kill(other.pids.server, 'SIGKILL');
  await otherEnded;
});
