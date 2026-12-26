import { randomUUID } from 'node:crypto';
import type { FleetEvent } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { DamagedFleetFileError, fleetSavesSettled, inFleetQueue, readFleetFile, writeFleetFile } from './store';

type Listener = (event: FleetEvent) => void;

const log = createLogger('backend/services/fleet/events');
const KEEP = 500;
const EVENTS_FILE = 'events.json';
const SAVE_AFTER_MS = 2_000;
const LONGEST_PAUSE_MS = 60_000;

interface EventsFile {
  version: 1;
  events: FleetEvent[];
}

interface EventState {
  /** Everything that happened, for a page that reconnects to the live stream. */
  recent: FleetEvent[];
  /** The lines that are saved and survive a restart. */
  lasting: FleetEvent[];
  listeners: Set<Listener>;
  /** The saved lines are in `lasting`; before that nothing is written, so an unreadable file is never replaced. */
  loaded: boolean;
  unsaved: boolean;
  /** Reads or saves that failed in a row; each makes the pause before the next try longer. */
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
  working?: Promise<void>;
}

const state = globalThis as typeof globalThis & { __flujoFleetEvents?: EventState };
const events = (): EventState => (state.__flujoFleetEvents ??= {
  recent: [], lasting: [], listeners: new Set(), loaded: false, unsaved: false, failures: 0,
});

/** Calls between machines and the steps of making one matter only while they happen; every other event is a line that stays. */
const isLasting = (event: FleetEvent): boolean => event.kind !== 'rpc' && event.kind !== 'machine.step';

function isFleetEvent(value: unknown): value is FleetEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<FleetEvent>;
  return [event.id, event.at, event.kind, event.text].every(field => typeof field === 'string');
}

function parseEventsFile(value: unknown): EventsFile | null {
  const file = value as Partial<EventsFile> | null;
  if (file?.version !== 1 || !Array.isArray(file.events)) return null;
  return { version: 1, events: file.events.filter(isFleetEvent) };
}

function merged(saved: FleetEvent[], recorded: FleetEvent[]): FleetEvent[] {
  return [...new Map([...saved, ...recorded].map(event => [event.id, event])).values()].slice(-KEEP);
}

function keep(list: FleetEvent[], event: FleetEvent): void {
  list.push(event);
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
}

async function load(current: EventState): Promise<void> {
  let saved: FleetEvent[] = [];
  try {
    saved = (await readFleetFile(EVENTS_FILE, parseEventsFile))?.events ?? [];
  } catch (error) {
    if (!(error instanceof DamagedFleetFileError)) {
      current.failures += 1;
      log.warn('The saved Fleet activity cannot be read right now; trying again later', error);
      return;
    }
    log.warn('The saved Fleet activity is damaged; the list starts empty', error);
  }
  current.failures = 0;
  current.lasting = merged(saved, current.lasting);
  current.recent = merged(saved, current.recent);
  current.loaded = true;
}

async function save(current: EventState): Promise<void> {
  current.unsaved = false;
  try {
    await inFleetQueue(EVENTS_FILE, () => writeFleetFile(EVENTS_FILE, { version: 1, events: current.lasting } satisfies EventsFile));
    current.failures = 0;
  } catch (error) {
    current.unsaved = true;
    current.failures += 1;
    log.warn('Could not save the Fleet activity; trying again later', error);
  }
}

/** Reads the saved lines, or saves once they are read; one at a time, and again later for as long as something is left to do. */
function work(current: EventState): Promise<void> {
  return (current.working ??= (current.loaded ? save(current) : load(current)).finally(() => {
    current.working = undefined;
    workLater(current);
  }));
}

function workLater(current: EventState): void {
  if (current.timer || current.working || (current.loaded && !current.unsaved)) return;
  current.timer = setTimeout(() => {
    current.timer = undefined;
    void work(current);
  }, Math.min(LONGEST_PAUSE_MS, SAVE_AFTER_MS * 2 ** current.failures));
  current.timer.unref?.();
}

/**
 * Brings back the activity saved before the last restart. Never rejects: while the file cannot be read, the list goes
 * on with what happens now, and the saved lines join it as soon as a later try can read them.
 */
export async function startFleetEvents(): Promise<void> {
  const current = events();
  if (!current.loaded && !current.timer) await work(current);
}

/** Saves what is not saved yet, for a FLUJO that is shutting down. */
export async function flushFleetEvents(): Promise<void> {
  const current = events();
  await fleetSavesSettled();
  await current.working;
  clearTimeout(current.timer);
  current.timer = undefined;
  if (current.loaded && current.unsaved) await work(current);
}

/** Records a fleet event for the Fleet page (live pulses, the activity list). Listeners never block the caller. */
export function recordFleetEvent(event: Omit<FleetEvent, 'id' | 'at'> & { at?: string }): FleetEvent {
  const current = events();
  const full: FleetEvent = { ...event, id: randomUUID(), at: event.at ?? new Date().toISOString() };
  keep(current.recent, full);
  if (isLasting(full)) {
    keep(current.lasting, full);
    current.unsaved = true;
    if (current.loaded) workLater(current);
  }
  for (const listener of current.listeners) {
    queueMicrotask(() => {
      try { listener(full); } catch { current.listeners.delete(listener); }
    });
  }
  return full;
}

/** The newest events of every kind, oldest first. */
export function recentFleetEvents(limit = 100): FleetEvent[] {
  return events().recent.slice(-limit);
}

/** The kept events after the ones a page has, or all but the calls between machines when one of them is not kept any more. */
export function fleetEventsAfter(ids: readonly string[]): FleetEvent[] {
  if (ids.length === 0) return [];
  const recent = recentFleetEvents(500);
  const last = Math.min(...ids.map(id => recent.findIndex(event => event.id === id)));
  return last === -1 ? recent.filter(event => event.kind !== 'rpc') : recent.slice(last + 1);
}

/** The newest `limit` lasting lines and the newest `limit` steps of machines being made, so neither hides the other. */
export function fleetActivity(limit = 100): FleetEvent[] {
  const { lasting, recent } = events();
  return [...lasting.slice(-limit), ...recent.filter(event => event.kind === 'machine.step').slice(-limit)]
    .sort((a, b) => a.at.localeCompare(b.at));
}

export function subscribeFleetEvents(listener: Listener): () => void {
  const current = events();
  current.listeners.add(listener);
  return () => { current.listeners.delete(listener); };
}
