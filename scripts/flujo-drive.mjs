#!/usr/bin/env node
// Launches a throwaway FLUJO and drives it like a user, for agents verifying their own changes.
// The how-to is .claude/skills/verify-flujo/SKILL.md; what to drive is docs/feature-map/.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPages, pageRoutes } from './check-feature-map.mjs';
import {
  MODES, buildFreshness, buildInProgress, buildInputFiles, fileStat, inputFingerprint, memoryReport, processTreeBytes, readProcessTable, recordBuild, withBuildLock,
} from './flujo-drive-instance.mjs';
import {
  SEED_SIZES, assertFillable, claimDataDir, fillDataDir, readLog, readNote, seedRequest, startChat, startStandIns,
} from './flujo-drive-seed.mjs';
import { UNCOUNTED_INSTANCE } from './uncounted-instance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR_PREFIX = 'flujo-drive-data-';

// The shared temp folder is writable by every user on Linux and macOS, so the state file that
// names what "stop" kills and deletes lives in the user's own cache folder instead.
export function defaultDriveHome(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.FLUJO_DRIVE_HOME) return path.resolve(env.FLUJO_DRIVE_HOME);
  if (platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'flujo-drive');
  return path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'flujo-drive');
}

export const HOME = defaultDriveHome();

/** One state file per checkout, so "stop" in one worktree never stops another worktree's instance or deletes its data. */
export function stateFileFor(root, home = HOME, platform = process.platform) {
  const key = platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root);
  return path.join(home, `instance-${createHash('sha256').update(key).digest('hex').slice(0, 12)}.json`);
}

const STATE_FILE = stateFileFor(ROOT);
// Written by versions that kept one state file for every checkout.
const SHARED_STATE_FILE = path.join(HOME, 'instance.json');
export const EVIDENCE_DIR = path.join(HOME, 'evidence');
const RESERVED_PORTS = new Set([4200]);
const STEP_KINDS = new Set([
  'goto', 'click', 'fill', 'select', 'check', 'uncheck', 'press', 'scroll-to', 'wait-for', 'expect-text', 'expect-no-text', 'expect-state',
  'drop-file', 'choose-file', 'shot', 'aria',
]);
const STEP_FIELDS = {
  goto: ['route'], click: ['role', 'name'], fill: ['label', 'value'], select: ['label', 'option'], check: ['role', 'name'],
  uncheck: ['role', 'name'], press: ['key'], 'scroll-to': ['role', 'name'], 'wait-for': ['role', 'name'], 'expect-text': ['text'], 'expect-no-text': ['text'],
  'expect-state': ['role', 'name', 'state'], 'drop-file': ['role', 'name', 'file'], 'choose-file': ['role', 'name', 'file'],
  shot: ['out'], aria: ['out'],
};
const STATES = new Set(['checked', 'unchecked', 'disabled', 'enabled', 'filled', 'empty']);

export const USAGE = `Usage: node scripts/flujo-drive.mjs <command> [options]

Instance (one per checkout, never the instance on port 4200):
  launch [--mode dev|start] [--port N] [--data-dir DIR] [--timeout SECONDS] [--real-agy] [--my-sign-ins]
                      Start a throwaway FLUJO with an empty data folder; returns once a page renders
                      (waits up to 30 minutes by default, and stops early if it keeps running out of memory).
                      --mode dev (default) compiles each page on its first visit and keeps it in memory: for a
                      quick look at the page you are changing. --mode start runs the production build, which
                      stays small however many pages you open: for checks that walk many pages. It reuses
                      .next when nothing it is built from changed since, and runs "npm run build" otherwise.
                      Antigravity runs on stand-ins (scripts/agy-standin-preload.cjs): no agy on this computer
                      runs or is updated, and the Google account shows "not signed in". FLUJO_STANDIN_AGY names a
                      checked agy for Gemini API key models. --real-agy turns the stand-ins off.
                      It has a home folder of its own, so it finds no sign-in of yours to ChatGPT or Claude, no key of
                      this shell and no chats of those programs. --my-sign-ins lets it use yours, and your plan.
  doctor              Read-only: is the instance this tool started alive, on its port, and serving pages,
                      and how much memory does it hold?
  warm [ROUTE...]     Load every page once (default: all pages without [params]) so dev mode compiles them
                      before you drive; the first compile of a large page takes up to a few minutes.
                      Not needed with --mode start.
  seed [--size ${SEED_SIZES.join('|')}] [--fixture documentation] [--seed N] [--today YYYY-MM-DD] [--data-dir DIR]
                      Fill the running instance with realistic data in every state: little (default, a new person
                      after a week), much (a heavy user after a year) or huge (10,000 chats, one with 100,000
                      messages). It closes FLUJO, fills its data folder and starts it again. The same number and day
                      give the same data. With --data-dir it fills a new folder for a later launch --data-dir.
                      The data brings its own stand-in AI models: fast, slow, with many tools, failing, never answering.
  stop                Stop only the instance this tool started and delete the data folder it created.
                      Evidence is kept.

Drive (headless Chromium; each command is one fresh browser session):
  open <route>                                  Load the page; print its title, headings and errors.
  text <route>                                  Print the visible text.
  aria <route> [--out FILE]                     Print or save the accessibility snapshot.
  shot <route> --out FILE.png [--full]          Screenshot.
  click <route> --role ROLE --name NAME         Click by ARIA role and accessible name.
  fill <route> --label LABEL --value TEXT       Fill a field by its label.
  steps <route> --file STEPS.json               Run several steps in one session (see the skill).

Drive options: --viewport WxH (default 1280x720), --then-shot FILE.png, --then-aria FILE,
  --base-url URL (default: the launched instance).
Relative evidence paths are saved under ${EVIDENCE_DIR}.`;

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const positional = [];
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const [key, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (inline !== undefined) options[key] = inline;
    else if (rest[index + 1] !== undefined && !rest[index + 1].startsWith('--')) options[key] = rest[++index];
    else options[key] = true;
  }
  return { command, positional, options };
}

