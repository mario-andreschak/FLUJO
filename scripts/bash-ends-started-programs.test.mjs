// Starts real commands through the built bash server and checks, by process id, that ending a command
// ends every program it started. Build first: npm run build:mcp. The programs under test report their
// own process ids and leave by themselves when the test is over, so nothing here is ended by an id.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const server = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp-servers', 'bash', 'dist', 'index.js');
const onWindows = process.platform === 'win32';
const TIME_LIMIT_S = 20;
const sleep = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

const npmInBash = { shell: 'bash', command: 'npm run hold', programs: ['npm'] };
const bashIsGone = { shell: 'bash', command: 'node hold.cjs one & (node hold.cjs two &) & echo started', programs: ['one', 'two'] };
const powershellParentIsGone = {
  shell: 'powershell',
  command: "Start-Process -WindowStyle Hidden cmd -ArgumentList '/d /c start /b node hold.cjs one'; "
    + "Start-Process -NoNewWindow node -ArgumentList 'hold.cjs two'; Start-Sleep 120",
  programs: ['one', 'two'],
};
const cmdIsGone = {
  shell: 'cmd',
  command: 'start /b cmd /d /c start /b node hold.cjs one & start /b node hold.cjs two',
  programs: ['one', 'two'],
};
/** The command of each case, and the names its programs report under once they run. */
const everyCase = {
  'bash: npm and the node it runs': npmInBash,
  'bash: npm between other commands': { shell: 'bash', command: 'echo first; npm run hold; echo last', programs: ['npm'] },
  'bash: background programs': { shell: 'bash', command: 'node hold.cjs one & npm run hold & wait', programs: ['one', 'npm'] },
  'bash: background programs of a shell that is gone': bashIsGone,
  // /proc/<pid>/winpid is Git Bash's note of the Windows process id.
  'bash: a Unix program of a shell that is gone': {
    shell: 'bash',
    command: 'sleep 120 & sleep 1; (cat /proc/$!/winpid 2>/dev/null || echo $!) > pid-sleep.tmp; mv pid-sleep.tmp pid-sleep',
    programs: ['sleep'],
  },
  ...(!onWindows ? {
    // Reproduces #1846 deterministically: a background child closes stdio on SIGTERM before exiting.
    'bash: background program that closes output before leaving': {
      shell: 'bash',
      command: 'node -e "const fs=require(\'fs\');fs.writeFileSync(\'pid-late.tmp\',String(process.pid));fs.renameSync(\'pid-late.tmp\',\'pid-late\');process.on(\'SIGTERM\',()=>{try{fs.closeSync(1);fs.closeSync(2);}catch{}setTimeout(()=>process.exit(0),150);});setTimeout(()=>process.exit(0),180000);" & echo started',
      programs: ['late'],
    },
  } : {}),
  ...(onWindows ? {
    'PowerShell: npm': { shell: 'powershell', command: 'npm run hold', programs: ['npm'] },
    'PowerShell: a program whose parent is gone': powershellParentIsGone,
    'cmd: npm': { shell: 'cmd', command: 'npm run hold', programs: ['npm'] },
    'cmd: background programs of a shell that is gone': cmdIsGone,
  } : {}),
};
const timeLimitCases = {
  'bash: npm': npmInBash,
  'bash: the shell is gone': bashIsGone,
  ...(onWindows ? { 'PowerShell: the parent is gone': powershellParentIsGone, 'cmd: the shell is gone': cmdIsGone } : {}),
};

let sandbox;
let client;
const everyPid = [];

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function connect() {
  const connected = new Client({ name: 'bash-ending-test', version: '1.0.0' });
  await connected.connect(new StdioClientTransport({
    command: process.execPath,
    args: [server],
    env: { ...process.env, FLUJO_DATA_DIR: sandbox, FLUJO_BASH_ROOTS: sandbox },
    stderr: 'inherit',
  }));
  return connected;
}

async function call(name, args, { owner = 'test', signal, through = client } = {}) {
  const result = await through.callTool(
    { name, arguments: args, _meta: { flujo: { ownerScope: owner } } },
    undefined,
    { timeout: 120_000, signal },
  );
  return JSON.parse(result.content[0].text);
}

/** A folder per command, so commands that run side by side never share a report. */
async function project() {
  const folder = await fs.mkdtemp(path.join(sandbox, 'project-'));
  await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify({
    name: 'held', version: '1.0.0', private: true, scripts: { hold: 'node hold.cjs npm' },
  }));
  await fs.writeFile(path.join(folder, 'hold.cjs'), `
const { existsSync, renameSync, writeFileSync } = require('node:fs');
const report = 'pid-' + process.argv[2];
writeFileSync(report + '.tmp', String(process.pid));
renameSync(report + '.tmp', report);
setInterval(() => { if (existsSync('../test-is-over')) process.exit(); }, 250);
setTimeout(() => process.exit(), 180_000);
`);
  return folder;
}

