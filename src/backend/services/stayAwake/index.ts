import { spawn, type ChildProcess } from 'node:child_process';
import { isKeepAwake, USUAL_KEEP_AWAKE, type KeepAwake, type KeepAwakeView } from '@/shared/keepAwake';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { killProcessTree } from '@/utils/process/killProcessTree';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { isAnythingAtWork } from './atWork';
import { mayFallAsleep, programsThatKeepAwake, type Program } from './computer';

/**
 * Keeps this computer from falling asleep by itself while something works in FLUJO. A regular look into memory says
 * whether something does; at rest no program runs and no file is read.
 */

const log = createLogger('backend/services/stayAwake');

const LOOK_EVERY_MS = 10_000;
/** Work often pauses for a moment between two turns, so the computer may sleep only after this time without any. */
const REST_BEFORE_SLEEP_MS = 60_000;
/** A program that ended by itself, or that this computer does not have, is tried again after this time. */
const TRY_AGAIN_MS = 10 * 60_000;

interface Started {
  child: ChildProcess;
  endedAt?: number;
}

interface StayAwake {
  choice: KeepAwake;
  lastWorkAt: number;
  running: Map<string, Started>;
  timer?: ReturnType<typeof setInterval>;
}

const host = globalThis as typeof globalThis & { __flujoStayAwake?: StayAwake };
const shared: StayAwake = host.__flujoStayAwake ??= { choice: USUAL_KEEP_AWAKE, lastWorkAt: -Infinity, running: new Map() };

function start({ command, args }: Program): Started {
  const child = spawn(command, args, { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
  child.unref();
  const started: Started = { child };
  child.once('error', (error) => log.debug(`${command} cannot keep this computer awake`, error));
  child.once('close', (code) => {
    started.endedAt = Date.now();
    log.debug(`${command} ended`, { code });
  });
  return started;
}

function keepRunning(programs: Program[], now: number): void {
  const wanted = new Map(programs.map((program) => [JSON.stringify(program), program]));
  for (const [key, { child, endedAt }] of shared.running) {
    if (endedAt === undefined && !wanted.has(key)) child.once('close', killProcessTree(child));
    if (!wanted.has(key) || (endedAt !== undefined && now - endedAt >= TRY_AGAIN_MS)) shared.running.delete(key);
  }
  for (const [key, program] of wanted) if (!shared.running.has(key)) shared.running.set(key, start(program));
}

async function look(): Promise<void> {
  const now = Date.now();
  if (isAnythingAtWork(now)) shared.lastWorkAt = now;
  const { choice, lastWorkAt } = shared;
  const staysAwake = choice !== 'never' && now - lastWorkAt < REST_BEFORE_SLEEP_MS;
  keepRunning(staysAwake ? await programsThatKeepAwake({ onlyPluggedIn: choice === 'plugged-in' }) : [], now);
}

const lookNow = (): Promise<void> => look().catch((error) => log.warn('Could not look whether this computer has to stay awake; the next look tries again', error));

/** The choice belongs to the computer, so it lives in the default workspace whatever workspace the person is in. */
export async function readKeepAwake(): Promise<KeepAwakeView> {
  const saved = await runWithWorkspace(DEFAULT_WORKSPACE, () => loadItem<unknown>(StorageKey.KEEP_AWAKE, USUAL_KEEP_AWAKE));
  shared.choice = isKeepAwake(saved) ? saved : USUAL_KEEP_AWAKE;
  return { keepAwake: shared.choice, mayFallAsleep: mayFallAsleep() };
}

export async function saveKeepAwake(choice: KeepAwake): Promise<KeepAwakeView> {
  await runWithWorkspace(DEFAULT_WORKSPACE, () => saveItem(StorageKey.KEEP_AWAKE, choice));
  shared.choice = choice;
  if (shared.timer) await lookNow();
  return readKeepAwake();
}

export async function startStayingAwake(): Promise<void> {
  if (shared.timer || !mayFallAsleep()) return;
  await readKeepAwake();
  shared.timer = setInterval(() => { void lookNow(); }, LOOK_EVERY_MS);
  shared.timer.unref();
}