export function parseViewport(value = '1280x720') {
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(String(value));
  if (!match) throw new Error(`--viewport must look like 1280x720, got "${value}"`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

export function routeUrl(baseUrl, route = '/') {
  if (/^https?:\/\//.test(route)) throw new Error('Pass a route such as /flows, not a full URL; use --base-url for the host.');
  if (/^[A-Za-z]:[\\/]/.test(route)) {
    throw new Error(`"${route}" is a Windows path: Git Bash rewrites arguments that start with "/". `
      + 'Leave out the leading slash (flows, roles/new), omit the route for the home page, or set MSYS_NO_PATHCONV=1.');
  }
  return new URL(route.startsWith('/') ? route : `/${route}`, baseUrl).toString();
}

export function evidencePath(file, evidenceDir = EVIDENCE_DIR) {
  return path.isAbsolute(file) ? file : path.join(evidenceDir, file);
}

export function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) throw new Error('The steps file must hold a non-empty JSON array.');
  steps.forEach((step, index) => {
    const where = `step ${index + 1}`;
    if (!STEP_KINDS.has(step?.do)) throw new Error(`${where}: "do" must be one of ${[...STEP_KINDS].join(', ')}`);
    for (const field of STEP_FIELDS[step.do]) {
      if (typeof step[field] !== 'string' || (!step[field] && field !== 'value')) throw new Error(`${where} (${step.do}) needs "${field}"`);
    }
    if (step.do === 'expect-state' && !STATES.has(step.state)) throw new Error(`${where} (expect-state): "state" must be one of ${[...STATES].join(', ')}`);
    if (step.settle !== undefined && (step.settle !== false || !['click', 'press'].includes(step.do))) {
      throw new Error(`${where} (${step.do}): only click and press take "settle", and only as false (watch what the action starts while it runs)`);
    }
    if (step.within !== undefined && (typeof step.within?.role !== 'string' || (typeof step.within.name !== 'string' && step.within.role !== 'main'))) {
      throw new Error(`${where} (${step.do}): "within" needs a "role" and a "name", for example { "role": "dialog", "name": "Delete" }`);
    }
  });
  return steps;
}

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function isOwnedDataDir(dir, tempDir = os.tmpdir()) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  const resolved = path.resolve(dir);
  return samePath(path.dirname(resolved), path.resolve(tempDir))
    && new RegExp(`^${DATA_DIR_PREFIX}[A-Za-z0-9]{6}$`).test(path.basename(resolved));
}

export function stopPlan(state, tempDir = os.tmpdir()) {
  const pid = Number.isInteger(state?.pid) && state.pid > 0 ? state.pid : undefined;
  if (pid === undefined) return { pid: undefined, dataDir: undefined };
  const dataDir = state.ownsDataDir && isOwnedDataDir(state.dataDir, tempDir) ? path.resolve(state.dataDir) : undefined;
  return { pid, dataDir };
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** This checkout's state file, or the older shared one while it still names an instance started from this checkout. */
function stateFile() {
  if (existsSync(STATE_FILE)) return STATE_FILE;
  const shared = readJson(SHARED_STATE_FILE);
  return typeof shared?.root === 'string' && samePath(path.resolve(shared.root), ROOT) ? SHARED_STATE_FILE : STATE_FILE;
}

export function readState() {
  return readJson(stateFile());
}

/** The running instance of any checkout that has this data folder open. */
function instanceOn(dataDir) {
  if (!existsSync(HOME)) return undefined;
  return readdirSync(HOME).filter((file) => /^instance.*\.json$/.test(file)).map((file) => readJson(path.join(HOME, file)))
    .find((state) => state?.dataDir && samePath(state.dataDir, dataDir) && isAlive(state.pid));
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export async function freePort() {
  for (;;) {
    const port = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const { port: chosen } = server.address();
        server.close(() => resolve(chosen));
      });
    });
    if (!RESERVED_PORTS.has(port)) return port;
  }
}

// Dev mode drops pages it has not served for a while and compiles them again on the next visit.
export async function probe(baseUrl, apiTimeoutMs = 5_000) {
  const result = { api: false, page: false };
  try {
    const response = await fetch(new URL('/api/cwd', baseUrl), { redirect: 'error', signal: AbortSignal.timeout(apiTimeoutMs) });
    result.api = response.ok && (await response.json())?.success === true;
  } catch { /* not up yet */ }
  try {
    const response = await fetch(baseUrl, { signal: AbortSignal.timeout(60_000) });
    result.page = response.ok && /<html/i.test(await response.text());
  } catch { /* not up yet */ }
  return result;
}

const MEMORY_RESTART = /approaching the used memory threshold, restarting/g;

/**
 * Why a starting instance will never become ready, read from its log. Next.js restarts the
 * development server when it nears its heap limit, which throws the compile away; twice means
 * it will keep looping instead of finishing (#1441).
 */
