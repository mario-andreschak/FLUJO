import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  FOLDER_UNKNOWN, HOST_INSTANCE_VARIABLES, dataFolderVerdict, defaultDriveHome, evidencePath, instanceEnv, isAlive, servesFromDataDir, isOwnedDataDir, launchMode, main, nextArgs, parseArgs, parseViewport, routeUrl, runStep, save, settle, startupProblem, stateFileFor, stopPlan, validateSteps, waitForExit,
} from './flujo-drive.mjs';
import {
  MEMORY_SHARE, buildFreshness, buildInProgress, distDir, fileStat, inputFingerprint, memoryReport, parseCimProcesses, parsePs, processTreeBytes, recordBuild, withBuildLock,
} from './flujo-drive-instance.mjs';
import { claimDataDir, writeNote } from './flujo-drive-seed.mjs';

const SCRIPT = fileURLToPath(new URL('./flujo-drive.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('arguments split into command, positional values and options', () => {
  assert.deepEqual(parseArgs(['click', '/flows', '--role', 'button', '--name', 'New agent', '--full', '--viewport=360x800']), {
    command: 'click',
    positional: ['/flows'],
    options: { role: 'button', name: 'New agent', full: true, viewport: '360x800' },
  });
});

test('a start that keeps running out of memory is reported instead of waited on', () => {
  const restart = '⚠ Server is approaching the used memory threshold, restarting...\n';
  assert.equal(startupProblem(''), undefined);
  assert.equal(startupProblem(`✓ Ready in 2.2s\n${restart}✓ Ready in 2.9s\n`), undefined, 'one restart can still finish');
  assert.match(startupProblem(`${restart}${restart}${restart}`), /ran out of memory while compiling and restarted 3 times.*NODE_OPTIONS/);
});

test('viewports and routes are checked before a browser starts', () => {
  assert.deepEqual(parseViewport('360x800'), { width: 360, height: 800 });
  assert.throws(() => parseViewport('wide'), /1280x720/);
  assert.equal(routeUrl('http://127.0.0.1:4317/', '/roles/new'), 'http://127.0.0.1:4317/roles/new');
  assert.equal(routeUrl('http://127.0.0.1:4317/', 'chat'), 'http://127.0.0.1:4317/chat');
  assert.throws(() => routeUrl('http://127.0.0.1:4317/', 'https://example.com/'), /Pass a route/);
  assert.throws(() => routeUrl('http://127.0.0.1:4317/', 'C:/Program Files/Git/flows'), /Git Bash rewrites/);
});

test('relative evidence paths land in the evidence folder outside the repository', () => {
  assert.equal(evidencePath('flows/after.png', '/tmp/evidence'), path.join('/tmp/evidence', 'flows/after.png'));
  const absolute = path.resolve('/elsewhere/after.png');
  assert.equal(evidencePath(absolute, '/tmp/evidence'), absolute);
});

test('strict captures keep the viewport and fail when loading never settles', async () => {
  const screenshots = [];
  const pageForShot = { screenshot: async (options) => { screenshots.push(options); } };
  await save(pageForShot, 'shot', path.join(os.tmpdir(), 'flujo-drive-viewport.png'), () => {}, { fullPage: false });
  assert.equal(screenshots[0].fullPage, false);

  let wait = 0;
  const loadingPage = {
    waitForLoadState: async () => {},
    waitForFunction: async () => { if (++wait === 2) throw new Error('timeout'); },
    locator: () => ({ count: async () => 0 }),
  };
  await assert.rejects(settle(loadingPage, () => {}, { failOnLoading: true }), /loading spinner/);

  let plainWait = 0;
  const loadingTextPage = {
    waitForLoadState: async () => {},
    waitForFunction: async () => { if (++plainWait === 3) throw new Error('timeout'); },
    locator: () => ({ count: async () => 0 }),
  };
  await assert.rejects(settle(loadingTextPage, () => {}, { failOnLoading: true }), /loading text/);
});