async function started(folder, programs) {
  const deadline = Date.now() + 90_000;
  const pids = [];
  for (const program of programs) {
    let pid = 0;
    while (!pid) {
      pid = Number((await fs.readFile(path.join(folder, `pid-${program}`), 'utf8').catch(() => '')).trim());
      assert.ok(Date.now() < deadline, `"${program}" did not start`);
      if (!pid) await sleep(100);
    }
    assert.ok(isRunning(pid), `"${program}" (${pid}) should run before its command is ended`);
    pids.push(pid);
  }
  everyPid.push(...pids);
  return pids;
}

/** For the ways of stopping that answer before the programs are gone. */
async function gone(pids, limitMs = 60_000) {
  const deadline = Date.now() + limitMs;
  while (pids.some(isRunning)) {
    assert.ok(Date.now() < deadline, `still running: ${pids.filter(isRunning).join(', ')}`);
    await sleep(100);
  }
}

function assertKilled(ending, pids) {
  assert.equal(ending.killed, true, JSON.stringify(ending));
  assert.equal(ending.warning, undefined);
  assert.deepEqual(pids.filter(isRunning), [], 'the answer was "killed" while programs still ran');
}

before(async () => {
  sandbox = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-bash-ending-')));
  client = await connect();
});

after(async () => {
  await fs.writeFile(path.join(sandbox, 'test-is-over'), '');
  await client?.close();
  // Windows cannot remove a folder that a program still works in.
  await gone(everyPid, 10_000).catch(() => {});
  await fs.rm(sandbox, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

describe('every program a command started ends with it', { concurrency: 4 }, () => {
  for (const [name, { shell, command, programs }] of Object.entries(everyCase)) {
    it(`kill, ${name}`, async () => {
      const cwd = await project();
      const { sessionId } = await call('start', { command, cwd, shell });
      const pids = await started(cwd, programs);
      assertKilled(await call('kill', { sessionId }), pids);
    });
  }

  for (const [name, { shell, command, programs }] of Object.entries(timeLimitCases)) {
    it(`time limit, ${name}`, async () => {
      const cwd = await project();
      const running = call('run', { command, cwd, shell, timeout: TIME_LIMIT_S, yieldAfter: -1 });
      const pids = await started(cwd, programs);
      const result = await running;
      assert.equal(result.timedOut, true, JSON.stringify(result));
      assert.equal(result.killedProcessTree, true, JSON.stringify(result));
      await gone(pids);
    });
  }

  it('time limit of a command that went on in the background', async () => {
    const cwd = await project();
    const { sessionId } = await call('run', { command: 'npm run hold', cwd, shell: 'bash', timeout: TIME_LIMIT_S, yieldAfter: 1 });
    assert.ok(sessionId);
    await gone(await started(cwd, ['npm']));
  });

  it('a cancelled call', async () => {
    const cwd = await project();
    const controller = new AbortController();
    const running = call('run', { command: 'npm run hold', cwd, shell: 'bash', yieldAfter: -1 }, { signal: controller.signal });
    const pids = await started(cwd, ['npm']);
    controller.abort();
    await assert.rejects(running);
    await gone(pids);
  });

  it('a stopped chat ends its own commands, except detached ones', async () => {
    const start = async (owner, extra = {}) => {
      const cwd = await project();
      const { sessionId } = await call('start', { command: 'npm run hold', cwd, shell: 'bash', ...extra }, { owner });
      return { owner, sessionId, pids: await started(cwd, ['npm']) };
    };
    const [first, second, detached, otherChat] = await Promise.all([
      start('stopped'), start('stopped'), start('stopped', { detached: true }), start('other chat'),
    ]);
    const released = await call('release_owner', {}, { owner: 'stopped' });
    assert.deepEqual([...released.killedSessions].sort(), [first.sessionId, second.sessionId].sort());
    assert.deepEqual(released.retainedDetached, [detached.sessionId]);
    await gone([...first.pids, ...second.pids]);
    await sleep(1_000);
    for (const { owner, sessionId, pids } of [detached, otherChat]) {
      assert.ok(pids.every(isRunning), 'a detached command and another chat keep running');
      assertKilled(await call('kill', { sessionId }, { owner }), pids);
    }
  });

  it('what a finished command left running outlives its chat, unless it is killed', async () => {
    const owner = 'finished';
    const finish = async () => {
      const cwd = await project();
      const { sessionId } = await call('start', {
        command: 'node hold.cjs one > /dev/null 2>&1 & echo started', cwd, shell: 'bash',
      }, { owner });
      const pids = await started(cwd, ['one']);
      assert.equal((await call('wait', { sessionId, timeout: 60 }, { owner })).running, false);
      return { sessionId, pids };
    };
    const [killed, left] = await Promise.all([finish(), finish()]);
    if (onWindows) assertKilled(await call('kill', { sessionId: killed.sessionId }, { owner }), killed.pids);
    assert.deepEqual((await call('release_owner', {}, { owner })).killedSessions, []);
    await sleep(1_000);
    assert.ok(left.pids.every(isRunning));
  });

  it('a server that stops takes its commands along', async () => {
    const own = await connect();
    const cwd = await project();
    await call('start', { command: 'npm run hold', cwd, shell: 'bash', detached: true }, { through: own });
    const pids = await started(cwd, ['npm']);
    await own.close();
    await gone(pids);
  });
});
