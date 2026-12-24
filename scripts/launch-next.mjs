#!/usr/bin/env node
/**
 * Launches Next.js with TLS settings that let FLUJO connect to MCP servers whose
 * certificates are signed by a custom/private (enterprise) CA.
 *
 * Node.js does NOT trust the operating system's certificate store by default, which is
 * why a streamable-HTTP MCP server over HTTPS with a corporate CA fails with
 * "unable to verify the first certificate" even though `curl` works. This launcher:
 *
 *   1. Adds `--use-system-ca` to NODE_OPTIONS (on Node versions that support it) so Node
 *      trusts the OS certificate store — the same store `curl` uses.
 *   2. Maps the friendlier FLUJO_EXTRA_CA_CERTS env var to NODE_EXTRA_CA_CERTS so a
 *      specific PEM CA bundle can be trusted without touching the OS store.
 *
 * Both settings propagate to every Node child process Next spawns (including the server),
 * because NODE_OPTIONS / NODE_EXTRA_CA_CERTS are read at process startup.
 * The launcher also forces npm's `include=dev` config into that process tree. Production
 * Next sets NODE_ENV=production, which otherwise makes a plain `npm install` omit the
 * devDependencies that source-built MCP servers need (TypeScript, bundlers, etc.).
 *
 * The TLS/CA logic is exported as `buildLaunchEnv()` so the npm-package bin wrapper
 * (bin/flujo.mjs, issue #59) reuses it verbatim instead of duplicating it.
 */
import '../bin/app-node-runtime-preflight.mjs';
import { spawn } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import nextEnv from '@next/env';
import { loadBootstrapEnvironment } from './bootstrap-directory.mjs';
import { applyExposureRuntimeEnv, withExposureHostname } from './exposure-mode.mjs';
import { prepareLocalInstance, withLocalInstanceHostname, privateStorageFailureStage } from './local-instance.mjs';
import { withScaledHeap } from '../bin/node-heap.mjs';

const require = createRequire(import.meta.url);
const { loadEnvConfig } = nextEnv;

/** Load standard Next.js dotenv files before FLUJO reads launcher-level values. */
export function loadLaunchEnvironment(directory, dev = false) {
  return loadBootstrapEnvironment(directory, dev, loadEnvConfig);
}

/**
 * Return a copy of `baseEnv` with FLUJO's child-process settings applied:
 *  - NODE_OPTIONS gains `--use-system-ca` on Node versions that support it.
 *  - FLUJO_EXTRA_CA_CERTS is mirrored to NODE_EXTRA_CA_CERTS.
 *  - npm is configured to include devDependencies for source-built MCP servers.
 *  - Next.js leaves SIGINT and SIGTERM to FLUJO's own shutdown (src/backend/init.ts). With its own handlers it ends
 *    the process as soon as no request is open, while FLUJO still stops its tool servers and saves.
 * Pure apart from a one-time informational log on older Node builds.
 */
