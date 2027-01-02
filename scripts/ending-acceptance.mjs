#!/usr/bin/env node
// Ends a built FLUJO in every way a person or an accident does, each time while a chat runs a command that started a second
// program, and checks by process id that nothing goes on and that everything is there after the next start. A second FLUJO
// works beside it the whole time and has to be left alone. Its data folder is as deep as Windows allows FLUJO's folders to be,
// and at the end it does there what a person does every day.
// The rule behind it: docs/corrections/what-flujo-started-ends-with-flujo.md.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import JSZip from 'jszip';
import { endWindowsTree, listPrograms, windowsPrograms } from '../bin/process-tree.mjs';
import { terminalText } from '../bin/terminal-texts.mjs';
import { makeAcceptanceFolder } from './acceptance-folder.mjs';
import { createRequester, delay, hostEnvironment, hostLaunch, prepareHostSandbox, unusedPort, waitFor, waitForPortClosed } from './packaged-acceptance/targets.mjs';
import { removeFolder } from '../bin/remove-folder.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  app: { type: 'string', default: ROOT },
  form: { type: 'string', default: 'checkout' },
  only: { type: 'string' },
  keep: { type: 'boolean', default: false },
} });

const onWindows = process.platform === 'win32';
/** Windows gives a closed window five seconds. */
const GONE_AFTER_MS = 6_000;
const NOTHING_LEFT_AFTER_MS = 10_000;
const READY_MS = 240_000;
/** How long Windows PowerShell may take for one question. It is asked a second time when it says nothing. */
const POWERSHELL_MS = 60_000;
const KEY = 'ending-acceptance-stand-in-key';
const ANSWER = 'The answer of the stand-in AI.';

const isRunning = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
const readPid = async (file) => Number(await readFile(file, 'utf8').catch(() => 0));

/** Without the folders of AI programs: FLUJO looks what the ones on this computer offer, and one that is signed out opens its sign-in page. */
const SURROUNDINGS = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'path')),
  PATH: (onWindows ? [path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot] : ['/usr/bin', '/bin']).join(path.delimiter),
};

const askTwice = async (ask) => { try { return await ask(); } catch (error) { if (!error.killed) throw error; return ask(); } };

const programsByPid = async () => new Map((await (onWindows ? askTwice(() => windowsPrograms({ timeoutMs: POWERSHELL_MS })) : listPrograms()))
  .map((program) => [program.pid, program]));

/** The command of the chat, and what it starts. Both end by themselves when the check is over. */
const HOLD = `
const { existsSync, renameSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const [, , report, second] = process.argv;
writeFileSync(report + '.tmp', String(process.pid));
renameSync(report + '.tmp', report);
const again = [process.execPath, __filename, second];
if (second && process.platform === 'win32') spawn('cmd', ['/d', '/c', 'start', '/b', '', ...again], { stdio: 'ignore', windowsHide: true });
else if (second) spawn('sh', ['-c', '"$0" "$@" &', ...again], { stdio: 'ignore' });
const isOver = require('node:path').join(__dirname, 'check-is-over');
setInterval(() => { if (existsSync(isOver)) process.exit(); }, 500);
setTimeout(() => process.exit(), 45 * 60_000);
`;

/** An AI that asks for the command the user names, and writes down everything it is asked. */
async function startAi() {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const said = body.messages.map((message) => typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''));
    const command = said.map((text) => /^Run: (.+)$/m.exec(text)?.[1]).findLast(Boolean);
    const tool = body.tools?.find(({ function: { name } }) => /run$/.test(name));
    const isAsked = body.messages.at(-1)?.role === 'user' && command && tool;
    requests.push({ command, results: body.messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content)) });
    const info = { id: `answer-${requests.length}`, model: body.model, created: Math.floor(Date.now() / 1000) };
    const message = isAsked
      ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: `call-${requests.length}`, type: 'function', function: { name: tool.function.name, arguments: JSON.stringify({ command, timeout: -1, yieldAfter: -1 }) } }] }
      : { role: 'assistant', content: ANSWER };
    const finish_reason = isAsked ? 'tool_calls' : 'stop';
    const usage = { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 };
    if (!body.stream) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ...info, object: 'chat.completion', usage, choices: [{ index: 0, message, finish_reason }] }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const choice of [{ delta: message, finish_reason: null }, { delta: {}, finish_reason }]) {
      response.write(`data: ${JSON.stringify({ ...info, object: 'chat.completion.chunk', usage, choices: [{ index: 0, ...choice }] })}\n\n`);
    }
    response.end('data: [DONE]\n\n');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    of: (command) => requests.filter((request) => request.command === command),
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