test('steps files are validated with a message that names the step', () => {
  assert.doesNotThrow(() => validateSteps([{ do: 'goto', route: '/flows' }, { do: 'click', role: 'button', name: 'Save' }, { do: 'shot', out: 'a.png' }]));
  assert.throws(() => validateSteps([]), /non-empty/);
  assert.throws(() => validateSteps([{ do: 'hover' }]), /step 1: "do" must be one of/);
  assert.throws(() => validateSteps([{ do: 'goto', route: '/' }, { do: 'fill', label: 'Name' }]), /step 2 \(fill\) needs "value"/);
  assert.doesNotThrow(() => validateSteps([{ do: 'drop-file', role: 'heading', name: 'MCP servers', file: 'a.mcpb' }]));
  assert.doesNotThrow(() => validateSteps([{ do: 'click', role: 'button', name: 'Send message', settle: false }]));
  assert.throws(() => validateSteps([{ do: 'click', role: 'button', name: 'Send', settle: true }]), /only click and press take "settle", and only as false/);
  assert.throws(() => validateSteps([{ do: 'shot', out: 'a.png', settle: false }]), /step 1 \(shot\): only click and press take "settle"/);
  assert.throws(() => validateSteps([{ do: 'choose-file', role: 'menuitem', name: 'MCP bundle' }]), /step 1 \(choose-file\) needs "file"/);
  assert.doesNotThrow(() => validateSteps([{ do: 'expect-no-text', text: 'Reading…' }]));
  assert.throws(() => validateSteps([{ do: 'expect-no-text' }]), /step 1 \(expect-no-text\) needs "text"/);
});

test('steps can pick a dropdown option, set a checkbox, check a state and act inside one named part of the page', () => {
  assert.doesNotThrow(() => validateSteps([
    { do: 'select', label: 'Switch to', option: 'filesystem', within: { role: 'group', name: 'FLUJO: Agent with 1 step that uses this app' } },
    { do: 'check', role: 'switch', name: 'Exclude system prompt' },
    { do: 'uncheck', role: 'checkbox', name: 'FLUJO tools' },
    { do: 'expect-state', role: 'button', name: 'Delete app', state: 'disabled' },
    { do: 'expect-state', role: 'textbox', name: 'Notes folder', state: 'filled' },
    { do: 'fill', label: 'Description', value: '' },
    { do: 'click', role: 'button', name: 'More for Morning news', within: { role: 'main' } },
  ]));
  assert.throws(() => validateSteps([{ do: 'select', label: 'Switch to' }]), /step 1 \(select\) needs "option"/);
  assert.throws(() => validateSteps([{ do: 'expect-state', role: 'button', name: 'Go', state: 'pressed' }]), /"state" must be one of checked, unchecked, disabled, enabled, filled, empty/);
  assert.throws(() => validateSteps([{ do: 'click', role: 'button', name: 'Go', within: { role: 'dialog' } }]), /"within" needs a "role" and a "name"/);
});

test('commands with missing options fail before launching a browser', async () => {
  await assert.rejects(main(['shot', '/flows'], () => {}), /--out/);
  await assert.rejects(main(['click', '/flows', '--role', 'button'], () => {}), /--role and --name/);
  const lines = [];
  assert.equal(await main([], (line) => lines.push(line)), 0);
  assert.match(lines.join('\n'), /Usage: node scripts\/flujo-drive\.mjs/);
});

test('the state and evidence folder is private to the user, never the shared temp folder', () => {
  assert.equal(defaultDriveHome({}, 'linux', '/home/ana'), path.join('/home/ana', '.cache', 'flujo-drive'));
  assert.equal(defaultDriveHome({ XDG_CACHE_HOME: '/srv/cache' }, 'linux', '/home/ana'), path.join('/srv/cache', 'flujo-drive'));
  const local = path.join('/Users', 'ana', 'AppData', 'Local');
  assert.equal(defaultDriveHome({ LOCALAPPDATA: local }, 'win32', path.join('/Users', 'ana')), path.join(local, 'flujo-drive'));
  assert.equal(defaultDriveHome({ FLUJO_DRIVE_HOME: '/custom/drive' }, 'linux', '/home/ana'), path.resolve('/custom/drive'));
});

