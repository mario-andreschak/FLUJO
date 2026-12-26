import { AsyncLocalStorage } from 'node:async_hooks';
import type { FleetKeptKind } from '@/shared/types/fleet';
import { StorageKey } from '@/shared/types/storage';
import { followServerRenames } from '@/backend/services/mcp/serverRename';
import { createLogger } from '@/utils/logger';
import { isLocked } from '@/utils/encryption/lockGate';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { listWorkspaces, runWithWorkspace, workspaceDeletedAt } from '@/utils/workspace';
import { onFleetActivity } from './activity';
import { linkForCopy } from './copy';
import { COPYABLE_SETTINGS } from './copyRules';
import { PASSING_PROBLEMS, problemFrom } from './errors';
import { recordFleetEvent, subscribeFleetEvents } from './events';
import { linkedMachineAtWork } from './fleetCaller';
import { fingerprintOf, readItem } from './inStepItems';
import { compare, isDue, nextRetry, OPEN_RETRY_MS, send } from './inStepPass';
import { changeInStep, changeKept, findKept, itemKey, readInStep } from './inStepStore';
import { getLink, linkName } from './links';
import { describeManaged } from './machines';
import { forgetMachineChanges } from './machineChanges';
import { ASLEEP } from './overview';
import { installState } from './store';

/**
 * "Keep up to date there" (docs/features/fleet.md, "Keeping a machine in step", #1892): what the person changes here
 * goes to a linked machine a moment later. It is a copy that repeats itself in one direction, not a merge: the other
 * machine replaces only what it got from here before (receiveInStep.ts), and nothing is deleted there. Every pass
 * compares what is here now with what last went over, so any number of saves, restarts or days away end in one copy
 * of the newest state.
 *
 * It never wakes a machine: one that sleeps or cannot be reached gets everything once it is back.
 */

const log = createLogger('backend/services/fleet/keepInStep');

export const AFTER_SAVE_MS = 10_000;
const BACK_AGAIN_MS = 2_000;
const FIRST_AWAY_RETRY_MS = 60_000;
const LONGEST_AWAY_RETRY_MS = 10 * 60_000;

const KIND_SAVED_AS: ReadonlyMap<string, FleetKeptKind> = new Map<string, FleetKeptKind>([
  [StorageKey.MODELS, 'model'], [StorageKey.MCP_SERVERS, 'mcp-server'], [StorageKey.FLOWS, 'flow'],
  ...COPYABLE_SETTINGS.map((key): [string, FleetKeptKind] => [key, 'setting']),
]);

interface Runner {
  timer?: ReturnType<typeof setTimeout>;
  dueAt: number;
  passes: number;
  chain: Promise<void>;
  /** Tries in a row that found the machine asleep or away. */
  awayTries: number;
}

interface KeeperState {
  runners: Map<string, Runner>;
  unsubscribe: Array<() => void>;
  /** Runs work outside the request or run that caused it. */
  outside?: ReturnType<typeof AsyncLocalStorage.snapshot>;
}

const shared = (): KeeperState => installState<KeeperState>('keep-in-step', () => ({ runners: new Map(), unsubscribe: [] }));

export function runnerOf(workspace: string, machineId: string): Runner {
  const { runners } = shared();
  const key = `${workspace} ${machineId}`;
  const runner = runners.get(key) ?? { dueAt: 0, passes: 0, chain: Promise.resolve(), awayTries: 0 };
  runners.set(key, runner);
  return runner;
}

/** Plans a pass; one that is planned earlier already covers it. */
export function passIn(workspace: string, machineId: string, delayMs: number): void {
  const state = shared();
  const runner = runnerOf(workspace, machineId);
  const dueAt = Date.now() + delayMs;
  if (runner.timer && runner.dueAt <= dueAt) return;
  clearTimeout(runner.timer);
  runner.dueAt = dueAt;
  const plan = () => {
    runner.timer = setTimeout(() => {
      runner.timer = undefined;
      void keepInStepNow(workspace, machineId);
    }, delayMs);
    runner.timer.unref?.();
  };
  if (state.outside) state.outside(plan);
  else plan();
}

/** One pass now, after one that is running. Never rejects. */
export function keepInStepNow(workspace: string, machineId: string): Promise<void> {
  const runner = runnerOf(workspace, machineId);
  runner.passes += 1;
  runner.chain = runner.chain.then(async () => {
    try {
      const again = await runWithWorkspace(workspace, () => pass(workspace, machineId, runner));
      if (again !== null) passIn(workspace, machineId, again);
    } catch (error) {
      log.warn(`Could not keep ${machineId} in step; trying again later`, error);
      passIn(workspace, machineId, OPEN_RETRY_MS);
    } finally {
      runner.passes -= 1;
    }
  });
  return runner.chain;
}

// ---------- One pass ----------