const post = (value, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

const node = (id, type, properties = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { type, label: type, properties } });
const edge = (source, target, edgeType = 'standard') => ({
  id: `${source}->${target}`, source, target, sourceHandle: `${source}-bottom`, targetHandle: `${target}-top`, type: 'custom', data: { edgeType },
});
const AGENT = {
  id: 'ending', name: 'ending',
  nodes: [
    node('start', 'start'),
    node('process', 'process', { boundModel: 'stand-in', promptTemplate: 'Reply to the user.', inputMode: 'full-history', allowQuestion: false }),
    node('finish', 'finish'),
    node('mcp', 'mcp', { boundServer: 'bash', enabledTools: ['run'] }),
  ],
  edges: [edge('start', 'process'), edge('process', 'finish'), edge('process', 'mcp', 'mcp')],
};

const CONSOLE_API = `
$env:PSModulePath = "$PSHOME\\Modules"
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Flujo -Name Console -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint pid);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool ignore);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool GenerateConsoleCtrlEvent(uint kind, uint group);
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
[DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr window, uint message, IntPtr one, IntPtr two);
'@
`;

/** What a person does to the window of a program. A program that is ending gives its window back first (6), then it is gone (87). */
const inConsole = (pid, action) => `${CONSOLE_API}
$action = '${action}'
[void][Flujo.Console]::FreeConsole()
if (-not [Flujo.Console]::AttachConsole(${pid})) {
  $why = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if ($why -in 6, 87) { exit 0 }
  throw "No console: $why"
}
[void][Flujo.Console]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
$window = [Flujo.Console]::GetConsoleWindow()
if ($action -eq 'close') {
  [void][Flujo.Console]::FreeConsole()
  $sent = [Flujo.Console]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
  $why = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
} else {
  $sent = [Flujo.Console]::GenerateConsoleCtrlEvent(0, 0)
  $why = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  Start-Sleep -Milliseconds 300
  [void][Flujo.Console]::FreeConsole()
}
if (-not $sent) { throw "Windows refused $action with $why." }
`;

const powershell = (script, options) => askTwice(() => promisify(execFile)(
  path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  { windowsHide: true, timeout: POWERSHELL_MS, ...options },
));
const inWindow = (pid, action) => powershell(inConsole(pid, action));

/** Starts a program as a person does: in a window of its own on Windows, in a process group of its own elsewhere. */
function inOwnTerminal({ file, args, cwd, env, log }) {
  if (onWindows) {
    const command = [file, ...args].map((part) => `"${part}"`).join(' ');
    const window = `/d /s /c "start "FLUJO" /min cmd.exe /d /s /c "${command} >> "${log}" 2>&1""`;
    // Programs inherit it when Ctrl+C is switched off, as it is for everything that runs without a terminal.
    void powershell(`${CONSOLE_API}[void][Flujo.Console]::SetConsoleCtrlHandler([IntPtr]::Zero, $false)
[void][Diagnostics.Process]::Start([Diagnostics.ProcessStartInfo]@{ FileName = 'cmd.exe'; Arguments = '${window.replaceAll("'", "''")}'; UseShellExecute = $false; CreateNoWindow = $true })`, { cwd, env });
    return undefined;
  }
  const output = openSync(log, 'a');
  const child = spawn(file, args, { cwd, env, detached: true, stdio: ['ignore', output, output] });
  closeSync(output);
  return child.pid;
}

