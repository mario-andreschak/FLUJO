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
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import nextEnv from '@next/env';
import { bootstrapDirectory, defaultDataDirectory, loadBootstrapEnvironment } from '../scripts/bootstrap-directory.mjs';
import { launcherPort, nextFreePort } from './launcher-port.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Package root is the parent of bin/ — where package.json and the built .next live.
const packageRoot = path.resolve(__dirname, '..');

const argv = process.argv.slice(2);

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
  fs.mkdirSync(usersBootstrapRoot, { recursive: true });
  loadBootstrapEnvironment(usersBootstrapRoot, false, nextEnv.loadEnvConfig);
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
fs.mkdirSync(bootstrapRoot, { recursive: true });
loadBootstrapEnvironment(bootstrapRoot, false, nextEnv.loadEnvConfig);

// --- args -----------------------------------------------------------------
function readPort() {
  const idx = argv.findIndex((a) => a === '--port' || a === '-p');
  if (idx !== -1 && argv[idx + 1]) {
    return argv[idx + 1];
  }
  const eq = argv.find((a) => a.startsWith('--port='));
  if (eq) {
    return eq.slice('--port='.length);
  }
  return process.env.FLUJO_PORT || '4200';
}
let port;
try { port = launcherPort(readPort()); }
catch { invalidPort(); }

// --- data dir --------------------------------------------------------------
// Default writable data location for a packaged install. A git checkout keeps
// data in the repo; the npm package keeps it outside the package (in the
// user's home, or the installer's folder) so upgrades never touch it.
if (!process.env.FLUJO_DATA_DIR || process.env.FLUJO_DATA_DIR.trim().length === 0) {
  process.env.FLUJO_DATA_DIR = defaultDataDir;
}
try {
  const { prepareCanonicalDataRoot } = await import(pathToFileURL(path.join(packageRoot, 'scripts', 'canonical-data-root.mjs')).href);
  process.env.FLUJO_DATA_DIR = prepareCanonicalDataRoot(process.env.FLUJO_DATA_DIR);
} catch (error) {
  console.error(`[FLUJO] Could not create data directory ${process.env.FLUJO_DATA_DIR}:`, error);
  process.exit(1);
}

const { prepareLocalInstance, findLocalInstance, withLocalInstanceHostname, privateStorageFailureStage } = await import(pathToFileURL(path.join(packageRoot, 'scripts', 'local-instance.mjs')).href);

const desktop = process.env.FLUJO_DESKTOP === '1' && typeof process.send === 'function';
const tellDesktop = (message) => new Promise((resolve) => {
  if (!process.connected) resolve();
  else process.send(message, () => resolve());
});
if (desktop) {
  const running = await findLocalInstance({ dataRoot: process.env.FLUJO_DATA_DIR, port });
  if (running) {
    console.log(`[FLUJO] Already running on http://localhost:${running.port}`);
    await tellDesktop({ type: 'flujo:running', url: `http://localhost:${running.port}` });
    process.exit(0);
  }
  const wanted = port;
  port = await nextFreePort(wanted);
  if (port !== wanted) console.log(`[FLUJO] Port ${wanted} is in use by another program; using ${port}.`);
}

// Tell the running server it was installed via npm so it reports the right update mode.
process.env.FLUJO_NPM = '1';
// Keep install-specific paths runtime-only. Built-in MCP configs persist a portable
// `npx --no-install` command and resolve it from this root when each child starts.
process.env.FLUJO_APP_ROOT = packageRoot;
if (!process.env.FLUJO_BASE_URL || process.env.FLUJO_BASE_URL.trim().length === 0) {
  process.env.FLUJO_BASE_URL = `http://127.0.0.1:${port}`;
}

// --- build child-process env, reusing the launcher's single source of truth -
const { buildLaunchEnv, serverNodeArgs } = await import(pathToFileURL(path.join(packageRoot, 'scripts', 'launch-next.mjs')).href);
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
console.log(`[FLUJO] Starting on ${url} [exposure: ${env.FLUJO_EXPOSURE_MODE}]`);
console.log(`[FLUJO] Data directory: ${process.env.FLUJO_DATA_DIR}`);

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
const child = spawn(process.execPath, [...serverNodeArgs(instance.env), nextBin, ...nextArgs], {
  stdio: desktop ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
  cwd: packageRoot,
  env: instance.env,
});
const registered = instance.register(child.pid).catch(() => {
  console.error('[FLUJO] Could not register private local instance discovery.');
});
process.once('exit', instance.cleanup);

let requestedSignal;
let forceKillTimer;
let openerTimer;

function forceTerminateChild() {
  instance.cleanup();
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32' && child.pid !== undefined) {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      return;
    } catch {
      // Fall back to direct child termination below.
    }
  } else if (desktop && process.platform !== 'win32') {
    try {
      process.kill(-process.pid, 'SIGKILL');
      return;
    } catch {
      // Not a process-group leader; fall back to direct child termination.
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // Child exited concurrently.
  }
}

function forwardShutdown(signal) {
  requestedSignal ??= signal;
  instance.cleanup();
  if (openerTimer) clearTimeout(openerTimer);
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill(signal);
  } catch {
    child.kill();
  }
  // A packaged launcher must never leave `next start` orphaned. Give Next a
  // conservative grace period for its own MCP cleanup, then force termination.
  forceKillTimer ??= setTimeout(() => {
    forceTerminateChild();
  }, 10_000);
  forceKillTimer.unref();
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => forwardShutdown(signal));
}

/** Longer than the 20 seconds the server gives its tool servers to close (src/backend/init.ts). */
const DESKTOP_STOP_GRACE_MS = 25_000;

function stopForDesktop() {
  instance.cleanup();
  if (child.exitCode !== null || child.signalCode !== null || forceKillTimer) return;
  if (child.connected) child.send({ type: 'flujo:stop' }, () => {});
  forceKillTimer = setTimeout(() => forceTerminateChild(), DESKTOP_STOP_GRACE_MS);
  forceKillTimer.unref();
}

if (desktop) {
  process.on('message', (message) => { if (message?.type === 'flujo:stop') stopForDesktop(); });
  process.once('disconnect', stopForDesktop);
  void tellDesktop({ type: 'flujo:starting', url });
}

child.on('error', (error) => {
  console.error('[FLUJO] Failed to launch:', error);
  process.exit(1);
});

child.on('exit', async (code, signal) => {
  await registered;
  instance.cleanup();
  if (forceKillTimer) clearTimeout(forceKillTimer);
  const exitSignal = requestedSignal ?? signal;
  // Preserve signal semantics on POSIX after the child is gone. Windows does
  // not support re-raising every POSIX signal, so use the child's exit code.
  if (exitSignal && process.platform !== 'win32') {
    process.removeAllListeners(exitSignal);
    process.kill(process.pid, exitSignal);
    return;
  }
  process.exit(code ?? (signal ? 1 : 0));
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