export function startupProblem(logText) {
  const restarts = logText.match(MEMORY_RESTART)?.length ?? 0;
  if (restarts < 2) return undefined;
  return `FLUJO ran out of memory while compiling and restarted ${restarts} times, so it would never finish. `
    + 'The first compile needs about 5 GB. Remove a smaller --max-old-space-size from NODE_OPTIONS: '
    + 'the launcher then picks a size that fits this computer.';
}

/**
 * Whether the workspaces have started. Until then the pages answer already, but MCP servers, automations and the startup
 * checks do not run (#1642). FLUJO tries again on its own, so this can come true after a failure.
 */
export async function hasStarted(baseUrl) {
  try { return (await fetch(new URL('/api/init', baseUrl), { redirect: 'error', signal: AbortSignal.timeout(60_000) })).ok; } catch { return false; }
}

export const STARTUP_FAILURE = 'FLUJO answers, but starting its workspaces failed and had not worked when time ran out, '
  + 'so MCP servers and automations never started. Look for "workspace initialization failed" in the log.';

export function tail(file, lines = 25) {
  try {
    return readFileSync(file, 'utf8').split(/\r?\n/).slice(-lines).join('\n');
  } catch {
    return '(no log)';
  }
}

export function launchMode(options) {
  const mode = options.mode ?? 'dev';
  if (!MODES.includes(mode)) throw new Error(`--mode must be ${MODES.join(' or ')}, not "${mode}".`);
  return mode;
}

/** The arguments for scripts/launch-next.mjs in each mode. */
export function nextArgs(mode, port) {
  return [mode, ...(mode === 'dev' ? ['--webpack'] : []), '-p', String(port), '-H', '127.0.0.1'];
}

/** Runs "npm run build" into the log, saying every minute that it is still going. */
async function build(logFile, log) {
  const out = openSync(logFile, 'w');
  const child = spawn('npm run build', { cwd: ROOT, shell: true, stdio: ['ignore', out, out], windowsHide: true });
  closeSync(out);
  const started = Date.now();
  const ticker = setInterval(() => log(`Still building (${Math.round((Date.now() - started) / 60_000)} min so far).`), 60_000);
  const code = await new Promise((resolve) => { child.once('exit', resolve); child.once('error', () => resolve(1)); });
  clearInterval(ticker);
  if (code !== 0) throw new Error(`"npm run build" failed (exit ${code}). Last log lines:\n${tail(logFile)}`);
}

/**
 * Reuses the production build when nothing it is built from changed since; builds it otherwise.
 * The fingerprint is taken before the build starts, so an edit made while it runs makes it stale.
 */
export async function ensureProductionBuild(log) {
  const key = path.basename(STATE_FILE, '.json');
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  await withBuildLock(path.join(HOME, `build-${key}.lock`), async () => {
    for (let told = false; await buildInProgress(ROOT, { statOf: fileStat, now: Date.now() }); told = true) {
      if (!told) log('A build started outside flujo-drive is still writing the build folder; waiting until it is done.');
      await new Promise((resolve) => { setTimeout(resolve, 10_000); });
    }
    const files = await buildInputFiles(ROOT);
    const freshness = await buildFreshness(ROOT, { files, statOf: fileStat });
    if (freshness.kind === 'current') {
      log('Reusing the production build: nothing it is built from changed since.');
      return;
    }
    const logFile = path.join(HOME, `build-${key}.log`);
    const why = { missing: 'There is no production build yet', stale: 'Files the production build is made from changed since' }[freshness.kind];
    log(`${freshness.newer ? `${freshness.newer} changed after the last production build` : why}, so running "npm run build" first (log: ${logFile}).`);
    const fingerprint = await inputFingerprint(ROOT, files, fileStat);
    await build(logFile, log);
    recordBuild(ROOT, fingerprint);
  }, { isAlive, log });
}

/**
 * What a running FLUJO gives the processes it starts: where its data is, its secret, its address and
 * Next's settings for that server. An agent inside FLUJO launches from such a shell, and
 * FLUJO_PARENT_DATA_DIR wins over FLUJO_DATA_DIR, so a throwaway that kept them opened the live data.
 */
export const HOST_INSTANCE_VARIABLES = new Set([
  'FLUJO_PARENT_DATA_DIR', 'FLUJO_WORKSPACE', 'FLUJO_RUNTIME_ENV_DIR', 'FLUJO_BASE_URL',
  'FLUJO_ENCRYPTION_SECRET', 'FLUJO_ENCRYPTION_SECRET_FILE',
  'FLUJO_MCP_APP_RUNTIME_REGISTER_TOKEN', 'FLUJO_MCP_APP_RUNTIME_REGISTER_URL', 'FLUJO_RUNTIME_LOCAL_HOSTS',
  'FLUJO_BROWSER_PROFILE_DIR', 'FLUJO_BROWSER_SCREENSHOT_DIR', 'FLUJO_BROWSER_RECORD_DIR',
  'FLUJO_DESKTOP', 'PORT', 'NEXT_RUNTIME', 'NEXT_DEPLOYMENT_ID', 'NEXT_PRIVATE_START_TIME',
]);

/** Keys and settings with which Claude Code, Codex and their services know the person. */
const OF_THE_PERSON = /^(?:CLAUDE|ANTHROPIC|CODEX|OPENAI)/i;

const homeOf = (dataDir) => path.join(path.resolve(dataDir), 'home');