const DEEP = 220;
function deepFolder(folder) {
  const room = DEEP - folder.length - 1;
  return room > 100 ? deepFolder(path.join(folder, 'Ein Ordner für alles '.repeat(3).trim())) : path.join(folder, 'x'.repeat(room));
}

/** One FLUJO with a data folder of its own. */
class Flujo {
  constructor(folder, name, ai, placeOfData = (sandbox) => path.join(sandbox, 'data')) {
    const sandbox = path.join(folder, name);
    Object.assign(this, { sandbox, dataDir: placeOfData(sandbox), name, ai, turn: 0, chats: 0, open: [] });
  }

  async prepare() {
    await prepareHostSandbox(this.sandbox);
    this.roots = path.join(this.sandbox, 'roots');
    this.hold = path.join(this.roots, 'hold.cjs');
    await writeFile(this.hold, HOLD);
    this.port = await unusedPort();
    this.request = createRequester(`http://127.0.0.1:${this.port}`);
    this.env = hostEnvironment({ sandbox: this.sandbox, dataDir: this.dataDir, sandboxPort: await unusedPort(), node: process.execPath, inherited: SURROUNDINGS });
  }

  async ask(route, options) {
    const { status, bytes } = await this.request(route, options);
    assert.ok(status < 300, `${options?.method ?? 'GET'} ${route} answered ${status}: ${bytes.toString('utf8').slice(0, 300)}`);
    return bytes.length ? JSON.parse(bytes) : undefined;
  }

  async start() {
    this.turn += 1;
    this.log = path.join(this.sandbox, 'logs', `${this.turn}.log`);
    const { file, args } = hostLaunch({ form: values.form, appRoot: path.resolve(values.app), port: this.port });
    this.group = inOwnTerminal({ file, args, cwd: path.resolve(values.app), env: this.env, log: this.log });
    await this.answers();
    if (this.turn === 1) {
      await this.ask('/api/model', post({ id: 'stand-in', name: 'stand-in', provider: 'openai', adapter: 'openai', ApiKey: KEY, baseUrl: this.ai.url }));
      await this.ask('/api/flow', post(AGENT));
    }
  }

  async answers() {
    await waitFor(async () => (await this.request('/api/init', { timeoutMs: READY_MS }).catch(() => ({}))).status === 200, { deadlineMs: READY_MS, message: `${this.name} did not start.` })
      .catch(async (error) => { throw new Error(`${error.message}\n${await readFile(this.log, 'utf8')}`); });
    await this.findPrograms();
  }

  /**
   * The server that answers, the launcher that started it, and the keeper that started that one. Each launcher that was
   * killed leaves its record behind, and Windows soon gives the number in it to another program.
   */
  async findPrograms() {
    const { instanceId } = await this.ask(`/api/cloud/instance?nonce=${randomBytes(32).toString('hex')}`);
    const record = path.join(this.env.FLUJO_LOCAL_INSTANCE_DIR, `${instanceId}.json`);
    await waitFor(() => existsSync(record), { deadlineMs: READY_MS, message: `${this.name} has no record.` });
    const { pid: server } = JSON.parse(await readFile(record, 'utf8'));
    this.listed = await programsByPid();
    this.programs = { server, launcher: this.listed.get(server).parent };
    const above = this.listed.get(this.programs.launcher).parent;
    if (onWindows ? this.listed.get(above)?.name === 'node.exe' : this.programs.launcher !== this.group) this.programs.keeper = above;
  }