test('only a data folder this tool created in the temp folder counts as its own', () => {
  const temp = os.tmpdir();
  const created = mkdtempSync(path.join(temp, 'flujo-drive-data-'));
  try {
    assert.equal(isOwnedDataDir(created, temp), true);
    assert.equal(isOwnedDataDir(temp, temp), false);
    assert.equal(isOwnedDataDir(os.homedir(), temp), false);
    assert.equal(isOwnedDataDir(path.join(created, 'nested'), temp), false);
    assert.equal(isOwnedDataDir(path.join(created, '..', 'important'), temp), false);
    assert.equal(isOwnedDataDir('flujo-drive-data-abc123', temp), false);
    assert.equal(isOwnedDataDir(undefined, temp), false);
  } finally {
    rmSync(created, { recursive: true, force: true });
  }
});

test('stop ignores a process id that would signal more than one process', () => {
  assert.deepEqual(stopPlan({ pid: 0, ownsDataDir: true, dataDir: os.homedir() }), { pid: undefined, dataDir: undefined });
  assert.deepEqual(stopPlan({ pid: -5 }), { pid: undefined, dataDir: undefined });
  assert.deepEqual(stopPlan({ pid: '42' }), { pid: undefined, dataDir: undefined });
  assert.equal(stopPlan({ pid: 42 }).pid, 42);
});

test('stop waits until the instance is gone before its data folder is removed, killing one that does not end', async () => {
  let checks = 0;
  const killed = [];
  let clock = 0;
  const timing = { now: () => clock, pause: async (ms) => { clock += ms; } };
  const kill = (pid, signal) => killed.push([pid, signal]);
  await waitForExit(42, { alive: () => ++checks < 4, kill, graceMs: 10_000, ...timing });
  assert.equal(checks, 4);
  assert.deepEqual(killed, []);
  checks = 0;
  await waitForExit(43, { alive: () => !killed.length || ++checks < 3, kill, graceMs: 1_000, ...timing });
  assert.deepEqual(killed, [[43, 'SIGKILL']]);
});

test('stop never deletes a folder it did not create, whatever the state file says', () => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'flujo-drive-test-'));
  try {
    const home = path.join(sandbox, 'home');
    const precious = path.join(sandbox, 'precious');
    mkdirSync(home);
    mkdirSync(precious);
    writeFileSync(path.join(precious, 'keep.txt'), 'keep');
    const finished = spawnSync(process.execPath, ['-e', '']);
    writeFileSync(stateFileFor(ROOT, home), JSON.stringify({ pid: finished.pid, dataDir: precious, ownsDataDir: true }));
    const result = spawnSync(process.execPath, [SCRIPT, 'stop'], {
      env: { ...process.env, FLUJO_DRIVE_HOME: home },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(path.join(precious, 'keep.txt')), true);
    assert.match(result.stdout, /precious is not a data folder this tool created.*left in place/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('each checkout keeps its own state file', () => {
  const home = path.join('/home', 'ana', '.cache', 'flujo-drive');
  const one = stateFileFor('/work/flujo', home, 'linux');
  assert.equal(path.dirname(one), home);
  assert.equal(stateFileFor('/work/flujo/', home, 'linux'), one);
  assert.notEqual(stateFileFor('/work/flujo-worktree', home, 'linux'), one);
  assert.equal(stateFileFor('C:\\Work\\FLUJO', home, 'win32'), stateFileFor('c:\\work\\flujo', home, 'win32'));
});

test('stop in one checkout leaves an instance started from another checkout alone', () => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'flujo-drive-test-'));
  try {
    const home = path.join(sandbox, 'home');
    const theirs = path.join(sandbox, 'flujo-drive-data-abc123');
    mkdirSync(home);
    mkdirSync(theirs);
    const shared = path.join(home, 'instance.json');
    const finished = spawnSync(process.execPath, ['-e', '']);
    writeFileSync(shared, JSON.stringify({ pid: finished.pid, dataDir: theirs, ownsDataDir: true, root: path.join(sandbox, 'other-checkout') }));
    const result = spawnSync(process.execPath, [SCRIPT, 'stop'], { env: { ...process.env, FLUJO_DRIVE_HOME: home }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Nothing to stop/);
    assert.equal(existsSync(shared), true);
    assert.equal(existsSync(theirs), true);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('seed closes the running FLUJO only when it can fill the folder, and says so when filling fails after that', async (t) => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'flujo-drive-test-'));
  const flujo = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', windowsHide: true });
  t.after(() => { flujo.kill(); rmSync(sandbox, { recursive: true, force: true }); });
  const home = path.join(sandbox, 'home');
  const dataDir = path.join(sandbox, 'data');
  const fullDisk = path.join(sandbox, 'full-disk.cjs').replaceAll('\\', '/');
  writeFileSync(fullDisk, "if (process.argv[1]?.endsWith('seed-folder.cjs')) throw new Error('The disk is full.');");
  const seed = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, 'seed', ...args], { env: { ...process.env, FLUJO_DRIVE_HOME: home, NODE_OPTIONS: `--require "${fullDisk}"` }, windowsHide: true },
      (error, stdout, stderr) => resolve({ code: error?.code, stderr }));
  });
  const runsFor = (root) => {
    rmSync(home, { recursive: true, force: true });
    mkdirSync(home);
    writeFileSync(stateFileFor(root, home), JSON.stringify({ pid: flujo.pid, baseUrl: 'http://127.0.0.1:1/', dataDir, root }));
  };
  runsFor(ROOT);

  claimDataDir(dataDir);
  writeNote(dataDir, { seeded: { size: 'little', seed: 1 } });
  const refused = await seed();
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /seeded before \(little, number 1\)/);
  assert.equal(isAlive(flujo.pid), true);

  writeNote(dataDir);
  runsFor(path.join(sandbox, 'other-checkout'));
  const elsewhere = await seed('--data-dir', dataDir);
  assert.match(elsewhere.stderr, /started from .*other-checkout, is running on/);
  assert.equal(isAlive(flujo.pid), true);

  runsFor(ROOT);
  const broken = await seed();
  assert.equal(broken.code, 1);
  assert.match(broken.stderr, /The disk is full[^]*FLUJO was closed for this and is not running now/);
  assert.equal(isAlive(flujo.pid), false);
});

