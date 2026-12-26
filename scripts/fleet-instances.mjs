// Throwaway FLUJOs for the Fleet checks (#1883, #1888): start one from this checkout, wait until its fleet answers,
// call it, and stop it again with its temporary data folder. Used by fleet-two-machines.mjs and fleet-ui-real.mjs.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, open, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, instanceEnv, waitForExit } from './flujo-drive.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OWNER_WRITE = { 'content-type': 'application/json', 'x-flujo-owner-action': '1' };

export const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** A seal secret shared by the FLUJOs of one check, so they can seal what they send each other. */
export const newSealSecret = () => randomBytes(32).toString('base64url');

/** One HTTP call with an explicit Host header (Node does not resolve *.localhost everywhere). */
export function call(port, pathname, { method = 'GET', host, headers = {}, body, timeoutMs = 900_000 } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port, path: pathname, method,
      headers: { host: host ?? `127.0.0.1:${port}`, ...headers, ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}) },
      timeout: timeoutMs,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text, json });
      });
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error(`${method} ${pathname} on port ${port} took longer than ${timeoutMs / 1000} s`)));
    request.on('error', reject);
    request.end(body);
  });
}

/**
 * Starts a FLUJO from this checkout on a free port with its own temporary data folder (in `dataParent`, else the
 * system's temporary folder). `mode` is `dev` or `start` (`start` needs a production build). `extraEnv(port)` adds
 * variables, for example the address it gives others; `prepare(dataDir)` fills the data folder before FLUJO starts.
 * `root` starts another FLUJO instead of this checkout, for example an installed `flujo-ai` package (start mode only).
 */
export async function startInstance(name, { mode, proofDir, sealSecret, extraEnv = () => ({}), dataParent, prepare, root = ROOT }) {
  const port = await freePort();
  const dataDir = await mkdtemp(path.join(dataParent ?? os.tmpdir(), `flujo-fleet-check-${name}-`));
  try {
    await prepare?.(dataDir);
  } catch (error) {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    throw error;
  }
  const distDir = mode === 'dev' ? `.next-fleet-check-${name}-${port}` : undefined;
  const logFile = path.join(proofDir, `instance-${name}.log`);
  const env = {
    ...instanceEnv(process.env, { dataDir, port }, () => undefined),
    FLUJO_FLEET_SEAL_SECRET: sealSecret,
    ...(distDir ? { FLUJO_NEXT_DIST_DIR: distDir } : {}),
    ...extraEnv(port),
  };
  const nextArgs = mode === 'dev' ? ['dev', '--webpack', '-p', String(port), '-H', '127.0.0.1'] : ['start', '-p', String(port), '-H', '127.0.0.1'];
  const instance = {
    name, port, dataDir, distDir, baseUrl: `http://127.0.0.1:${port}`,
    async launch() {
      const log = await open(logFile, 'a');
      instance.child = spawn(process.execPath, ['scripts/launch-next.mjs', ...nextArgs], {
        cwd: root, env, detached: process.platform !== 'win32', stdio: ['ignore', log.fd, log.fd], windowsHide: true,
      });
      instance.pid = instance.child.pid;
      await log.close();
      console.log(`started ${name}: ${instance.baseUrl} (pid ${instance.pid}, data ${dataDir}, log ${logFile})`);
    },
  };
  await instance.launch();
  return instance;
}

/** Ends a FLUJO, with `SIGKILL` as a crash does. Its data stays, and `instance.launch()` starts it again on the same port. */
export async function endInstance(instance, signal = 'SIGKILL') {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(instance.pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(-instance.pid, signal); } catch { /* already gone */ }
  await waitForExit(instance.pid);
}

/** Stops a FLUJO started by `startInstance` and removes its data folder (and its dev build folder). */
export async function stopInstance(instance) {
  await endInstance(instance, 'SIGTERM');
  await rm(instance.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  if (instance.distDir) await rm(path.join(ROOT, instance.distDir), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}

/** Waits until the instance answers its fleet card (the route compiles on first use in dev mode). */
export async function waitReady(instance, readyMs) {
  const started = Date.now();
  let last = '';
  while (Date.now() - started < readyMs) {
    if (instance.child.exitCode !== null) throw new Error(`${instance.name} stopped with exit code ${instance.child.exitCode}; see its log`);
    try {
      const answer = await call(instance.port, '/api/fleet/protocol/card', { timeoutMs: 120_000 });
      if (answer.status === 200 && answer.json?.card?.machineId) return answer.json.card;
      last = `${answer.status} ${answer.text.slice(0, 200)}`;
    } catch (error) {
      last = error.message;
    }
    await pause(2_000);
  }
  throw new Error(`${instance.name} did not answer within ${readyMs / 60_000} minutes: ${last}`);
}

/** Stops every instance when this process is asked to stop (Ctrl+C, a closed terminal), then exits. */
export function stopOnSignal(instances) {
  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${signal}: stopping ${instances.length} FLUJO(s)`);
    await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => console.log(`! could not fully stop ${instance.name}: ${error.message}`))));
    process.exit(130);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { void stop(signal); });
}
