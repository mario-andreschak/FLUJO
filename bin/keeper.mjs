import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { endProcessTree } from './process-tree.mjs';
import { launcherOf, readChoice, START_AGAIN, TRY_AGAIN, versionToStart, writeChoice } from './versions.mjs';

const ASK_AGAIN_MS = 500;
/** Each error is a whole new try of FLUJO to read its data, and there is a longer pause after each. */
const TRIES = 5;
/** Longer than the 25 seconds a launcher gives its server to end (bin/server-stop.mjs). */
const STOP_GRACE_MS = 30_000;
const KEPT_OUTPUT = 4_000;

/** Whether the launcher that starts this one is a keeper: then it starts FLUJO again, not this one. */
export const isKept = () => process.env.FLUJO_KEPT === '1' && typeof process.send === 'function';

/**
 * Whether FLUJO has started, or why it cannot read its data. One that asks to sign in first has started too.
 * @param {string} url @returns {Promise<{ hasStarted?: boolean, error?: string }>} nothing while it does not answer
 */
async function ask(url) {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const said = await response.text();
    return response.status < 500 ? { hasStarted: true } : { error: said || `HTTP ${response.status}` };
  } catch { return {}; }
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
 * or stays silent before its first answer, or cannot read its data, makes way for the one before, and the choice says so. When it
 * ends with TRY_AGAIN, it gets another try first and is as new as before.
 * A choice that cannot be saved counts all the same: which FLUJO runs never depends on the disk taking it.
 *
 * @param {{
 *   where: () => Promise<{ dataRoot: string, port: string, start?: import('./start-values.mjs').Start }>,
 *   installed: import('./versions.mjs').Installed & { command: string[] },
 *   environment: NodeJS.ProcessEnv,
 *   opensPage: boolean,
 * }} options `where` is asked before every start, because the person can choose another place meanwhile. `installed.command` is what Node.js runs for the installed version.
 * @returns {Promise<{ code: number | null, signal: NodeJS.Signals | null }>} how the last one ended
 */
export async function keep({ where, installed, environment, opensPage }) {
  /** @type {import('node:child_process').ChildProcess | undefined} */
  let running;
  /** @type {NodeJS.Signals | undefined} */
  let stopSignal;
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    process.on(signal, () => {
      stopSignal ??= signal;
      if (process.platform === 'win32') askToStop(signal);
      else running?.kill(signal);
    });
  }
  function askToStop(/** @type {NodeJS.Signals | undefined} */ signal = undefined) { if (running?.connected) running.send({ type: 'flujo:stop', signal }, () => {}); }

  async function save(/** @type {string} */ dataRoot, /** @type {import('./versions.mjs').Choice} */ choice) {
    await writeChoice(dataRoot, choice).catch((error) => {
      console.error(`[FLUJO] FLUJO runs, but which version starts next could not be saved: ${error.message}`);
    });
  }

  /** @type {import('./versions.mjs').Choice | undefined} */
  let chosenHere;
  for (let isFirst = true; ; isFirst = false) {
    const { dataRoot, port, start } = await where();
    const { choice, version } = await versionToStart({ dataRoot, installed, choice: chosenHere });
    chosenHere = undefined;
    const patienceMs = choice?.isNew?.patienceMs;
    const launcher = version.place ? launcherOf(dataRoot, version.place) : undefined;
    const command = [...(launcher ? [launcher, ...(isFirst && opensPage ? [] : ['--no-open'])] : installed.command), '--port', port];
    const node = launcher ? await nodeFor(launcher) : process.execPath;
    if (stopSignal) return { code: null, signal: stopSignal };
    const child = spawn(node, command, {
      stdio: ['inherit', 'inherit', patienceMs ? 'pipe' : 'inherit', 'ipc'],
      env: { ...environment, FLUJO_DATA_DIR: dataRoot, ...(start && { FLUJO_START: JSON.stringify(start) }) },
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
      /** @type {Awaited<ReturnType<typeof ask>>} */
      let answer = {};
      for (let errors = 0; !end && !answer.hasStarted && errors < TRIES && Date.now() < until;) {
        answer = await ask(url);
        if (answer.error) errors += 1;
        if (!answer.hasStarted && errors < TRIES) await Promise.race([ended, delay(ASK_AGAIN_MS * 2 ** errors)]);
      }
      const hasStarted = answer.hasStarted || end?.code === START_AGAIN;
      const now = await readChoice(dataRoot) ?? choice;
      if (hasStarted && now?.isNew && now.use.place === version.place) await save(dataRoot, { ...now, isNew: undefined });
      if (!hasStarted && !stopSignal && now?.other && end?.code !== TRY_AGAIN) {
        if (!end) {
          said = [said, answer.error].filter(Boolean).join('\n') || `No answer for ${Math.round(patienceMs / 60_000)} minutes.`;
          askToStop();
          await Promise.race([ended, delay(STOP_GRACE_MS)]);
          if (!end && child.pid) await endProcessTree(child.pid);
          await ended;
        }
        if (!stopSignal) {
          console.error(`[FLUJO] ${version.version} did not start, so ${now.other.version} starts again.`);
          const isBack = now.isNew?.isBack;
          chosenHere = {
            installed: now.installed, use: now.other, other: isBack ? now.use : undefined,
            failed: { version: version.version, detail: said.trim(), isBack },
          };
          await save(dataRoot, chosenHere);
          continue;
        }
      }
    }

    await ended;
    const { code, signal } = end ?? { code: 1, signal: null };
    if ((code !== START_AGAIN && code !== TRY_AGAIN) || stopSignal) return { code, signal: stopSignal ?? signal };
  }
}
