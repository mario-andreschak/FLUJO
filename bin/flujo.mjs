#!/usr/bin/env node
/**
 * `flujo` / `npx flujo-ai` entry point (issue #59).
 *
 * Runs a *prebuilt* FLUJO out of the installed npm package — no git clone, no
 * local `next build`. It:
 *   1. Puts user data in ~/.flujo by default (FLUJO_DATA_DIR override honored),
 *      so nothing is written into the read-only package install dir.
 *   2. Marks the install mode as 'npm' (FLUJO_NPM=1) so the update route/UI show
 *      "reinstall the package" instead of a broken git-pull button.
 *   3. Applies the exact same child-process env handling as `npm start` by reusing
 *      buildLaunchEnv() from scripts/launch-next.mjs (single source of truth).
 *   4. Starts Next's own `next start` from the package's bundled node_modules,
 *      with cwd = package root so the packaged `.next` build is found.
 *
 * Flags: --port <n> / FLUJO_PORT (default 4200); --no-open to suppress the
 * browser auto-open; --update-node to authorize a required runtime update.
 *
 * When the person renewed FLUJO, the version they chose lies in the data folder and is started instead (keeper.mjs).
 * That one runs this file too, with FLUJO_KEPT=1 and a message channel, and only starts its server.
 *
 * The desktop app (desktop/) starts this file too, with FLUJO_DESKTOP=1 and a
 * message channel. It is told where FLUJO answers, gets the FLUJO that already
 * serves the same data instead of a second one, and a free port when another
 * program holds the usual one. It asks for a stop with a message, because
 * Windows has no signal that lets a process finish its work first.
 */
import './app-node-runtime-preflight.mjs';
import process from 'node:process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import nextEnv from '@next/env';
import { bootstrapDirectory, defaultDataDirectory, loadBootstrapEnvironment } from '../scripts/bootstrap-directory.mjs';
import { LinkToNowhereError, prepareRealFolder } from '../scripts/canonical-data-root.mjs';
import { isKept, keep } from './keeper.mjs';
import { launcherPort, nextFreePort, portProblem } from './launcher-port.mjs';
import { OWN_MARK } from './process-tree.mjs';
import { loadSaved, leaveOutWhatFailed, whereToStart } from './start-values.mjs';
import { stopServerWithLauncher, withLauncher } from './server-stop.mjs';
import { terminalText } from './terminal-texts.mjs';
import { installedVersion, readJson, START_AGAIN, TRY_AGAIN, versionToStart } from './versions.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Package root is the parent of bin/ — where package.json and the built .next live.
const packageRoot = path.resolve(__dirname, '..');

const argv = process.argv.slice(2);
/** Before any settings file is read: a version started later reads them itself, as they are then. */
const givenEnvironment = { ...process.env };

async function endWithoutFolder(purpose, error) {
  if (!(error instanceof LinkToNowhereError)) console.error(`[FLUJO] Could not open ${purpose}:`, error);
  else {
    console.error(`[FLUJO] ${error.message}`);
    const { link, target } = error;
    await new Promise((resolve) => { if (process.connected) process.send({ type: 'flujo:linkToNowhere', link, target }, resolve); else resolve(); });
  }
  return process.exit(1);
}

async function prepareSettingsFolder(directory) {
  try { prepareRealFolder(directory); }
  catch (error) { await endWithoutFolder(`the settings folder ${directory}`, error); }
}

// Where data lives when FLUJO_DATA_DIR is not set: ~/.flujo, or the folder an
// installer chose (the Windows installer keeps data in its install folder).
let defaultDataDir;
try { defaultDataDir = defaultDataDirectory(path.join(os.homedir(), '.flujo')); }
catch (error) {
  console.error(`[FLUJO] ${error.message}`);
  process.exit(1);
}

// `flujo users …` manages multi-user sign-in on this machine and exits; it
// never starts the server. See scripts/accounts-cli.mjs.
if (argv[0] === 'users') {
  const usersBootstrapRoot = bootstrapDirectory(path.join(os.homedir(), '.flujo'));
  await prepareSettingsFolder(usersBootstrapRoot);
  loadSaved({ directory: usersBootstrapRoot, load: () => loadBootstrapEnvironment(usersBootstrapRoot, false, nextEnv.loadEnvConfig), given: givenEnvironment });
  const { runAccountsCli } = await import(pathToFileURL(path.join(packageRoot, 'scripts', 'accounts-cli.mjs')).href);
  process.exit(await runAccountsCli(argv.slice(1), {
    defaultDataDir: process.env.FLUJO_DATA_DIR?.trim() || defaultDataDir,
  }));
}

// Validate explicit options before loading settings or touching user storage.
const noOpen = argv.includes('--no-open');
function invalidPort() {
  console.error('[FLUJO] Invalid port. Use an integer from 1 to 65535.');
  process.exit(1);
}
for (let index = 0; index < argv.length; index += 1) {
  const argument = argv[index];
  if (argument === '--no-open') continue;
  let requestedPort;
  if (argument === '--port' || argument === '-p') requestedPort = argv[++index];
  else if (argument.startsWith('--port=')) requestedPort = argument.slice('--port='.length);
  else {
    console.error('[FLUJO] Unknown option. Use flujo --port 4200 or flujo --no-open.');
    process.exit(1);
  }
  try { launcherPort(requestedPort); }
  catch { invalidPort(); }
}

