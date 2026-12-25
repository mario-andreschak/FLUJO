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
/** A program that this computer does not have, or that ends at once, is tried again after this time. */
const TRY_AGAIN_MS = 10 * 60_000;
/** A program that ran this long works here, so when it ends it is started again at the next look. */
const PROVEN_AFTER_MS = 60_000;

interface Started {
  child: ChildProcess;
  startedAt: number;
  endedAt?: number;
}

interface StayAwake {
  choice: KeepAwake;
  lastWorkAt: number;
  running: Map<string, Started>;
  /** The log says once that nothing here can keep the computer awake. */
  toldUnable?: boolean;
  timer?: ReturnType<typeof setInterval>;
}

const host = globalThis as typeof globalThis & { __flujoStayAwake?: StayAwake };
const shared: StayAwake = host.__flujoStayAwake ??= { choice: USUAL_KEEP_AWAKE, lastWorkAt: -Infinity, running: new Map() };

function start({ command, args }: Program, now: number): Started {
  const child = spawn(command, args, { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
  child.unref();
  const started: Started = { child, startedAt: now };
  child.once('error', (error) => log.debug(`${command} cannot keep this computer awake`, error));
  child.once('close', (code) => {
    started.endedAt = Date.now();
    log.debug(`${command} ended`, { code });
  });
  return started;
}

const mayTryAgain = ({ startedAt, endedAt }: Started, now: number): boolean =>
  endedAt !== undefined && (endedAt - startedAt >= PROVEN_AFTER_MS || now - endedAt >= TRY_AGAIN_MS);

function keepRunning(programs: Program[], now: number): void {
  const wanted = new Map(programs.map((program) => [JSON.stringify(program), program]));
  const tried = [...shared.running.values()];
  if (!shared.toldUnable && tried.length > 0 && tried.every((started) => started.endedAt !== undefined && !mayTryAgain(started, now))) {
    shared.toldUnable = true;
    log.warn('This computer cannot be kept awake while agents work: the programs of the system for this are missing or do not start. FLUJO keeps trying', { programs: programs.map(({ command }) => command) });
  }
  for (const [key, started] of shared.running) {
    if (started.endedAt === undefined && !wanted.has(key)) started.child.once('close', killProcessTree(started.child));
    if (!wanted.has(key) || mayTryAgain(started, now)) shared.running.delete(key);
  }
  for (const [key, program] of wanted) if (!shared.running.has(key)) shared.running.set(key, start(program, now));
}

async function look(): Promise<void> {
  const now = Date.now();
  if (await isAnythingAtWork(now)) shared.lastWorkAt = now;
  const { choice, lastWorkAt } = shared;
  const staysAwake = choice !== 'never' && now - lastWorkAt < REST_BEFORE_SLEEP_MS;
  const programs = staysAwake ? await programsThatKeepAwake({ onlyPluggedIn: choice === 'plugged-in' }) : [];
  if (choice === shared.choice) keepRunning(programs, now);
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
