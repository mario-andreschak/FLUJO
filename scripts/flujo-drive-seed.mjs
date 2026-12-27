// Fills a throwaway FLUJO with realistic data for `flujo-drive seed` and brings the AI models and connected apps that
// data talks to (scripts/lots-of-data). It touches only data folders that flujo-drive made itself.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAND_IN_MODELS } from './first-journey/stub-model.mjs';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const NOTE = 'flujo-drive.json';
export const SEED_SIZES = ['little', 'much', 'huge'];

/** What flujo-drive wrote about a data folder it made, or undefined for any other folder. */
export function readNote(dataDir) {
  try {
    const note = JSON.parse(readFileSync(path.join(dataDir, NOTE), 'utf8'));
    return note?.madeBy === 'flujo-drive' ? note : undefined;
  } catch {
    return undefined;
  }
}

export function writeNote(dataDir, note = {}) {
  writeFileSync(path.join(dataDir, NOTE), `${JSON.stringify({ madeBy: 'flujo-drive', ...note }, null, 2)}\n`);
}

/** Makes a missing or empty folder flujo-drive's own. A folder that holds anything else stays as it is. */
export function claimDataDir(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  if (readdirSync(dataDir).length === 0) writeNote(dataDir);
}

/** Only a folder that flujo-drive made and never filled: anything else may be real data, or data that would mix. */
export function assertFillable(dataDir) {
  const note = readNote(dataDir);
  const instead = 'or give --data-dir a folder that does not exist yet.';
  if (!note) throw new Error(`${dataDir} was not made by flujo-drive, so it may hold somebody's real data and is left alone. Run "launch" first, ${instead}`);
  if (note.seeded) throw new Error(`${dataDir} was seeded before (${note.seeded.size}, number ${note.seeded.seed}). Run "stop", then "launch" without --data-dir for an empty one, ${instead}`);
}

export function seedRequest(options, now = new Date()) {
  const fixture = options.fixture;
  if (fixture && fixture !== 'documentation') throw new Error(`--fixture must be documentation, not "${fixture}".`);
  const size = options.size ?? 'little';
  if (!fixture && !SEED_SIZES.includes(size)) throw new Error(`--size must be ${SEED_SIZES.join(', ')}, not "${size}".`);
  const seed = Number(options.seed ?? 1);
  if (!Number.isSafeInteger(seed)) throw new Error(`--seed must be a whole number, not "${options.seed}".`);
  const today = options.today ?? now.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || Number.isNaN(Date.parse(today))) throw new Error(`--today must look like 2026-12-23, not "${today}".`);
  return fixture ? { fixture, seed, today } : { size, seed, today };
}

/**
 * Runs the seeding program on the folder. FLUJO must not be running on it: it keeps what it read in memory. The key store
 * of this computer takes no part: it answers one time and not the next, and would keep a key for every folder ever filled.
 */
export async function fillDataDir(dataDir, request, env, log) {
  assertFillable(dataDir);
  writeNote(dataDir, { seeded: request });
  const child = spawn(process.execPath, [path.join(SCRIPTS, 'lots-of-data', 'seed-folder.cjs'), JSON.stringify(request)], {
    cwd: path.dirname(SCRIPTS), env: { ...env, FLUJO_SYSTEM_KEY_STORE: 'off' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let output = '';
  let problems = '';
  child.stdout.setEncoding('utf8').on('data', (text) => { output = (output + text).slice(-1_000_000); });
  child.stderr.setEncoding('utf8').on('data', (text) => {
    problems = (problems + text).slice(-4_000);
    for (const line of text.split('\n')) if (line.startsWith('seed: ')) log(`  ${line.slice(6)}`);
  });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  if (code !== 0) throw new Error(`Filling ${dataDir} failed (exit ${code}):\n${problems}`);
  const seeded = { ...request, ...JSON.parse(output.trimEnd().split('\n').at(-1)) };
  writeNote(dataDir, { seeded });
  return seeded;
}

export function readLog(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

const answers = async (url) => {
  try {
    const { data } = await (await fetch(`${url}/v1/models`, { signal: AbortSignal.timeout(2_000) })).json();
    return data.some(({ id }) => id in STAND_IN_MODELS);
  } catch {
    return false;
  }
};

/** Starts the AI models and apps the seeded data talks to, at the address written into that data. */
export async function startStandIns(url, logFile) {
  if (await answers(url)) return undefined;
  const out = openSync(logFile, 'w');
  const child = spawn(process.execPath, [path.join(SCRIPTS, 'lots-of-data', 'stand-ins.mjs'), new URL(url).port], {
    detached: true, stdio: ['ignore', out, out], windowsHide: true,
  });
  closeSync(out);
  child.unref();
  while (!(await answers(url))) {
    if (child.exitCode !== null) throw new Error(`The stand-in AI models could not start at ${url}:\n${readLog(logFile)}`);
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
  return child.pid;
}

/** Starts one chat and leaves it to work: FLUJO goes on without a listener. */
export async function startChat(baseUrl, { agent, question, conversationId }) {
  const listening = new AbortController();
  const response = await fetch(new URL('v1/chat/completions', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: listening.signal,
    body: JSON.stringify({
      model: `flow-${agent}`, stream: true, messages: [{ role: 'user', content: question }], metadata: { flujo: 'true', ...(conversationId ? { conversationId } : {}) },
    }),
  });
  if (!response.ok) throw new Error(`A chat with "${agent}" did not start (${response.status}): ${(await response.text()).slice(0, 500)}`);
  listening.abort();
}