test('launch runs dev mode unless --mode start asks for the production build (#1562)', () => {
  assert.equal(launchMode({}), 'dev');
  assert.equal(launchMode({ mode: 'start' }), 'start');
  assert.throws(() => launchMode({ mode: 'prod' }), /--mode must be dev or start/);
  assert.deepEqual(nextArgs('dev', 5000), ['dev', '--webpack', '-p', '5000', '-H', '127.0.0.1']);
  assert.deepEqual(nextArgs('start', 5000), ['start', '-p', '5000', '-H', '127.0.0.1']);
});

test('a throwaway FLUJO runs Antigravity on stand-ins unless --real-agy asks for the real agy', () => {
  const quiet = [];
  const env = instanceEnv({ NODE_OPTIONS: '--max-old-space-size=8192', KEEP: 'yes' }, { dataDir: 'data', port: 5000 }, line => quiet.push(line));
  assert.equal(env.FLUJO_DATA_DIR, 'data');
  assert.equal(env.FLUJO_PORT, '5000');
  assert.equal(env.KEEP, 'yes');
  assert.match(env.NODE_OPTIONS, /^--max-old-space-size=8192 --require "[^"]+\/scripts\/agy-standin-preload\.cjs"$/);
  assert.deepEqual(quiet, []);
  const loaded = spawnSync(process.execPath, ['-e', 'console.log(require("node:child_process").spawn.name)'], {
    encoding: 'utf8', timeout: 20_000, env: { ...process.env, ...instanceEnv({}, { dataDir: 'data', port: 5000 }), FLUJO_STANDIN_AGY: '' },
  });
  assert.equal(loaded.stdout.trim(), 'spawnWithStandIns');
  const warned = [];
  const real = instanceEnv({ NODE_OPTIONS: '--max-old-space-size=8192' }, { dataDir: 'data', port: 5000, realAgy: true }, line => warned.push(line));
  assert.equal(real.NODE_OPTIONS, '--max-old-space-size=8192');
  assert.match(warned.join(' '), /--real-agy starts the agy on this computer/);
});