// The package installation is read-only. Load the standard Next.js dotenv
// stack from the stable writable bootstrap directory before reading port/data
// settings, so launcher-level variables work exactly like server-level ones.
const bootstrapRoot = bootstrapDirectory(path.join(os.homedir(), '.flujo'));
await prepareSettingsFolder(bootstrapRoot);

const { prepareLocalInstance, findLocalInstance, withLocalInstanceHostname, privateStorageFailureStage } = await import(pathToFileURL(path.join(packageRoot, 'scripts', 'local-instance.mjs')).href);

function portArgument() {
  const index = argv.findIndex((argument) => argument === '--port' || argument === '-p');
  return index === -1 ? argv.find((argument) => argument.startsWith('--port='))?.slice('--port='.length) : argv[index + 1];
}

const desktop = process.env.FLUJO_DESKTOP === '1' && typeof process.send === 'function';
const kept = !desktop && isKept();

const loadSettings = () => loadBootstrapEnvironment(bootstrapRoot, false, (directory, dev) => nextEnv.loadEnvConfig(directory, dev, undefined, true));

// The npm package keeps its data outside the package, so upgrades never touch it. A keeper has asked already and tells the place.
const where = () => whereToStart({
  directory: bootstrapRoot, load: loadSettings, given: givenEnvironment, givenPort: portArgument(), usualFolder: defaultDataDir,
  isRunning: (dataRoot) => findLocalInstance({ dataRoot }),
});
let place;
try { place = await where(); }
catch (error) { await endWithoutFolder(`the data folder ${process.env.FLUJO_DATA_DIR || defaultDataDir}`, error); }
const start = kept && givenEnvironment.FLUJO_START ? JSON.parse(givenEnvironment.FLUJO_START) : place.start;
const whatWorks = await leaveOutWhatFailed({ directory: bootstrapRoot, given: givenEnvironment });
let { port } = place;
try { port = launcherPort(port); }
catch { invalidPort(); }
process.env.FLUJO_DATA_DIR = place.dataRoot;

/** Ends as the FLUJO it stands for: on Mac and Linux with the same signal, on Windows with a number. */
function endAs({ code, signal }) {
  if (!signal || process.platform === 'win32') process.exit(code ?? (signal ? 1 : 0));
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
  return new Promise(() => {});
}

/** `npx` starts a stored copy, the Windows setup (scripts/install.ps1) the one in `app` of its folder. */
async function installedBy() {
  if (packageRoot.split(path.sep).includes('_npx')) {
    const asked = (await readJson(path.join(packageRoot, '..', '..', 'package.json')))?._npx?.packages;
    return { by: 'npx', isLeftToNpx: !asked?.some((name) => name.startsWith('flujo-ai@')) };
  }
  const setupFolder = process.env.FLUJO_HOME;
  return { by: setupFolder && packageRoot.startsWith(path.join(setupFolder, 'app') + path.sep) ? 'setup' : 'npm' };
}

let startAgain;
if (!desktop && !kept) {
  const installed = {
    ...installedVersion(packageRoot), ...await installedBy(), command: [fileURLToPath(import.meta.url), '--no-open'],
  };
  const toldByKeeper = { FLUJO_KEPT: '1', FLUJO_INSTALLED_BY: installed.by, FLUJO_INSTALLED_BUILD: installed.build };
  Object.assign(process.env, toldByKeeper);
  const dataRoot = process.env.FLUJO_DATA_DIR;
  startAgain = (opensPage) => keep({ where, installed, environment: { ...givenEnvironment, ...toldByKeeper }, opensPage });
  if ((await versionToStart({ dataRoot, installed })).version.place) await endAs(await startAgain(!noOpen));
}

const tellDesktop = (message) => new Promise((resolve) => {
  if (!process.connected) resolve();
  else process.send(message, () => resolve());
});
const problem = await portProblem(port);
if (desktop || problem) {
  const running = await findLocalInstance({ dataRoot: process.env.FLUJO_DATA_DIR });
  if (running) {
    const url = `http://localhost:${running.port}`;
    console.log(terminalText('alreadyRuns', { url }));
    await tellDesktop({ type: 'flujo:running', url });
    process.exit(0);
  }
  const wanted = port;
  port = problem ? await nextFreePort(wanted) : wanted;
  if (!desktop) {
    console.error(terminalText(problem === 'notAllowed' ? 'portNotAllowed' : 'portTaken', { port: wanted, free: port }));
    process.exit(1);
  }
  if (port !== wanted) console.log(`[FLUJO] Port ${wanted} ${problem === 'notAllowed' ? 'is kept for the administrator' : 'is in use by another program'}; using ${port}.`);
}