export function buildLaunchEnv(baseEnv = process.env) {
  const env = { ...baseEnv };

  // npm reads configuration from npm_config_* environment variables. `include=dev`
  // takes precedence over NODE_ENV=production's implicit `omit=dev`, making `npm start`
  // behave like `npm run dev` when FLUJO installs/builds an MCP server. Remove all case
  // variants first because Windows child-process environments are case-insensitive.
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'npm_config_include') delete env[key];
  }
  env.npm_config_include = 'dev';
  env.NEXT_MANUAL_SIG_HANDLE = 'true';

  // Detect support empirically instead of sniffing the version number. This Set is the
  // authoritative list of flags THIS Node binary accepts inside NODE_OPTIONS, so it is
  // correct across versions, platforms, and nightly/RC builds — and it guarantees we never
  // inject a flag that Node would then reject at startup with a scary error.
  const supportsSystemCa = process.allowedNodeEnvironmentFlags.has('--use-system-ca');

  if (supportsSystemCa && !/--use-system-ca/.test(env.NODE_OPTIONS || '')) {
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ` : ''}--use-system-ca`;
  } else if (!supportsSystemCa && !env.NODE_EXTRA_CA_CERTS && !env.FLUJO_EXTRA_CA_CERTS) {
    // Not an error — older Node simply lacks the flag and falls back to Node's bundled CAs.
    // Only surface this (as info, not a warning) when no CA bundle is already configured,
    // so it never looks alarming on the happy path.
    console.log(
      `[FLUJO] Node ${process.versions.node} has no --use-system-ca flag; using Node's bundled CAs. ` +
      `If an MCP server uses a private/corporate CA, set FLUJO_EXTRA_CA_CERTS (or NODE_EXTRA_CA_CERTS) ` +
      `to your CA file before starting FLUJO.`
    );
  }

  // Convenience alias so users don't have to remember the exact Node env var name.
  if (env.FLUJO_EXTRA_CA_CERTS && !env.NODE_EXTRA_CA_CERTS) {
    env.NODE_EXTRA_CA_CERTS = env.FLUJO_EXTRA_CA_CERTS;
  }

  return env;
}

const ASYNC_CONTEXT_FRAME = '--experimental-async-context-frame';

/**
 * Node arguments for the FLUJO server process itself (#757). Node 22 keeps
 * AsyncLocalStorage values with async hooks that run for every promise; in a
 * burst of 300 chats they cost more time than the chats did. Node 24 keeps them
 * in async context frames by default, and Node 22 has the same code behind a
 * flag. A choice already made in NODE_OPTIONS wins. These are arguments, not
 * NODE_OPTIONS, so a child process started with another Node never sees a flag
 * it may not know.
 */
export function serverNodeArgs(env = process.env, allowed = process.allowedNodeEnvironmentFlags) {
  return allowed.has(ASYNC_CONTEXT_FRAME) && !/async-context-frame/.test(env.NODE_OPTIONS || '') ? [ASYNC_CONTEXT_FRAME] : [];
}

/**
 * Development compiles FLUJO's pages in the server process and needs more than Node's 2 GB
 * default on computers with less than 15 GB of memory (#1441), so `dev` gets a heap that
 * follows the machine. Other commands and a heap already set in NODE_OPTIONS stay as they are.
 */
export function withDevelopmentHeap(env, args) {
  return args[0] === 'dev' ? { ...env, NODE_OPTIONS: withScaledHeap(env.NODE_OPTIONS) } : env;
}

function portFromNextArgs(args) {
  const index = args.findIndex((arg) => arg === '--port' || arg === '-p');
  if (index !== -1 && args[index + 1]) return args[index + 1];
  const inline = args.find((arg) => arg.startsWith('--port='));
  return inline?.slice('--port='.length) || process.env.FLUJO_PORT || '4200';
}

function withPort(args) {
  const hasPort = args.some((arg, index) =>
    arg === '--port'
    || arg === '-p'
    || arg.startsWith('--port=')
    || (index > 0 && (args[index - 1] === '--port' || args[index - 1] === '-p')),
  );
  return hasPort ? [...args] : [...args, '-p', portFromNextArgs(args)];
}

/** Forward native launcher shutdown and remove only this launch's registration. */
export function forwardNextShutdown(child, instance, registered, { parent = process, graceMs = 10_000 } = {}) {
  let requestedSignal;
  let forceKillTimer;
  const forwardShutdown = (signal) => {
    requestedSignal ??= signal;
    instance.cleanup();
    if (child.exitCode !== null || child.signalCode !== null) return;
    try { child.kill(signal); } catch { child.kill(); }
    forceKillTimer ??= setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, graceMs);
    forceKillTimer.unref();
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) parent.on(signal, () => forwardShutdown(signal));
  parent.once('exit', instance.cleanup);
  child.on('exit', async (code, signal) => {
    await registered;
    instance.cleanup();
    if (forceKillTimer) clearTimeout(forceKillTimer);
    const exitSignal = requestedSignal ?? signal;
    if (exitSignal && parent.platform !== 'win32') {
      parent.removeAllListeners(exitSignal);
      parent.kill(parent.pid, exitSignal);
      return;
    }
    parent.exit(code ?? (exitSignal ? 1 : 0));
  });
}