  /** A chat whose AI runs a command that starts a second program, and an entry in the list of what happened. */
  async work() {
    this.chats += 1;
    const [command, second] = ['command', 'second'].map((name) => path.join(this.roots, `${name}-${this.chats}`));
    this.command = [process.execPath, this.hold, command, second].map((part) => `"${part.replaceAll('\\', '/')}"`).join(' ');
    if (onWindows) this.command = `& ${this.command}`;
    this.chat = `ending-${this.name}-${this.chats}`;
    const chat = this.request.open('/v1/chat/completions', {
      ...post({ model: `flow-${AGENT.name}`, messages: [{ role: 'user', content: `Run: ${this.command}` }], stream: true, metadata: { flujo: 'true', conversationId: this.chat } }),
      timeoutMs: 60 * 60_000,
    });
    this.open.push(chat);
    void chat.response.then(async (response) => { for await (const chunk of response.body) void chunk; }).catch(() => {});
    await waitFor(async () => Boolean(this.programs.second = await readPid(second)), { deadlineMs: READY_MS, message: `The command of the chat did not start. ${JSON.stringify(this.ai.of(this.command))}` });
    this.programs.command = await readPid(command);
    this.listed = await programsByPid();
    this.label = `${this.name} ${this.chats}`;
    const rename = post({ name: this.label }, 'PATCH');
    await this.ask('/api/fleet/this', { ...rename, headers: { ...rename.headers, 'x-flujo-owner-action': '1' } });
  }

  /** Chats, an agent with a memory, and a backup that is brought back. */
  async everydayWork() {
    const answerOf = async (metadata) => (await this.ask('/v1/chat/completions', {
      ...post({ model: `flow-${AGENT.name}`, messages: [{ role: 'user', content: 'Hello' }], stream: false, metadata: { flujo: 'true', ...metadata } }), timeoutMs: READY_MS,
    })).choices[0].message.content;
    assert.equal(await answerOf({ conversationId: 'everyday' }), ANSWER);

    const role = await this.ask('/v1/roles', post({ name: 'Reader', prompt: 'You read books aloud.' }));
    const { persona } = await this.ask('/v1/personas', post({ name: 'Mia', mission: 'Reads books aloud.', roleVersionId: role.currentVersionId, idempotencyKey: 'ending-mia' }));
    await this.ask(`/v1/personas/${persona.id}/memories`, post({
      id: 'memory_ending', kind: 'semantic', scope: 'persona', content: 'Ann likes short books.', confidence: 1, importance: 0.5, status: 'active',
      trust: 'explicit_user', sourceRefs: [{ kind: 'user_statement', id: 'ending', observedAt: Date.now() }],
    }));
    assert.equal(await answerOf({ personaId: persona.id }), ANSWER);

    const selections = JSON.stringify(['flows', 'chatHistory']);
    const backup = await this.request('/api/backup', { ...post({ selections: JSON.parse(selections) }), timeoutMs: READY_MS });
    assert.equal(backup.status, 200, 'The backup could not be made.');
    const kept = Object.keys((await JSZip.loadAsync(backup.bytes)).files);
    assert.ok(kept.some((file) => file.includes('everyday')), `The backup has no chat: ${kept.join(', ')}`);
    await this.ask('/v1/chat/conversations/everyday', { method: 'DELETE' });
    const form = new FormData();
    form.set('file', new Blob([backup.bytes]), 'backup.zip');
    form.set('selections', selections);
    await this.ask('/api/restore', { method: 'POST', body: form, timeoutMs: READY_MS });
    assert.ok(JSON.stringify((await this.ask('/v1/chat/conversations/everyday')).messages).includes(ANSWER), 'The chat is not back.');
  }

  /** At the end of the check. Says whether Ctrl+C was enough. */
  async close() {
    for (const chat of this.open) chat.abort();
    if (this.roots) await writeFile(path.join(this.roots, 'check-is-over'), '');
    if (!this.programs) return true;
    if (this.running().includes('server')) await CTRL_C(this);
    if (await waitForPortClosed(this.port, 30_000)) return true;
    for (const name of this.running()) await (onWindows ? endWindowsTree(this.programs[name]) : process.kill(this.programs[name], 'SIGKILL'));
    return false;
  }

  running(programs = this.programs) {
    return Object.keys(programs).filter((name) => isRunning(programs[name]));
  }

