import { createLogger } from '@/utils/logger';
import { problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { fleetDir, inFleetQueue, readFleetFile, writeFleetFile } from './store';

/**
 * The newest signed time this FLUJO accepted from each linked machine, kept in `<data>/fleet/replay-floors.json`,
 * in that machine's own clock. The nonces live in memory only, so after a restart this floor is what refuses a
 * request recorded before it, whatever the two clocks say. A request runs only once its sender's floor on disk
 * covers it. The floor saved runs a second ahead of the request, so a busy link writes about once a second.
 */

const FILE = 'replay-floors.json';
const LEASE_MS = 1_000;
const REPORT_EVERY_MS = 60_000;

const log = createLogger('backend/services/fleet/replayFloors');

interface Floors {
  /** The floors on disk when this process first read them: a request signed at or before one may have run then. */
  atStart: ReadonlyMap<string, number>;
  saved: Map<string, number>;
  wanted: Map<string, number>;
  saving: Promise<void> | null;
  reportedAt: number;
}

const globals = globalThis as typeof globalThis & { __flujoFleetReplayFloors?: Map<string, Promise<Floors>> };
const installs = (): Map<string, Promise<Floors>> => (globals.__flujoFleetReplayFloors ??= new Map());

function parseFloors(value: unknown): Map<string, number> | null {
  const floors = (value as { floors?: unknown } | null)?.floors;
  if (!floors || typeof floors !== 'object' || Array.isArray(floors)) return null;
  return new Map(Object.entries(floors).filter((entry): entry is [string, number] => Number.isFinite(entry[1])));
}

function report(state: Floors, machineId: string | undefined, error: unknown, text: string): void {
  const problem = problemFrom(error);
  log.warn(text, problem.detail ?? problem.message);
  if (Date.now() - state.reportedAt < REPORT_EVERY_MS) return;
  state.reportedAt = Date.now();
  recordFleetEvent({ kind: 'problem', ...(machineId ? { machineId } : {}), text: problem.code === 'DISK_FULL' ? problem.message : text, problem });
}

async function load(): Promise<Floors> {
  const state: Floors = { atStart: new Map(), saved: new Map(), wanted: new Map(), saving: null, reportedAt: 0 };
  try {
    state.saved = (await readFleetFile(FILE, parseFloors)) ?? new Map();
  } catch (error) {
    report(state, undefined, error, 'FLUJO could not read which signed requests it accepted before it started; the next request writes them again.');
  }
  state.atStart = new Map(state.saved);
  return state;
}

function floorsHere(): Promise<Floors> {
  const dir = fleetDir();
  const known = installs().get(dir);
  if (known) return known;
  const loading = load();
  installs().set(dir, loading);
  return loading;
}

/** `machineId`'s floor when this FLUJO started: a request it signed at or before then may have run here already. */
export async function floorAtStart(machineId: string): Promise<number> {
  return (await floorsHere()).atStart.get(machineId) ?? Number.NEGATIVE_INFINITY;
}

function save(state: Floors, dropBefore: number): Promise<void> {
  state.saving ??= (async () => {
    const next = new Map([...state.saved].filter(([, floor]) => floor >= dropBefore));
    for (const [machineId, floor] of state.wanted) next.set(machineId, Math.max(floor, next.get(machineId) ?? Number.NEGATIVE_INFINITY));
    state.wanted.clear();
    await inFleetQueue(FILE, () => writeFleetFile(FILE, { floors: Object.fromEntries(next) }));
    state.saved = next;
  })().finally(() => { state.saving = null; });
  return state.saving;
}

/**
 * Resolves once `machineId`'s floor on disk covers `signedAt`. Floors older than `dropBefore` can no longer refuse
 * anything the clock check lets through and are left out of the file. When the file cannot be written the request
 * still runs and the Fleet page shows why: only a replay after a restart would then pass.
 */
export async function holdFloor(machineId: string, signedAt: number, dropBefore: number): Promise<void> {
  const state = await floorsHere();
  while ((state.saved.get(machineId) ?? Number.NEGATIVE_INFINITY) < signedAt) {
    state.wanted.set(machineId, Math.max(state.wanted.get(machineId) ?? Number.NEGATIVE_INFINITY, signedAt + LEASE_MS));
    try {
      await save(state, dropBefore);
    } catch (error) {
      report(state, machineId, error, 'FLUJO could not save which signed requests it accepted, so one recorded now could run again after a restart. Check free disk space.');
      return;
    }
  }
}

/** Forgets the floors of the install whose data folder is in use, as its restart does; the next request reads them again (tests). */
export function forgetReplayFloorsInMemory(): void {
  installs().delete(fleetDir());
}