/** An empty home folder, where what was downloaded before is still found. */
function ownHome(env, home) {
  const before = env.HOME || os.homedir();
  const downloads = process.platform === 'win32' ? {} : {
    npm_config_cache: path.join(before, '.npm'),
    PLAYWRIGHT_BROWSERS_PATH: process.platform === 'darwin'
      ? path.join(before, 'Library', 'Caches', 'ms-playwright') : path.join(env.XDG_CACHE_HOME || path.join(before, '.cache'), 'ms-playwright'),
  };
  const { root } = path.parse(home);
  return {
    ...downloads,
    ...env,
    HOME: home,
    USERPROFILE: home,
    ...(process.platform === 'win32' ? { HOMEDRIVE: root.slice(0, 2), HOMEPATH: home.slice(2) } : {
      XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_STATE_HOME: path.join(home, '.local', 'state'),
    }),
  };
}

function withoutSignIns(env, home) {
  const nobodys = Object.entries(env).filter(([name]) => !OF_THE_PERSON.test(name));
  return { ...Object.fromEntries(nobodys), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') };
}

/**
 * The environment of a throwaway FLUJO. It does not count as a daily user. What it starts with lies in its own data folder: it neither
 * reads nor changes the .env.local of the checkout, also not through Next itself, which takes a marked environment as it is.
 * The sign-ins of the person are out of its reach unless --my-sign-ins asks for them. It loads the agy stand-ins unless --real-agy asks for the real agy, so a check of the Antigravity
 * screens never runs, updates or signs in the person's agy.
 */
export function instanceEnv(env, { dataDir, port, realAgy = false, mySignIns = false }, log = console.log) {
  const inherited = Object.fromEntries(Object.entries(env).filter(([name]) => !HOST_INSTANCE_VARIABLES.has(name)));
  const known = mySignIns ? inherited : withoutSignIns(inherited, homeOf(dataDir));
  const own = mySignIns || realAgy ? known : ownHome(known, homeOf(dataDir));
  if (mySignIns) log('Warning: --my-sign-ins lets this FLUJO use your sign-ins to ChatGPT and Claude. What it does counts towards your plan.');
  const base = {
    ...UNCOUNTED_INSTANCE, ...own, FLUJO_DATA_DIR: dataDir, FLUJO_BOOTSTRAP_DIR: path.resolve(dataDir), __NEXT_PROCESSED_ENV: 'true',
    FLUJO_PORT: String(port), PORT: String(port),
  };
  if (realAgy) {
    log('Warning: --real-agy starts the agy on this computer. It can update that agy and use its Google sign-in.');
    return base;
  }
  const preload = `--require "${path.join(ROOT, 'scripts', 'agy-standin-preload.cjs').replaceAll('\\', '/')}"`;
  return { ...base, NODE_OPTIONS: [env.NODE_OPTIONS, preload].filter(Boolean).join(' ') };
}

/** The real place of a path, also when its last folders do not exist yet: a Mac's temp folder is behind a link. */
function realPlace(file) {
  const resolved = path.resolve(file);
  try {
    return realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    return parent === resolved ? resolved : path.join(realPlace(parent), path.basename(resolved));
  }
}

/** Whether the folder a FLUJO reports for its tool servers (`/api/cwd`) lies inside its own data folder. */
export function servesFromDataDir(mcpServersDir, dataDir) {
  const relative = path.relative(realPlace(dataDir), realPlace(mcpServersDir));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Whether the server answering is the FLUJO this tool started, by the folder it reports for its tool servers:
 * `own` inside its data folder, `elsewhere` outside it, `unknown` while it reports none, so it is not ready yet.
 */
export function dataFolderVerdict(mcpServersDir, dataDir) {
  if (typeof mcpServersDir !== 'string' || !mcpServersDir) return 'unknown';
  return servesFromDataDir(mcpServersDir, dataDir) ? 'own' : 'elsewhere';
}

export const FOLDER_UNKNOWN = 'Something answers like FLUJO, but it never said where it keeps its data (no mcpServersDir from /api/cwd), '
  + 'so it was not taken for the FLUJO this tool started.';

async function reportedServersDir(baseUrl) {
  try {
    const response = await fetch(new URL('api/cwd', baseUrl), { signal: AbortSignal.timeout(30_000) });
    const body = await response.json();
    return typeof body?.mcpServersDir === 'string' ? body.mcpServersDir : undefined;
  } catch {
    return undefined;
  }
}

async function launch(options, log) {
  const existing = readState();
  if (existing && isAlive(existing.pid)) {
    throw new Error(`An instance from this tool is already running at ${existing.baseUrl} (pid ${existing.pid}). Run "stop" first.`);
  }
  const mode = launchMode(options);
  const port = options.port ? Number(options.port) : await freePort();
  if (!Number.isInteger(port) || RESERVED_PORTS.has(port)) throw new Error(`Port ${options.port} is reserved or invalid; 4200 belongs to the everyday FLUJO.`);
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  if (mode === 'start') await ensureProductionBuild(log);
  const ownsDataDir = !options['data-dir'];
  const dataDir = path.resolve(options['data-dir'] || mkdtempSync(path.join(os.tmpdir(), DATA_DIR_PREFIX)));
  claimDataDir(dataDir);
  return start({ mode, port, dataDir, ownsDataDir, realAgy: Boolean(options['real-agy']), mySignIns: Boolean(options['my-sign-ins']), timeout: Number(options.timeout || 1800) }, log);
}

/** Starts FLUJO on a data folder, and what a seeded folder needs around it, and waits until a page renders. */
async function start({ mode, port, dataDir, ownsDataDir, realAgy, mySignIns, timeout }, log) {
  mkdirSync(homeOf(dataDir), { recursive: true });
  const { seeded } = readNote(dataDir) ?? {};
  const standInsPid = seeded && await startStandIns(seeded.standIns, path.join(HOME, `stand-ins-${port}.log`));
  const logFile = path.join(HOME, `instance-${port}.log`);
  const out = openSync(logFile, 'w');
  const child = spawn(process.execPath, ['scripts/launch-next.mjs', ...nextArgs(mode, port)], {
    cwd: ROOT,
    env: instanceEnv(process.env, { dataDir, port, realAgy, mySignIns }, log),
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  closeSync(out);
  child.unref();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const state = { pid: child.pid, standInsPid, port, baseUrl, mode, dataDir, ownsDataDir, realAgy, mySignIns, timeout, logFile, root: ROOT, startedAt: new Date().toISOString() };
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
  log(mode === 'dev'
    ? `Starting FLUJO in dev mode at ${baseUrl} (pid ${child.pid}, data ${dataDir}). The first page compile can take ten minutes or more.`
    : `Starting FLUJO from the production build at ${baseUrl} (pid ${child.pid}, data ${dataDir}).`);
  const started = Date.now();
  const deadline = started + timeout * 1000;
  let minutes = 0;
  let answers = false;
  let folderUnknown = false;
  while (Date.now() < deadline) {
    if (!isAlive(child.pid)) throw new Error(`FLUJO exited during startup. Last log lines:\n${tail(logFile)}`);
    const problem = startupProblem(readLog(logFile));
    if (problem) throw new Error(`${problem} It is still running; use "stop".`);
    const { api, page } = await probe(baseUrl);
    answers = api && page;
    folderUnknown = false;
    if (answers && await hasStarted(baseUrl)) {
      const serversDir = await reportedServersDir(baseUrl);
      const folder = dataFolderVerdict(serversDir, dataDir);
      if (folder === 'elsewhere') {
        await stop(() => {});
        throw new Error(`FLUJO at ${baseUrl} used ${serversDir}, outside its data folder ${dataDir}, so it was stopped. `
          + `A variable in this shell points it at another FLUJO's data; start it from a shell without ${[...HOST_INSTANCE_VARIABLES].filter((name) => process.env[name] !== undefined).join(', ') || 'them'}.`);
      }
      if (folder === 'own') {
        for (const chat of seeded?.working ?? []) await startChat(baseUrl, chat).catch((error) => log(`! ${error.message}`));
        log(`Ready: ${baseUrl}\nLog: ${logFile}`);
        return 0;
      }
      folderUnknown = true;
    }
    if (Date.now() - started >= (minutes + 1) * 60_000) {
      minutes += 1;
      log(folderUnknown ? `FLUJO answers, but has not said yet where it keeps its data; waiting (${minutes} min so far).`
        : answers ? `FLUJO answers, but starting its workspaces failed; waiting for it to try again (${minutes} min so far).`
          : `Still ${mode === 'dev' ? 'compiling' : 'starting'} (${minutes} min so far).`);
    }
    await new Promise((resolve) => { setTimeout(resolve, 2_000); });
  }
  if (folderUnknown) throw new Error(`${FOLDER_UNKNOWN} It is still running; use "stop". Log: ${logFile}`);
  if (answers) throw new Error(`${STARTUP_FAILURE} It is still running; use "stop". Log: ${logFile}`);
  throw new Error(`FLUJO did not become ready in time. It is still running; use "doctor" or "stop". Last log lines:\n${tail(logFile)}`);
}

async function seed(options, log) {
  const running = readState();
  const dataDir = options['data-dir'] ? path.resolve(options['data-dir']) : running?.dataDir;
  if (!dataDir) throw new Error('No instance to fill. Run "launch" first, or name a new folder with --data-dir.');
  const busy = instanceOn(dataDir);
  if (busy && busy.pid !== running?.pid) throw new Error(`The FLUJO at ${busy.baseUrl}, started from ${busy.root}, is running on ${dataDir}. Seed it from there, or give --data-dir a folder that does not exist yet.`);
  const request = { ...seedRequest(options), standIns: `http://127.0.0.1:${options['stand-ins-port'] ?? await freePort()}` };
  claimDataDir(dataDir);
  assertFillable(dataDir);
  if (busy) await endInstance(busy);
  log(`Filling ${dataDir} with ${request.fixture ?? request.size} data (number ${request.seed}, up to ${request.today}).`);
  const seeded = await fillDataDir(dataDir, request, instanceEnv(process.env, { dataDir, port: running?.port ?? 0 }, log), log).catch((error) => {
    throw busy ? new Error(`${error.message}\nFLUJO was closed for this and is not running now. Run "stop", then "launch" without --data-dir to begin with an empty folder.`) : error;
  });
  log(`Chats worth opening: ${Object.entries(seeded.chats).map(([what, id]) => `${what} /chat?conversation=${id}`).join(', ')}`);
  if (busy) return start(busy, log);
  log(`Start it with: node scripts/flujo-drive.mjs launch --data-dir "${dataDir}"`);
  return 0;
}

async function doctor(log) {
  const state = readState();
  if (!state) {
    log('✗ No instance started by this tool. Run "launch".');
    return 1;
  }
  const alive = isAlive(state.pid);
  const { api, page } = alive ? await probe(state.baseUrl, 120_000) : { api: false, page: false };
  const checks = [
    [alive, `process ${state.pid} is running`],
    [api, `${state.baseUrl}api/cwd answers`],
    [page, `${state.baseUrl} renders a page`],
    [existsSync(state.dataDir), `data folder ${state.dataDir} exists`],
    [path.resolve(state.root) === ROOT, `started from this checkout (${state.root})`],
  ];
  for (const [ok, label] of checks) log(`${ok ? '✓' : '✗'} ${label}`);
  if (alive) {
    const rows = await readProcessTable();
    const { line, note } = memoryReport({ bytes: rows && processTreeBytes(rows, state.pid), mode: state.mode ?? 'dev' });
    log(line);
    if (note) log(`! ${note}`);
  }
  log(`Log: ${state.logFile}`);
  return checks.every(([ok]) => ok) ? 0 : 1;
}

async function warm(routes, options, log) {
  const state = options['base-url'] ? undefined : readState();
  const baseUrl = options['base-url'] || state?.baseUrl;
  if (!baseUrl) throw new Error('No instance to warm. Run "launch" first, or pass --base-url.');
  if (state?.mode === 'start') {
    log('Not needed: this instance runs the production build, which has every page compiled already.');
    return 0;
  }
  const targets = routes.length ? routes : pageRoutes(findPages(path.join(ROOT, 'src/app'))).filter((route) => !route.includes('['));
  let failed = 0;
  for (const route of targets) {
    const started = Date.now();
    try {
      const response = await fetch(routeUrl(baseUrl, route), { signal: AbortSignal.timeout(300_000) });
      await response.arrayBuffer();
      log(`${response.ok ? '✓' : '✗'} ${route} ${response.status} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      if (!response.ok) failed += 1;
    } catch (error) {
      failed += 1;
      log(`✗ ${route} ${error.message}`);
    }
  }
  return failed ? 1 : 0;
}

function signalGroup(pid, signal) {
  try { process.kill(process.platform === 'win32' ? pid : -pid, signal); } catch { /* already gone */ }
}

/** The dev server runs in its own process group; any member still running can write into the data folder. */
function groupAlive(pid) {
  if (process.platform === 'win32') return isAlive(pid);
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Waits until the stopped instance is gone, so nothing writes into its data
 * folder while that folder is removed. One that has not ended after `graceMs`
 * is killed, and the wait goes on until it is gone.
 */
export async function waitForExit(pid, { alive = groupAlive, kill = signalGroup, graceMs = 10_000, now = Date.now,
  pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) } = {}) {
  const started = now();
  let killed = false;
  while (alive(pid)) {
    if (!killed && now() - started >= graceMs) {
      kill(pid, 'SIGKILL');
      killed = true;
    }
    await pause(100);
  }
}

async function endProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else signalGroup(pid, 'SIGTERM');
  await waitForExit(pid);
}

/** Ends FLUJO first, so it never sees its stand-in AI models go away. */
async function endInstance({ pid, standInsPid }) {
  await endProcess(pid);
  await endProcess(standInsPid);
}

async function stop(log) {
  const file = stateFile();
  const state = readJson(file);
  if (!state) {
    log('Nothing to stop: no instance started by this tool.');
    return 0;
  }
  const { pid, dataDir } = stopPlan(state);
  if (pid !== undefined) await endInstance(state);
  if (dataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  else if (state.ownsDataDir && typeof state.dataDir === 'string') {
    log(`! ${state.dataDir} is not a data folder this tool created in ${os.tmpdir()}, so it was left in place.`);
  }
  rmSync(file, { force: true });
  const stopped = pid === undefined ? 'Nothing stopped: the state file named no valid process' : `Stopped pid ${pid}`;
  log(`${stopped}${dataDir ? ' and removed its data folder' : ''}. Evidence stays in ${EVIDENCE_DIR}.`);
  return 0;
}

/** `args` are extra Chromium switches, for example a host name map for a local front door. */
export async function loadChromium({ args = [] } = {}) {
  const { chromium } = await import('playwright');
  const executablePath = process.env.FLUJO_DRIVE_CHROMIUM || process.env.FEATURE_BROWSER_CHROMIUM_EXECUTABLE;
  return chromium.launch({ headless: true, args, ...(executablePath ? { executablePath } : {}) });
}

// FLUJO shows `.app-loading` while it opens the workspace; role="alert" marks a dead end (error, owner sign-in).
// A dead end that offers "Retry" is retried a few times and reported, because dev mode answers slowly while it compiles.
// A step that expects the dead end (for example a refused workspace link) passes `{ deadEnd: true }`.
export async function settle(page, log, { deadEnd = false, failOnLoading = false } = {}) {
  await page.waitForLoadState('load');
  for (let attempt = 1; ; attempt += 1) {
    await page.waitForFunction(
      () => !document.querySelector('.app-loading') || document.querySelector('.app-loading[role="alert"]'),
      null,
      { timeout: 180_000 },
    ).catch(() => {
      throw new Error('FLUJO stayed on its loading screen for 3 minutes. Run "doctor" and read the instance log.');
    });
    const dead = page.locator('.app-loading[role="alert"]');
    if (!(await dead.count()) || deadEnd) break;
    const message = (await dead.first().innerText()).replace(/\s+/g, ' ').trim();
    const retry = dead.getByRole('button', { name: 'Retry' });
    if (attempt > 3 || !(await retry.count())) throw new Error(`FLUJO shows instead of the page: "${message}"`);
    log(`! FLUJO showed "${message}"; pressing Retry (${attempt}/3)`);
    await page.waitForTimeout(5_000 * attempt);
    await retry.click();
    await page.waitForLoadState('load');
  }
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  // Spinners without a value (indeterminate progress) mean a list or panel is still loading.
  await page.waitForFunction(
    () => ![...document.querySelectorAll('[role="progressbar"]:not([aria-valuenow])')].some((element) => element.getClientRects().length),
    null,
    { timeout: 60_000 },
  ).catch(() => {
    const message = 'A loading spinner was still showing after 60s.';
    if (failOnLoading) throw new Error(message);
    log(`! ${message}`);
  });
  if (failOnLoading) {
    await page.waitForFunction(
      () => ![...document.querySelectorAll('body *')].some((element) => (
        element.getClientRects().length && /^loading(?:[.…]{1,3})?$/i.test(element.textContent?.trim() ?? '')
      )),
      null,
      { timeout: 60_000 },
    ).catch(() => {
      throw new Error('Visible loading text was still showing after 60s.');
    });
  }
}

export async function gotoWithRetry(page, url, log) {
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      return await page.goto(url, { timeout: 300_000 });
    } catch (error) {
      if (!/ERR_CONNECTION_REFUSED|ERR_EMPTY_RESPONSE|ERR_CONNECTION_RESET/.test(error.message) || Date.now() > deadline) throw error;
      log('! FLUJO did not answer (dev server restarting?); trying again in 5s');
      await page.waitForTimeout(5_000);
    }
  }
}

export async function save(page, kind, file, log, { fullPage = true } = {}) {
  const target = evidencePath(file);
  mkdirSync(path.dirname(target), { recursive: true });
  if (kind === 'shot') await page.screenshot({ path: target, fullPage });
  else writeFileSync(target, await page.locator('body').ariaSnapshot(), { mode: 0o600 });
  log(`Saved ${kind === 'shot' ? 'screenshot' : 'ARIA snapshot'}: ${target}`);
}

/** Files named in steps are read from this checkout, wherever the driver was started. */
export function stepFile(file, root = ROOT) {
  return path.resolve(root, file);
}

/** The part of the page a step acts in: the whole page, or the visible element its `within` names. There is one `main`, so it needs no name. */
function scopeOf(page, step) {
  return step.within ? page.getByRole(step.within.role, { name: step.within.name, exact: step.within.exact ?? false }).filter({ visible: true }).first() : page;
}

const byRole = (scope, step) => scope.getByRole(step.role, { name: step.name, exact: step.exact ?? false }).filter({ visible: true }).first();
const normalText = (text) => text.replace(/\s+/g, ' ').toLowerCase();

async function visibleText(page, step) {
  if (!step.within) return page.evaluate(() => document.body.innerText);
  const scope = scopeOf(page, step);
  return (await scope.count()) ? scope.innerText() : '';
}

/** Polls until `condition` holds, then returns; throws `message` after `timeout` milliseconds. */
export async function waitUntilTrue(page, condition, timeout, message) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await condition().catch(() => false)) return;
    if (Date.now() > deadline) throw new Error(message);
    await page.waitForTimeout(250);
  }
}

const STATE_CHECKS = {
  checked: (target) => target.isChecked(),
  unchecked: async (target) => !(await target.isChecked()),
  disabled: (target) => target.isDisabled(),
  enabled: (target) => target.isEnabled(),
  filled: async (target) => (await target.inputValue()).trim() !== '',
  empty: async (target) => (await target.inputValue()) === '',
};

/** Turns a checkbox or switch on or off unless it already is, then waits until it shows that state. */
async function setChecked(page, step, on, log) {
  const target = byRole(scopeOf(page, step), step);
  await target.waitFor({ timeout: Number(step.timeout ?? 60_000) });
  if ((await target.isChecked()) !== on) await target.click();
  await waitUntilTrue(page, async () => (await target.isChecked()) === on, 10_000, `The ${step.role} "${step.name}" did not turn ${on ? 'on' : 'off'}.`);
  await settle(page, log);
}

/** Picks `option` in the dropdown labelled `label`: a native select, or a list that opens on click. */
async function selectOption(page, step, log) {
  const field = scopeOf(page, step).getByRole('combobox', { name: step.label, exact: step.exact ?? false }).filter({ visible: true }).first();
  await field.waitFor({ timeout: Number(step.timeout ?? 60_000) });
  if (await field.evaluate((element) => element.tagName === 'SELECT')) {
    const value = await field.evaluate((element, { option, exact }) => {
      const match = [...element.options].find((candidate) => (exact ? candidate.label.trim() === option : candidate.label.includes(option)));
      return match?.value;
    }, { option: step.option, exact: step.exactOption ?? false });
    if (value === undefined) throw new Error(`The dropdown "${step.label}" has no option "${step.option}".`);
    await field.selectOption(value);
  } else {
    await field.click();
    await page.getByRole('option', { name: step.option, exact: step.exactOption ?? false }).filter({ visible: true }).first().click();
  }
  await settle(page, log);
}

export async function runStep(page, step, baseUrl, log) {
  const timeout = Number(step.timeout ?? 60_000);
  switch (step.do) {
    case 'goto': {
      const answer = await gotoWithRetry(page, routeUrl(baseUrl, step.route), log);
      if (answer?.status() === 404 && step.deadEnd !== true) throw new Error(`FLUJO has no page at ${step.route} (404).`);
      await settle(page, log, { deadEnd: step.deadEnd === true, failOnLoading: step.failOnLoading === true });
      break;
    }
    case 'click':
      await byRole(scopeOf(page, step), step).click({ timeout });
      if (step.settle !== false) await settle(page, log, { failOnLoading: step.failOnLoading === true });
      break;
    case 'fill':
      await scopeOf(page, step).getByLabel(step.label, { exact: step.exact ?? false }).and(page.locator('input, textarea, [contenteditable]')).filter({ visible: true }).first().fill(step.value, { timeout });
      break;
    case 'select':
      await selectOption(page, step, log);
      break;
    case 'check':
    case 'uncheck':
      await setChecked(page, step, step.do === 'check', log);
      break;
    case 'press':
      await page.keyboard.press(step.key);
      if (step.settle !== false) await settle(page, log);
      break;
    case 'scroll-to':
      await byRole(scopeOf(page, step), step).scrollIntoViewIfNeeded({ timeout });
      break;
    case 'wait-for':
      await byRole(scopeOf(page, step), step).waitFor({ timeout });
      break;
    case 'expect-text':
    case 'expect-no-text': {
      const wanted = step.do === 'expect-text';
      await waitUntilTrue(page, async () => normalText(await visibleText(page, step)).includes(normalText(step.text)) === wanted, timeout,
        wanted ? `"${step.text}" did not appear ${step.within ? `in ${step.within.role} "${step.within.name}" ` : 'on the page '}within ${timeout / 1000}s.`
          : `"${step.text}" was still ${step.within ? `in ${step.within.role} "${step.within.name}"` : 'on the page'} after ${timeout / 1000}s.`);
      break;
    }
    case 'expect-state': {
      const target = byRole(scopeOf(page, step), step);
      await waitUntilTrue(page, () => STATE_CHECKS[step.state](target), timeout,
        `The ${step.role} "${step.name}" was not ${step.state} within ${timeout / 1000}s.`);
      break;
    }
    case 'drop-file': {
      // A real drag and drop of a local file onto the element, as a person would do from the file manager.
      const bytes = [...readFileSync(stepFile(step.file))];
      const transfer = await page.evaluateHandle(({ bytes: content, name }) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(content)], name));
        return data;
      }, { bytes, name: path.basename(step.file) });
      const target = byRole(scopeOf(page, step), step);
      for (const type of ['dragenter', 'dragover', 'drop']) await target.dispatchEvent(type, { dataTransfer: transfer });
      await settle(page, log);
      break;
    }
    case 'choose-file': {
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 30_000 }),
        byRole(scopeOf(page, step), step).click(),
      ]);
      await chooser.setFiles(stepFile(step.file));
      await settle(page, log);
      break;
    }
    default:
      await save(page, step.do, step.out, log, { fullPage: step.fullPage !== false });
  }
  log(`✓ ${step.do} ${step.route ?? step.name ?? step.label ?? step.key ?? step.text ?? step.out}`);
}

async function drive(command, positional, options, log) {
  const state = readState();
  const baseUrl = options['base-url'] || state?.baseUrl;
  if (!baseUrl) throw new Error('No instance to drive. Run "launch" first, or pass --base-url.');
  if (new URL(baseUrl).port === '4200' && !options['base-url']) throw new Error('Refusing to drive port 4200 by default.');
  const route = positional[0] || '/';
  const strict = options['fail-on-problems'] === true;
  const viewportOnly = options['viewport-only'] === true;
  const steps = [{ do: 'goto', route, failOnLoading: strict }];
  if (command === 'click') steps.push({ do: 'click', role: options.role, name: options.name, failOnLoading: strict });
  if (command === 'fill') steps.push({ do: 'fill', label: options.label, value: options.value });
  if (command === 'steps') steps.push(...JSON.parse(readFileSync(String(options.file), 'utf8')));
  if (options['must-show']) steps.push({ do: 'expect-text', text: options['must-show'] });
  if (command === 'shot') steps.push({ do: 'shot', out: options.out, fullPage: !viewportOnly });
  if (options['then-shot']) steps.push({ do: 'shot', out: options['then-shot'], fullPage: !viewportOnly });
  if (options['then-aria']) steps.push({ do: 'aria', out: options['then-aria'] });
  validateSteps(steps);

  const browser = await loadChromium();
  const problems = [];
  try {
    const page = await browser.newPage({ viewport: parseViewport(options.viewport), locale: 'en-US' });
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
    });
    for (const step of steps) await runStep(page, step, baseUrl, log);
    if (strict && problems.length) throw new Error(`The page reported a problem:\n${problems.join('\n')}`);
    if (command === 'open') {
      const headings = await page.getByRole('heading').allInnerTexts();
      log(`Title: ${await page.title()}\nURL: ${page.url()}\nHeadings: ${headings.slice(0, 12).join(' | ') || '(none)'}`);
    }
    if (command === 'text') log(await page.locator('body').innerText());
    if (command === 'aria' && !options.out) log(await page.locator('body').ariaSnapshot());
    if (command === 'aria' && options.out) await save(page, 'aria', options.out, log);
  } finally {
    await browser.close();
  }
  for (const problem of problems.slice(0, 20)) log(`! ${problem}`);
  return 0;
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  const { command, positional, options } = parseArgs(argv);
  switch (command) {
    case 'launch': return launch(options, log);
    case 'doctor': return doctor(log);
    case 'warm': return warm(positional, options, log);
    case 'seed': return seed(options, log);
    case 'stop': return stop(log);
    case 'open': case 'text': case 'aria': case 'shot': case 'click': case 'fill': case 'steps':
      if (command === 'shot' && !options.out) throw new Error('shot needs --out FILE.png');
      if (command === 'click' && !(options.role && options.name)) throw new Error('click needs --role and --name');
      if (command === 'fill' && !(options.label && options.value !== undefined)) throw new Error('fill needs --label and --value');
      if (command === 'steps' && !options.file) throw new Error('steps needs --file STEPS.json');
      return drive(command, positional, options, log);
    default:
      log(USAGE);
      return command ? 1 : 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
