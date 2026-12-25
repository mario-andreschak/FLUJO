import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { endProcessTree } from './process-tree.mjs';
import { launcherOf, readChoice, START_AGAIN, versionToStart, writeChoice } from './versions.mjs';

const ASK_AGAIN_MS = 500;
/** Longer than the 25 seconds a launcher gives its server to end (bin/flujo.mjs). */
const STOP_GRACE_MS = 30_000;
const KEPT_OUTPUT = 4_000;

/** Whether the launcher that starts this one is a keeper: then it starts FLUJO again, not this one. */
export const isKept = () => process.env.FLUJO_KEPT === '1' && typeof process.send === 'function';

/** FLUJO has started. One that asks to sign in first counts too; one that cannot read its data does not. @param {string} url */
async function answers(url) {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    return response.status < 500;
  } catch { return false; }
}

/**
 * The Node.js for a version: this one, or the one FLUJO fetched for a version that needs a newer one.
 * @param {string} launcher
 */
async function nodeFor(launcher) {
  const beside = (/** @type {string} */ file) => import(pathToFileURL(path.join(path.dirname(launcher), file)).href);
  try {
    if ((await beside('node-runtime.mjs')).isSupportedNodeRuntime(process.versions.node)) return process.execPath;
    return (await (await beside('node-runtime-update.mjs')).findManagedNode())?.executable ?? process.execPath;
  } catch { return process.execPath; }
}

/**
 * Starts the chosen FLUJO and stays: when it ends with START_AGAIN, the version chosen by then is started. A new version that ends
 * or stays silent before its first answer makes way for the one before, and the choice says so.
 *
 * @param {{
 *   dataRoot: string,
 *   installed: { version: string, build: string, by: import('./versions.mjs').InstalledBy, command: string[] },
 *   environment: NodeJS.ProcessEnv,
 *   port: string,
 *   opensPage: boolean,
 * }} options `installed.command` is what Node.js runs for the installed version.
 * @returns {Promise<{ code: number | null, signal: NodeJS.Signals | null }>} how the last one ended
 */
export async function keep({ dataRoot, installed, environment, port, opensPage }) {
  /** @type {import('node:child_process').ChildProcess | undefined} */
  let running;
  /** @type {NodeJS.Signals | undefined} */
  let stopSignal;
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    process.on(signal, () => {
      stopSignal ??= signal;
      if (process.platform === 'win32') askToStop();
      else running?.kill(signal);
    });
  }
  function askToStop() { if (running?.connected) running.send({ type: 'flujo:stop' }, () => {}); }

  for (let isFirst = true; ; isFirst = false) {
    const { choice, version } = await versionToStart({ dataRoot, installed });
    const patienceMs = version.place ? choice?.isNew?.patienceMs : undefined;
    const launcher = version.place ? launcherOf(dataRoot, version.place) : undefined;
    const command = launcher
      ? [launcher, '--port', port, ...(isFirst && opensPage ? [] : ['--no-open'])]
      : installed.command;
    const child = spawn(launcher ? await nodeFor(launcher) : process.execPath, command, {
      stdio: ['inherit', 'inherit', patienceMs ? 'pipe' : 'inherit', 'ipc'],
      env: environment,
    });
    running = child;
    let said = '';
    child.stderr?.on('data', (/** @type {Buffer} */ chunk) => {
      process.stderr.write(chunk);
      said = (said + chunk).slice(-KEPT_OUTPUT);
    });

    /** @type {{ code: number | null, signal: NodeJS.Signals | null } | undefined} */
    let end;
    const ended = new Promise((resolve) => {
      child.once('error', (error) => { said += error.message; resolve(end = { code: 1, signal: null }); });
      child.once('exit', (code, signal) => resolve(end = { code, signal }));
    });

    if (patienceMs) {
      const url = `http://localhost:${port}/api/init`;
      const until = Date.now() + patienceMs;
      let hasAnswered = false;
      while (!end && !hasAnswered && Date.now() < until) {
        hasAnswered = await answers(url);
        if (!hasAnswered) await Promise.race([ended, delay(ASK_AGAIN_MS)]);
      }
      hasAnswered ||= end?.code === START_AGAIN;
      const now = await readChoice(dataRoot);
      if (hasAnswered && now?.isNew && now.use.place === version.place) await writeChoice(dataRoot, { ...now, isNew: undefined });
      if (!hasAnswered && !stopSignal && now?.other) {
        if (!end) {
          said ||= `No answer for ${Math.round(patienceMs / 60_000)} minutes.`;
          askToStop();
          await Promise.race([ended, delay(STOP_GRACE_MS)]);
          if (!end && child.pid) await endProcessTree(child.pid);
        }
        await ended;
        console.error(`[FLUJO] ${version.version} did not start, so ${now.other.version} starts again.`);
        await writeChoice(dataRoot, { installed: now.installed, use: now.other, failed: { version: version.version, detail: said.trim() } });
        continue;
      }
    }

    await ended;
    const { code, signal } = end ?? { code: 1, signal: null };
    if (code !== START_AGAIN || stopSignal) return { code, signal: stopSignal ?? signal };
  }
}
