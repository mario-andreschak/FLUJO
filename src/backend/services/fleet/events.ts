import { randomUUID } from 'node:crypto';
import type { FleetEvent } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { DamagedFleetFileError, inFleetQueue, readFleetFile, writeFleetFile } from './store';

type Listener = (event: FleetEvent) => void;

const log = createLogger('backend/services/fleet/events');
const KEEP = 500;
const SAVE_AFTER_MS = 2_000;
const EVENTS_FILE = 'events.json';
const EVENT_KINDS = new Set<FleetEvent['kind']>([
  'machine.linked', 'machine.unlinked', 'machine.state', 'machine.created', 'machine.deleted', 'machine.step',
  'machine.introduced', 'machine.named', 'machine.reachable', 'rpc', 'copy', 'swarm', 'problem',
]);

interface EventsFile {
  version: 1;
  events: FleetEvent[];
}

interface EventState {
  recent: FleetEvent[];
  durable: FleetEvent[];
  listeners: Set<Listener>;
  loaded: boolean;
  dirty: boolean;
  timer?: ReturnType<typeof setTimeout>;
  loading?: Promise<void>;
  saving?: Promise<void>;
}

const state = globalThis as typeof globalThis & { __flujoFleetEvents?: EventState };
const events = (): EventState => {
  const current = (state.__flujoFleetEvents ??= {
    recent: [],
    durable: [],
    listeners: new Set(),
    loaded: false,
    dirty: false,
  });
  current.durable ??= current.recent.filter(event => event.kind !== 'machine.step').slice(-KEEP);
  return current;
};

function isFleetEvent(value: unknown): value is FleetEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<FleetEvent>;
  return typeof event.id === 'string'
    && typeof event.at === 'string'
    && typeof event.text === 'string'
    && typeof event.kind === 'string'
    && EVENT_KINDS.has(event.kind as FleetEvent['kind']);
}

function parseEventsFile(value: unknown): EventsFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<EventsFile>;
  if (file.version !== 1 || !Array.isArray(file.events) || !file.events.every(isFleetEvent)) return null;
  return { version: 1, events: file.events.filter(event => event.kind !== 'machine.step').slice(-KEEP) };
}

function mergeEvents(saved: FleetEvent[], recorded: FleetEvent[]): FleetEvent[] {
  const ids = new Set<string>();
  return [...saved, ...recorded].filter(event => {
    if (ids.has(event.id)) return false;
    ids.add(event.id);
    return true;
  }).slice(-KEEP);
}

function scheduleSave(current: EventState): void {
  if (current.timer || current.saving || !current.loaded || !current.dirty) return;
  current.timer = setTimeout(() => {
    current.timer = undefined;
    void saveFleetEvents(current).catch(error => log.warn('Could not save Fleet activity; trying again', error));
  }, SAVE_AFTER_MS);
  current.timer.unref?.();
}

function saveFleetEvents(current: EventState): Promise<void> {
  if (current.saving) return current.saving;
  if (!current.loaded || !current.dirty) return Promise.resolve();
  current.dirty = false;
  const snapshot: EventsFile = { version: 1, events: current.durable.slice(-KEEP) };
  current.saving = inFleetQueue(EVENTS_FILE, () => writeFleetFile(EVENTS_FILE, snapshot))
    .catch(error => {
      current.dirty = true;
      scheduleSave(current);
      throw error;
    })
    .finally(() => {
      current.saving = undefined;
      scheduleSave(current);
    });
  return current.saving;
}

export async function startFleetEvents(): Promise<void> {
  const current = events();
  if (current.loaded) return;
  if (current.loading) return current.loading;
  current.loading = (async () => {
    let saved: FleetEvent[] = [];
    try {
      saved = (await readFleetFile(EVENTS_FILE, parseEventsFile))?.events ?? [];
    } catch (error) {
      if (!(error instanceof DamagedFleetFileError)) throw error;
      log.warn('Saved Fleet activity is damaged; starting with an empty activity list', error);
    }
    current.durable = mergeEvents(saved, current.durable);
    current.recent = mergeEvents(saved, current.recent);
    current.loaded = true;
    if (current.durable.some(event => !saved.some(entry => entry.id === event.id))) {
      current.dirty = true;
      scheduleSave(current);
    }
  })().finally(() => {
    current.loading = undefined;
  });
  return current.loading;
}

export async function flushFleetEvents(): Promise<void> {
  const current = events();
  clearTimeout(current.timer);
  current.timer = undefined;
  if (current.saving) await current.saving;
  while (current.loaded && current.dirty) await saveFleetEvents(current);
}

export async function stopFleetEvents(): Promise<void> {
  const current = events();
  await flushFleetEvents();
  current.loaded = false;
}

/** Records a fleet event for the Fleet page (live pulses, the activity list). Listeners never block the caller. */
export function recordFleetEvent(event: Omit<FleetEvent, 'id' | 'at'> & { at?: string }): FleetEvent {
  const current = events();
  const full: FleetEvent = { ...event, id: randomUUID(), at: event.at ?? new Date().toISOString() };
  current.recent.push(full);
  if (current.recent.length > KEEP) current.recent.splice(0, current.recent.length - KEEP);
  if (full.kind !== 'machine.step') {
    current.durable.push(full);
    if (current.durable.length > KEEP) current.durable.splice(0, current.durable.length - KEEP);
    if (current.loaded) {
      current.dirty = true;
      scheduleSave(current);
    }
  }
  for (const listener of current.listeners) {
    queueMicrotask(() => {
      try { listener(full); } catch { current.listeners.delete(listener); }
    });
  }
  return full;
}

export function recentFleetEvents(limit = 100): FleetEvent[] {
  return events().recent.slice(-limit);
}

export function subscribeFleetEvents(listener: Listener): () => void {
  const current = events();
  current.listeners.add(listener);
  return () => { current.listeners.delete(listener); };
}