test('a throwaway FLUJO finds no sign-in of the person unless --my-sign-ins asks for them', () => {
  const persons = {
    HOME: '/home/sara', USERPROFILE: '/home/sara', CODEX_HOME: '/home/sara/codex', CLAUDE_CONFIG_DIR: '/home/sara/claude',
    CLAUDE_CODE_OAUTH_TOKEN: 'hers', ANTHROPIC_API_KEY: 'hers', OPENAI_API_KEY: 'hers', CODEX_API_KEY: 'hers', PATH: '/bin', KEEP: 'yes',
  };
  const dataDir = path.resolve('data');
  const quiet = [];
  const env = instanceEnv(persons, { dataDir, port: 5000 }, line => quiet.push(line));
  assert.deepEqual(quiet, []);
  assert.equal(JSON.stringify(Object.entries(env).filter(([, value]) => value === 'hers')), '[]');
  for (const name of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) assert.ok(env[name].startsWith(path.join(dataDir, 'home')), name);
  assert.deepEqual([env.PATH, env.KEEP], ['/bin', 'yes']);
  const asked = spawnSync(process.execPath, ['-p', 'os.homedir()'], { encoding: 'utf8', env: { ...process.env, ...env, NODE_OPTIONS: '' } });
  assert.equal(asked.stdout.trim(), path.join(dataDir, 'home'));

  const withRealAgy = instanceEnv(persons, { dataDir, port: 5000, realAgy: true }, () => {});
  assert.equal(withRealAgy.HOME, persons.HOME);
  assert.equal(withRealAgy.OPENAI_API_KEY, undefined);
  assert.notEqual(withRealAgy.CLAUDE_CONFIG_DIR, persons.CLAUDE_CONFIG_DIR);

  const warned = [];
  const mine = instanceEnv(persons, { dataDir, port: 5000, mySignIns: true }, line => warned.push(line));
  for (const [name, value] of Object.entries(persons)) assert.equal(mine[name], value);
  assert.match(warned.join(' '), /--my-sign-ins lets this FLUJO use your sign-ins/);
});

test('a throwaway FLUJO launched from a shell inside FLUJO keeps to its own data folder', () => {
  const insideFlujo = {
    PORT: '4200', NEXT_RUNTIME: 'nodejs', NEXT_DEPLOYMENT_ID: 'live', NEXT_PRIVATE_START_TIME: '1',
    FLUJO_PARENT_DATA_DIR: '/data/flujo', FLUJO_DATA_DIR: '/data/flujo/workspaces/default-workspace',
    FLUJO_WORKSPACE: 'default-workspace', FLUJO_BASE_URL: 'http://127.0.0.1:4200', FLUJO_RUNTIME_ENV_DIR: '/data/flujo/runtime',
    FLUJO_ENCRYPTION_SECRET: 'live-secret', FLUJO_ENCRYPTION_SECRET_FILE: '/run/flujo/encryption.key',
    FLUJO_MCP_APP_RUNTIME_REGISTER_TOKEN: 'live-token', FLUJO_MCP_APP_RUNTIME_REGISTER_URL: 'http://127.0.0.1:4200/x',
    FLUJO_RUNTIME_LOCAL_HOSTS: '127.0.0.1', FLUJO_BROWSER_PROFILE_DIR: '/data/flujo/browser-profile',
    FLUJO_BROWSER_SCREENSHOT_DIR: '/data/flujo/screenshots', FLUJO_BROWSER_RECORD_DIR: '/data/flujo/recordings',
    FLUJO_STANDIN_AGY: '/opt/agy', KEEP: 'yes',
  };
  const env = instanceEnv(insideFlujo, { dataDir: '/tmp/flujo-drive-data-x', port: 5000 }, () => {});
  for (const name of HOST_INSTANCE_VARIABLES) {
    if (name !== 'PORT') assert.equal(env[name], undefined, `${name} must not reach the throwaway`);
  }
  assert.equal(env.FLUJO_DATA_DIR, '/tmp/flujo-drive-data-x');
  assert.equal(env.PORT, '5000');
  assert.equal(env.FLUJO_STANDIN_AGY, '/opt/agy');
  assert.equal(env.KEEP, 'yes');
  assert.equal(servesFromDataDir('/tmp/flujo-drive-data-x/workspaces/default-workspace/mcp-servers', '/tmp/flujo-drive-data-x'), true);
  assert.equal(servesFromDataDir('/data/flujo/workspaces/default-workspace/mcp-servers', '/tmp/flujo-drive-data-x'), false);
  assert.equal(servesFromDataDir('/tmp/flujo-drive-data-x', '/tmp/flujo-drive-data-x'), false);
});