// Tell the running server it was installed via npm so it reports the right update mode. A Git copy that renewed itself
// starts its new version, which is built from source, with this file too.
if (kept && fs.existsSync(path.join(packageRoot, '.git'))) delete process.env.FLUJO_NPM;
else process.env.FLUJO_NPM = '1';
// Keep install-specific paths runtime-only. Built-in MCP configs persist a portable
// `npx --no-install` command and resolve it from this root when each child starts.
process.env.FLUJO_APP_ROOT = packageRoot;
const leftOut = [...start.leftOut, ...whatWorks.leftOut];
for (const { name, value } of leftOut) console.warn(terminalText('leftOut', { name, value }));
process.env.FLUJO_START = JSON.stringify({ ...start, port, leftOut });
if (!process.env.FLUJO_BASE_URL || process.env.FLUJO_BASE_URL.trim().length === 0) {
  process.env.FLUJO_BASE_URL = `http://127.0.0.1:${port}`;
}

// --- build child-process env, reusing the launcher's single source of truth -
const { buildLaunchEnv, productionNodeArgs } = await import(pathToFileURL(path.join(packageRoot, 'scripts', 'launch-next.mjs')).href);
const { applyExposureRuntimeEnv, withExposureHostname } = await import(
  pathToFileURL(path.join(packageRoot, 'scripts', 'exposure-mode.mjs')).href
);
const env = applyExposureRuntimeEnv(buildLaunchEnv(process.env), packageRoot);

// --- resolve Next's own CLI from the package's bundled node_modules ---------
// Never rely on a `next` on the user's PATH — run the exact version this package
// was built against.
let nextBin;
try {
  nextBin = require.resolve('next/dist/bin/next');
} catch (error) {
  console.error('[FLUJO] Could not locate the bundled Next.js binary. The package install may be corrupt.', error);
  process.exit(1);
}

const url = `http://localhost:${port}`;
console.log(terminalText('starting', { version: installedVersion(packageRoot).version }));

const nextArgs = withLocalInstanceHostname(withExposureHostname(['start', '-p', String(port)], env), env);
let instance;
try { instance = await prepareLocalInstance({ env, args: nextArgs, appRoot: packageRoot }); }
catch (error) {
  const stage = privateStorageFailureStage(error);
  console.error(`[FLUJO] Could not prepare a private local instance.${stage ? ` Storage stage: ${stage}.` : ''}`);
  process.exit(1);
}
// Windows source guards inspect many independent paths. Set the native I/O
// pool before starting Node; preserve an operator's explicit configuration.
if (process.platform === 'win32' && !instance.env.UV_THREADPOOL_SIZE) {
  instance.env.UV_THREADPOOL_SIZE = '16';
}
const startedAt = Date.now();
const launched = withLauncher();
const child = spawn(process.execPath, [...productionNodeArgs(instance.env), nextBin, ...nextArgs], {
  stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  cwd: packageRoot,
  env: { ...instance.env, ...launched },
});
const registered = instance.register(child.pid).catch(() => {
  console.error('[FLUJO] Could not register private local instance discovery.');
});
process.once('exit', instance.cleanup);

let openerTimer;
const stopping = stopServerWithLauncher(child, {
  startedAt, run: launched[OWN_MARK], dataRoot: process.env.FLUJO_DATA_DIR, hearsMessages: desktop || kept,
  onStop: () => { instance.cleanup(); clearTimeout(openerTimer); },
});
if (desktop) {
  void tellDesktop({ type: 'flujo:starting', url });
  child.on('message', (message) => { if (['flujo:notSaved', 'flujo:startWithComputer'].includes(message?.type)) void tellDesktop(message); });
}

child.on('error', (error) => {
  console.error('[FLUJO] Failed to launch:', error);
  process.exit(1);
});

child.on('exit', async (code, signal) => {
  await registered;
  instance.cleanup();
  clearTimeout(openerTimer);
  await stopping.ended();
  const askedBy = stopping.askedBy();
  const isTriedAgain = code !== START_AGAIN && !stopping.wasAsked() && await whatWorks.noteFailure().catch(() => false);
  if (askedBy || (code !== START_AGAIN && !isTriedAgain)) await endAs({ code, signal: askedBy ?? signal });
  else await endAs(startAgain ? await startAgain(false) : { code: isTriedAgain ? TRY_AGAIN : START_AGAIN, signal: null });
});

// --- browser auto-open (best-effort) ---------------------------------------
if (!noOpen) {
  const openCommand =
    process.platform === 'win32' ? { cmd: 'cmd', args: ['/c', 'start', '""', url] }
    : process.platform === 'darwin' ? { cmd: 'open', args: [url] }
    : { cmd: 'xdg-open', args: [url] };
  // Give `next start` a moment to bind the port before opening the browser.
  openerTimer = setTimeout(() => {
    try {
      const opener = spawn(openCommand.cmd, openCommand.args, { stdio: 'ignore', detached: true });
      opener.on('error', () => { /* no browser / headless — ignore */ });
      opener.unref();
    } catch {
      /* best-effort only */
    }
  }, 2000);
  openerTimer.unref();
}