/** Sends what differs. Answers in how many ms it should be tried again, or null when nothing is left to do. */
async function pass(workspace: string, machineId: string, runner: Runner): Promise<number | null> {
  const chosen = findKept(await readInStep(), workspace, machineId);
  if (!chosen || chosen.kinds.length === 0) return null;
  const known = await getLink(machineId);
  if (!known) {
    await forgetKept(machineId);
    return null;
  }
  if (await isLocked()) return FIRST_AWAY_RETRY_MS;
  await followServerRenames();
  const file = await readInStep();
  const { salt } = file;
  const kept = findKept(file, workspace, machineId);
  if (!kept) return null;
  const compared = await compare(kept, salt);
  const due = compared.filter(entry => isDue(entry, Date.now()));
  if (due.length === 0) {
    runner.awayTries = 0;
    if (kept.problem) await changeKept(workspace, machineId, current => { delete current.problem; });
    return nextRetry(compared);
  }
  try {
    const { link, name } = await linkForCopy(machineId, kept.withKeys);
    if (link.managed && ASLEEP.has((await describeManaged(link)).state ?? 'unknown')) return awayRetry(runner);
    const failure = await send({ kept, salt, link, name, due });
    if (failure) throw failure;
    runner.awayTries = 0;
    if (kept.problem) await changeKept(workspace, machineId, current => { delete current.problem; });
    return OPEN_RETRY_MS;
  } catch (error) {
    const problem = problemFrom(error);
    const passing = PASSING_PROBLEMS.has(problem.code);
    if (!passing && kept.problem?.message !== problem.message) {
      recordFleetEvent({ kind: 'problem', machineId, problem, text: `${linkName(known)} is not kept up to date: ${problem.message}` });
    }
    await changeKept(workspace, machineId, current => { current.problem = problem; });
    return passing ? awayRetry(runner) : OPEN_RETRY_MS;
  }
}

function awayRetry(runner: Runner): number {
  runner.awayTries += 1;
  return Math.min(LONGEST_AWAY_RETRY_MS, FIRST_AWAY_RETRY_MS * 2 ** (runner.awayTries - 1));
}

// ---------- What sets a pass going ----------

async function machineIsBack(machineId: string): Promise<void> {
  for (const kept of (await readInStep()).kept) if (kept.machineId === machineId) passIn(kept.workspace, machineId, BACK_AGAIN_MS);
}

async function somethingSaved(name: string, workspace: string): Promise<void> {
  const kind = KIND_SAVED_AS.get(name);
  if (!kind) return;
  for (const kept of (await readInStep()).kept) {
    if (kept.workspace === workspace && kept.kinds.includes(kind)) passIn(workspace, kept.machineId, AFTER_SAVE_MS);
  }
  if (kind === 'setting' && !linkedMachineAtWork() && !await isAsAMachineLeftIt(name)) await forgetMachineChanges('setting', [name]);
}

/** FLUJO also saves settings nobody changed; those stay listed as changed by the machine they came from. */
async function isAsAMachineLeftIt(setting: string): Promise<boolean> {
  const { salt, received } = await readInStep();
  const item = { kind: 'setting' as const, id: setting };
  const states = received.flatMap(({ items }) => items[itemKey(item)]?.left ?? []);
  const now = states.length > 0 ? await readItem(item) : null;
  if (!now) return false;
  const { content } = await fingerprintOf(now, false, salt);
  return states.some(state => state.content === content);
}

async function forgetKept(machineId: string): Promise<void> {
  const { kept, received } = await readInStep();
  if (![...kept, ...received].some(entry => entry.machineId === machineId)) return;
  await changeInStep(file => {
    file.kept = file.kept.filter(entry => entry.machineId !== machineId);
    file.received = file.received.filter(entry => entry.machineId !== machineId);
  });
}

/** A workspace was deleted here. Never throws: the deletion itself is already done. */
export async function forgetKeptWorkspace(workspace: string): Promise<void> {
  await forgetWorkspace(workspace).catch(error => log.warn(`Could not forget the deleted workspace ${workspace}`, error));
}

async function forgetWorkspace(workspace: string): Promise<void> {
  if (!(await readInStep()).kept.some(kept => kept.workspace === workspace)) return;
  await changeInStep(file => { file.kept = file.kept.filter(kept => kept.workspace !== workspace); });
}

const quietly = (work: Promise<void>): void => { void work.catch(error => log.warn('Could not follow a change for the machines kept in step', error)); };

/** FLUJO may have stopped after a workspace was deleted and before that was written down here. */
async function compareEverything(): Promise<void> {
  const { kept } = await readInStep();
  if (kept.length === 0) return;
  const workspaces = new Set((await listWorkspaces()).map(({ name }) => name));
  for (const { workspace, machineId } of kept) {
    if (workspaces.has(workspace)) passIn(workspace, machineId, AFTER_SAVE_MS);
    else if (await workspaceDeletedAt(workspace) === undefined) await forgetWorkspace(workspace);
  }
}

/** Compares everything once, then follows every save. Starting it again does nothing. */
export function startKeepingInStep(): void {
  const state = shared();
  if (state.unsubscribe.length > 0) return;
  state.outside = AsyncLocalStorage.snapshot();
  state.unsubscribe = [
    onStoredChange(({ collection, workspace }) => quietly(somethingSaved(collection, workspace))),
    subscribeFleetEvents(event => {
      if (!event.machineId) return;
      if (event.kind === 'machine.unlinked') quietly(forgetKept(event.machineId));
      if (event.kind === 'machine.linked' || event.kind === 'machine.reachable' || event.kind === 'machine.state') quietly(machineIsBack(event.machineId));
    }),
    onFleetActivity(machineId => {
      for (const [key, runner] of shared().runners) {
        const [workspace, kept] = key.split(' ');
        if (kept === machineId && runner.awayTries > 0) passIn(workspace, machineId, BACK_AGAIN_MS);
      }
    }),
  ];
  quietly(compareEverything());
}

export function stopKeepingInStep(): void {
  const state = shared();
  for (const unsubscribe of state.unsubscribe.splice(0)) unsubscribe();
  for (const runner of state.runners.values()) clearTimeout(runner.timer);
  state.runners.clear();
}