test('a throwaway FLUJO neither reads the start values of its checkout nor writes them there', (t) => {
  const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'flujo-drive-values-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [checkout, dataDir] = ['checkout', 'data'].map((name) => path.join(root, name));
  for (const folder of [checkout, dataDir]) mkdirSync(folder);
  writeFileSync(path.join(checkout, '.env.local'), 'FLUJO_OF_THE_PERSON=private\n');
  for (const own of ['', 'FLUJO_OF_ITS_OWN=yes\n']) {
    writeFileSync(path.join(dataDir, '.env.local'), own);
    const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      const { loadLaunchEnvironment } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts', 'launch-next.mjs')).href)});
      const { default: nextEnv } = await import('@next/env');
      loadLaunchEnvironment(${JSON.stringify(checkout)});
      nextEnv.loadEnvConfig(${JSON.stringify(checkout)}, false);
      const { FLUJO_OF_THE_PERSON = '', FLUJO_OF_ITS_OWN = '', FLUJO_RUNTIME_ENV_DIR } = process.env;
      process.stdout.write(JSON.stringify([FLUJO_OF_THE_PERSON, FLUJO_OF_ITS_OWN, FLUJO_RUNTIME_ENV_DIR]));
    `], { cwd: ROOT, encoding: 'utf8', env: instanceEnv(process.env, { dataDir, port: 5000 }, () => {}) });
    assert.deepEqual(JSON.parse(stdout || '[]'), ['', own && 'yes', dataDir], stderr);
  }
});

test('a FLUJO that names the real place of its data folder is still the one that was started, also behind a link as on a Mac', (t) => {
  const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'flujo-drive-link-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'real', 'data'), { recursive: true });
  symlinkSync(path.join(root, 'real'), path.join(root, 'link'), 'junction');
  const reported = path.join(root, 'real', 'data', 'workspaces', 'default-workspace', 'mcp-servers');
  assert.equal(servesFromDataDir(reported, path.join(root, 'link', 'data')), true);
  assert.equal(servesFromDataDir(path.join(root, 'real', 'other'), path.join(root, 'link', 'data')), false);
});

test('a server counts as the started FLUJO only once it reports a data folder inside its own; one that reports none is waited on', () => {
  const dataDir = '/tmp/flujo-drive-data-x';
  assert.equal(dataFolderVerdict(`${dataDir}/workspaces/default-workspace/mcp-servers`, dataDir), 'own');
  assert.equal(dataFolderVerdict('/data/flujo/workspaces/default-workspace/mcp-servers', dataDir), 'elsewhere');
  for (const silent of [undefined, '', null, 42]) assert.equal(dataFolderVerdict(silent, dataDir), 'unknown');
  assert.match(FOLDER_UNKNOWN, /never said where it keeps its data/);
});

test('launch never calls another program on its port ready, even one that answers like FLUJO', async () => {
  const other = http.createServer((request, response) => {
    const asksForFolder = request.url.startsWith('/api/cwd');
    response.writeHead(200, { 'content-type': asksForFolder ? 'application/json' : 'text/html' });
    response.end(asksForFolder ? '{"success":true}' : '<html><body>another program</body></html>');
  });
  await new Promise((resolve) => { other.listen(0, '127.0.0.1', resolve); });
  const home = mkdtempSync(path.join(os.tmpdir(), 'flujo-drive-test-'));
  const drive = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args],
      { env: { ...process.env, FLUJO_DRIVE_HOME: home }, windowsHide: true }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: stdout + stderr }));
  });
  try {
    const launched = await drive('launch', '--port', String(other.address().port), '--timeout', '60');
    assert.notEqual(launched.code, 0, launched.output);
    assert.doesNotMatch(launched.output, /Ready:/);
  } finally {
    await drive('stop');
    other.closeAllConnections();
    await new Promise((resolve) => { other.close(resolve); });
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('the production build is reused only while nothing it is built from changed since (#1562)', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'flujo-drive-test-'));
  try {
    const stats = new Map([[path.join(root, '.next', 'BUILD_ID'), { mtimeMs: 1_000, size: 3 }], [path.join(root, 'src', 'a.ts'), { mtimeMs: 900, size: 10 }]]);
    const statOf = async (file) => stats.get(file);
    const files = ['src/a.ts'];
    assert.deepEqual(await buildFreshness(root, { files, statOf, env: {} }), { kind: 'missing' });
    mkdirSync(path.join(root, '.next'));
    writeFileSync(path.join(root, '.next', 'BUILD_ID'), 'abc');
    // Built by hand: only the time of BUILD_ID tells.
    assert.deepEqual(await buildFreshness(root, { files: ['src/a.ts', 'src/deleted.ts'], statOf, env: {} }), { kind: 'current' });
    stats.set(path.join(root, 'src', 'b.tsx'), { mtimeMs: 2_000, size: 1 });
    assert.deepEqual(await buildFreshness(root, { files: ['src/a.ts', 'src/b.tsx'], statOf, env: {} }), { kind: 'stale', newer: 'src/b.tsx' });
    // Built by flujo-drive: the fingerprint from before the build decides, even for an edit older than BUILD_ID.
    recordBuild(root, await inputFingerprint(root, files, statOf), {});
    assert.deepEqual(await buildFreshness(root, { files, statOf, env: {} }), { kind: 'current' });
    stats.set(path.join(root, 'src', 'a.ts'), { mtimeMs: 950, size: 11 });
    assert.deepEqual(await buildFreshness(root, { files, statOf, env: {} }), { kind: 'stale' });
    recordBuild(root, await inputFingerprint(root, ['src/a.ts', 'src/gone.ts'], statOf), {});
    assert.deepEqual(await buildFreshness(root, { files, statOf, env: {} }), { kind: 'stale' }, 'a deleted input makes it stale');
    assert.equal(distDir(root, { FLUJO_NEXT_DIST_DIR: '.next-other' }), path.join(root, '.next-other'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('two launches never build the same checkout at once; an abandoned lock is taken over, a live one waited for (#1562)', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'flujo-drive-test-'));
  try {
    const lock = path.join(dir, 'build.lock');
    const logs = [];
    const order = [];
    const log = (line) => logs.push(line);
    writeFileSync(lock, '999999 old');
    await withBuildLock(lock, async () => { order.push('dead holder taken over'); }, { isAlive: () => false, log });
    assert.throws(() => readFileSync(lock), { code: 'ENOENT' });

    writeFileSync(lock, '4242 live');
    let alive = true;
    await withBuildLock(lock, async () => { order.push('after the live holder'); }, { isAlive: () => alive, log, wait: async () => { alive = false; } });
    assert.match(logs.join('\n'), /Another launch is building this checkout \(pid 4242\); waiting/);

    // A reused process id keeps a dead holder looking alive; a lock nobody touched for four heartbeats is taken over.
    writeFileSync(lock, '4242 silent');
    const later = Date.now() + 10 * 60_000;
    await withBuildLock(lock, async () => { order.push('silent holder taken over'); }, { isAlive: () => true, log, now: () => later, heartbeatMs: 30_000 });
    assert.deepEqual(order, ['dead holder taken over', 'after the live holder', 'silent holder taken over']);

    // A launch removes only its own lock, never one another launch took over meanwhile.
    await withBuildLock(lock, async () => { writeFileSync(lock, '7 someone else'); }, { isAlive: () => true, log });
    assert.equal(readFileSync(lock, 'utf8'), '7 someone else');
    rmSync(lock);

    // A takeover at the same moment handed the lock to a third launch: the one no longer named in it waits.
    let calls = 0;
    const raced = [];
    await withBuildLock(lock, async () => { raced.push(readFileSync(lock, 'utf8').startsWith(`${process.pid} `)); }, {
      isAlive: () => calls < 3, log, wait: async () => { calls += 1; if (calls === 1) writeFileSync(lock, '4343 third launch'); },
    });
    assert.deepEqual(raced, [true]);
    assert.match(logs.join('\n'), /pid 4343\); waiting/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a build started by hand is waited for while it still writes the build folder (#1562)', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'flujo-drive-progress-'));
  try {
    const dist = path.join(root, '.next');
    const deep = path.join(dist, 'cache', 'webpack', 'server-production');
    mkdirSync(deep, { recursive: true });
    writeFileSync(path.join(deep, '0.pack'), 'x');
    const long = new Date(Date.now() - 60 * 60_000);
    for (const folder of [dist, path.join(dist, 'cache'), path.join(dist, 'cache', 'webpack'), deep]) utimesSync(folder, long, long);
    const at = Date.now();
    // Only a file deep in the cache still changes, as during a long compile.
    assert.equal(await buildInProgress(root, { statOf: fileStat, now: at, env: {} }), true);
    assert.equal(await buildInProgress(root, { statOf: fileStat, now: at + 10 * 60_000, env: {} }), false);
    writeFileSync(path.join(dist, 'BUILD_ID'), 'abc');
    assert.equal(await buildInProgress(root, { statOf: fileStat, now: at, env: {} }), false);
    assert.equal(await buildInProgress(path.join(root, 'nothing'), { statOf: fileStat, now: at, env: {} }), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the memory of an instance is the sum of its whole process tree, read on every platform (#1562)', () => {
  const rows = [
    { pid: 10, ppid: 1, bytes: 100 }, { pid: 11, ppid: 10, bytes: 1_000 }, { pid: 12, ppid: 11, bytes: 10_000 },
    { pid: 20, ppid: 1, bytes: 5 }, { pid: 13, ppid: 13, bytes: 1 },
  ];
  assert.equal(processTreeBytes(rows, 10), 11_100);
  assert.equal(processTreeBytes(rows, 13), 1);
  assert.equal(processTreeBytes(rows, 99), undefined);
  assert.deepEqual(parsePs('  10     1  2048\n 11 10 4\nnot a row\n'), [{ pid: 10, ppid: 1, bytes: 2048 * 1024 }, { pid: 11, ppid: 10, bytes: 4096 }]);
  assert.deepEqual(parseCimProcesses('{"ProcessId":4,"ParentProcessId":0,"PrivatePageCount":512}'), [{ pid: 4, ppid: 0, bytes: 512 }]);
  assert.deepEqual(parseCimProcesses('[{"ProcessId":4,"ParentProcessId":0,"PrivatePageCount":512},{"ProcessId":null}]'), [{ pid: 4, ppid: 0, bytes: 512 }]);
});

test('doctor notes a dev instance past a share of the machine that grows with the machine (#1562)', () => {
  const gb = 1024 ** 3;
  const small = memoryReport({ bytes: 2 * gb, mode: 'dev', total: 32 * gb, free: 10 * gb });
  assert.match(small.line, /^Memory: 2\.0 GB \(dev mode; this computer has 32\.0 GB, 10\.0 GB free\)$/);
  assert.equal(small.note, undefined);
  const grown = memoryReport({ bytes: 9 * gb, mode: 'dev', total: 32 * gb, free: 1 * gb });
  assert.match(grown.note, /28% of this computer's memory.*launch --mode start/);
  assert.equal(memoryReport({ bytes: 9 * gb, mode: 'dev', total: 64 * gb, free: 30 * gb }).note, undefined);
  assert.equal(memoryReport({ bytes: 32 * MEMORY_SHARE * gb + 1, mode: 'dev', total: 32 * gb, free: gb }).note !== undefined, true);
  assert.match(memoryReport({ bytes: 9 * gb, mode: 'start', total: 32 * gb, free: gb }).note, /production|launch --mode start/);
  assert.match(memoryReport({ bytes: undefined }).line, /would not say/);
});

test('warm says it is not needed for an instance running the production build (#1562)', () => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'flujo-drive-test-'));
  try {
    const home = path.join(sandbox, 'home');
    mkdirSync(home);
    writeFileSync(stateFileFor(ROOT, home), JSON.stringify({ pid: 1, baseUrl: 'http://127.0.0.1:9/', mode: 'start', root: ROOT }));
    const result = spawnSync(process.execPath, [SCRIPT, 'warm'], { env: { ...process.env, FLUJO_DRIVE_HOME: home }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Not needed: this instance runs the production build/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('a visit to an address FLUJO has no page for fails instead of looking at the "not found" page', async () => {
  const visited = [];
  const page = { goto: async (url) => { visited.push(url); return { status: () => 404 }; } };
  await assert.rejects(runStep(page, { do: 'goto', route: '/chat/old' }, 'http://127.0.0.1:9/', () => {}), /no page at \/chat\/old \(404\)/);
  assert.deepEqual(visited, ['http://127.0.0.1:9/chat/old']);
});