/** Spawn `next <passthroughArgs>` with the TLS-configured env and forward its exit. */
async function launchNext(passthroughArgs) {
  const runtimeEnvDirectory = process.env.FLUJO_CONTAINER ? '/app/data' : process.cwd();
  loadLaunchEnvironment(runtimeEnvDirectory, passthroughArgs[0] === 'dev');
  const baseEnv = {
    ...process.env,
    FLUJO_APP_ROOT: process.env.FLUJO_APP_ROOT || process.cwd(),
    FLUJO_BASE_URL: process.env.FLUJO_BASE_URL || `http://127.0.0.1:${portFromNextArgs(passthroughArgs)}`,
  };
  if (passthroughArgs[0] === 'dev') {
    // A source checkout copies its bundled MCP packages into every new workspace.
    const { ensureBundledMcpBuilt } = require('./bundled-mcp-build.cjs');
    await ensureBundledMcpBuilt(baseEnv.FLUJO_APP_ROOT, { log: (line) => console.log(`[FLUJO] ${line}`) });
  }
  const env = applyExposureRuntimeEnv(withDevelopmentHeap(buildLaunchEnv(baseEnv), passthroughArgs), process.cwd());
  const nextArgs = withLocalInstanceHostname(withExposureHostname(withPort(passthroughArgs), env), env);
  const instance = await prepareLocalInstance({ env, args: nextArgs });

  const tlsSummary = [
    env.NODE_OPTIONS ? `NODE_OPTIONS="${env.NODE_OPTIONS}"` : null,
    env.NODE_EXTRA_CA_CERTS ? `NODE_EXTRA_CA_CERTS="${env.NODE_EXTRA_CA_CERTS}"` : null,
  ].filter(Boolean).join(', ');
  console.log(
    `[FLUJO] Starting next ${nextArgs.join(' ')} [exposure: ${env.FLUJO_EXPOSURE_MODE}]`
    + `${tlsSummary ? ` (${tlsSummary})` : ''}`
  );

  // Resolve Next's own CLI from node_modules and run it with the current Node binary.
  // Never rely on a `next` on PATH: npm injects node_modules/.bin into PATH for `npm run`
  // scripts, but this launcher is also invoked directly (e.g. the Docker CMD), where that
  // PATH entry is absent and `spawn('next')` fails with ENOENT. Resolving the JS entry and
  // spawning `node <entry>` works identically on every platform and needs no shell.
  let nextBin;
  try {
    nextBin = require.resolve('next/dist/bin/next');
  } catch (error) {
    console.error('[FLUJO] Could not locate the Next.js binary in node_modules. Run `npm install` first.', error);
    process.exit(1);
  }

  const child = spawn(process.execPath, [...serverNodeArgs(instance.env), nextBin, ...nextArgs], {
    stdio: 'inherit',
    env: instance.env,
  });
  const registered = instance.register(child.pid).catch(() => {
    console.error('[FLUJO] Could not register private local instance discovery.');
  });
  forwardNextShutdown(child, instance, registered);

  child.on('error', error => {
    console.error('[FLUJO] Failed to launch next:', error);
    process.exit(1);
  });

}

// Only launch when run directly (`node scripts/launch-next.mjs start -p 4200`), not when
// imported for buildLaunchEnv (bin/flujo.mjs). Everything after the script name is the
// Next.js command, e.g. ["start", "-p", "4200"].
const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  launchNext(process.argv.slice(2)).catch((error) => {
    const stage = privateStorageFailureStage(error);
    console.error(`[FLUJO] Could not prepare a private local instance.${stage ? ` Storage stage: ${stage}.` : ''}`);
    process.exitCode = 1;
  });
}
