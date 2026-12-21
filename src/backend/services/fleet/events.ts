import { randomUUID } from 'node:crypto';
import type { FleetEvent } from '@/shared/types/fleet';

type Listener = (event: FleetEvent) => void;

const KEEP = 500;
const state = globalThis as typeof globalThis & {
  __flujoFleetEvents?: { recent: FleetEvent[]; listeners: Set<Listener> };
};
const events = (state.__flujoFleetEvents ??= { recent: [], listeners: new Set() });

/** Records a fleet event for the Fleet page (live pulses, the activity list). Listeners never block the caller. */
export function recordFleetEvent(event: Omit<FleetEvent, 'id' | 'at'> & { at?: string }): FleetEvent {
  const full: FleetEvent = { ...event, id: randomUUID(), at: event.at ?? new Date().toISOString() };
  events.recent.push(full);
  if (events.recent.length > KEEP) events.recent.splice(0, events.recent.length - KEEP);
  for (const listener of events.listeners) {
    queueMicrotask(() => {
      try { listener(full); } catch { events.listeners.delete(listener); }
    });
  }
  return full;
}

export function recentFleetEvents(limit = 100): FleetEvent[] {
  return events.recent.slice(-limit);
}

export function subscribeFleetEvents(listener: Listener): () => void {
  events.listeners.add(listener);
  return () => { events.listeners.delete(listener); };
}