  /** Like `running`, and never mistakes a new program that got the number of an old one, as Windows gives it out at once. */
  async left(programs = this.programs, listed = this.listed) {
    if (!this.running(programs).length) return [];
    const now = await programsByPid();
    return Object.keys(programs).filter((name) => now.get(programs[name])?.started === listed.get(programs[name]).started);
  }

  /** Both are there after the next start: the chat with its command, and the last line of what happened. */
  async remembers({ chat, label }) {
    const saved = await this.ask(`/v1/chat/conversations/${chat}`);
    assert.ok(JSON.stringify(saved.messages).includes(path.basename(this.hold)), 'The chat lost its message.');
    const happened = this.request.open('/api/fleet/events?after=none', { timeoutMs: 30_000 });
    const lines = (await happened.response).body.pipeThrough(new TextDecoderStream());
    let text = '';
    for await (const part of lines) if ((text += part).includes(label)) break;
    happened.abort();
    assert.ok(text.includes(label), `What happened does not say "${label}".`);
  }
}

/** A second Ctrl+C right after the first finds a quick FLUJO closed already. */
const ifStillThere = async (press) => { try { await press(); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
const kill = (name) => async (flujo) => { process.kill(flujo.programs[name], 'SIGKILL'); };
const CLOSE_WINDOW = (flujo) => onWindows ? inWindow(flujo.programs.server, 'close') : process.kill(-flujo.group, 'SIGHUP');
const STAND_STILL = ({ programs: { server } }) => onWindows ? powershell(`
$env:PSModulePath = "$PSHOME\\Modules"
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Flujo -Name Halt -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process);'
if ([Flujo.Halt]::NtSuspendProcess((Get-Process -Id ${server}).Handle)) { throw 'Windows did not halt it.' }`) : process.kill(server, 'SIGSTOP');
const CTRL_C = (flujo) => onWindows ? inWindow(flujo.programs.server, 'ctrl-c') : process.kill(-flujo.group, 'SIGINT');

/** `saves`: FLUJO gets the time to save what is not saved yet. `isBackByItself`: what started the server stays and starts another one. */
const ENDINGS = [
  { name: 'Ctrl+C', end: CTRL_C, withinMs: 30_000, saves: true, says: true },
  { name: 'Ctrl+C twice', end: async (flujo) => { await CTRL_C(flujo); await delay(200); await ifStillThere(() => CTRL_C(flujo)); }, withinMs: 30_000, saves: true, says: true },
  { name: 'window closed', end: CLOSE_WINDOW, withinMs: onWindows ? GONE_AFTER_MS : 30_000, saves: true },
  { name: 'Ctrl+C and then window closed', end: async (flujo) => { await CTRL_C(flujo); await CLOSE_WINDOW(flujo); }, withinMs: onWindows ? GONE_AFTER_MS : 30_000, saves: true },
  { name: 'server killed', end: kill('server'), withinMs: NOTHING_LEFT_AFTER_MS },
  { name: 'launcher killed', end: kill('launcher'), withinMs: NOTHING_LEFT_AFTER_MS },
  { name: 'keeper killed', end: kill('keeper'), withinMs: NOTHING_LEFT_AFTER_MS, needs: 'keeper' },
  { name: 'all of it killed at once', end: (flujo) => { for (const name of ['keeper', 'launcher', 'server']) if (flujo.programs[name]) process.kill(flujo.programs[name], 'SIGKILL'); }, withinMs: NOTHING_LEFT_AFTER_MS },
  { name: 'server stands still', end: STAND_STILL, withinMs: 4 * 60_000, isBackByItself: true },
];

async function main() {
  const folder = await makeAcceptanceFolder('flujo-ending-');
  const ai = await startAi();
  const [flujo, neighbour] = [new Flujo(folder, 'ended', ai), new Flujo(folder, 'neighbour', ai, deepFolder)];
  const flujos = [flujo, neighbour];
  const failures = [];
  try {
    for (const one of flujos) { await one.prepare(); await one.start(); }
    const endings = ENDINGS.filter(({ name, needs }) => (!values.only || values.only.split(',').includes(name)) && (!needs || flujo.programs[needs]));
    for (const { name, end, withinMs, saves, says, isBackByItself } of endings) {
      try {
        for (const one of flujos) await one.work();
        const { server, command, second } = flujo.programs;
        const programs = isBackByItself ? { server, command, second } : { ...flujo.programs };
        const before = { chat: flujo.chat, label: flujo.label, command: flujo.command, asked: ai.of(flujo.command).length, programs, listed: flujo.listed, log: flujo.log };
        // What is saved by itself every few seconds is on the disk before an end that leaves no time.
        if (!saves) await delay(3_000);
        await end(flujo);
        const began = Date.now();
        while (flujo.running(programs).length && Date.now() - began < withinMs) await delay(100);
        const left = await flujo.left(programs);
        const seconds = ((Date.now() - began) / 1_000).toFixed(1);
        // Counted before the next start: there the chat goes on by itself and asks its AI again.
        const asked = ai.of(before.command).length;
        await (isBackByItself ? flujo.answers() : flujo.start());
        assert.deepEqual(await flujo.left(before.programs, before.listed), [], 'These go on even after the next start.');
        assert.equal(asked, before.asked, 'The AI was asked once more while FLUJO closed.');
        await flujo.remembers(before);
        await waitFor(async () => ai.of(before.command).slice(asked).some(({ results }) => results.length > 0), { deadlineMs: READY_MS, message: 'The chat does not go on after the next start.' });
        const terminal = await readFile(before.log, 'utf8');
        if (says) assert.ok(terminal.indexOf(terminalText('closing')) < terminal.indexOf(terminalText('closed')) && terminal.includes(terminalText('closing')), `The terminal says: ${terminal}`);
        if (isBackByItself) assert.ok(terminal.includes(terminalText('stoodStill')), `The terminal says: ${terminal}`);
        // A call that takes minutes goes back to its AI, and this AI then ends the chat with its command.
        const worksOn = ({ server, launcher, ...work }) => ({ server, launcher, ...(!isBackByItself && work) });
        assert.deepEqual(neighbour.running(worksOn(neighbour.programs)), Object.keys(worksOn(neighbour.programs)), 'The other FLUJO has to work on.');
        if (saves || isBackByItself || left.some((program) => !['command', 'second'].includes(program))) assert.deepEqual(left, [], `These went on for more than ${withinMs / 1_000} s.`);
        console.log(`ok - ${name}: ${left.length ? `${left.join(' and ')} ended with the next start` : `nothing left after ${seconds} s`}`);
      } catch (error) {
        failures.push(name);
        console.error(`not ok - ${name}: ${error.message}\n${await readFile(flujo.log, 'utf8').catch(() => '')}`);
        if (!flujo.running().includes('server')) await flujo.start();
      }
    }
    if (!values.only) {
      await neighbour.everydayWork();
      console.log(`ok - a data folder with ${neighbour.dataDir.length} characters`);
    }
    const port = flujo.port;
    await CTRL_C(flujo);
    assert.ok(await waitForPortClosed(port, 30_000), `The port is still in use after FLUJO ended. The terminal says: ${await readFile(flujo.log, 'utf8')}`);
    console.log('--- What the terminal said from the first start to the end ---');
    console.log(await readFile(path.join(flujo.sandbox, 'logs', '1.log'), 'utf8'));
  } finally {
    for (const one of flujos) {
      console.log(`--- Closing ${one.name} ---`);
      if (!await one.close()) failures.push(`${one.name} at the end`);
    }
    ai.close();
    if (values.keep) console.log(`Kept: ${folder}`);
    else {
      console.log(`--- Removing ${folder} ---`);
      await removeFolder(folder).catch((error) => console.log(`It stays: ${error.message}`));
    }
  }
  if (failures.length) throw new Error(`Failed: ${failures.join(', ')}`);
}

await main();
