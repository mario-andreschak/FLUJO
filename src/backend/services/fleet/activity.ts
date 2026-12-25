import { installState } from './store';

/**
 * When this FLUJO last talked with each linked machine, in either direction. The reverse inbox stays open to a
 * sleep-when-idle machine only while calls happened within its idle window, and the power part of Fleet can ask
 * when a linked machine last used this one (`lastIncomingFleetCallAt`). Status reads (`background`) do not count.
 */

/** A machine nobody used for this long may sleep, unless its owner chose another time. */
export const DEFAULT_IDLE_MINUTES = 30;

type ActivityListener = (machineId: string) => void;

interface ActivityGlobals {
  outgoing: Map<string, number>;
  incoming: Map<string, number>;
  lastIncoming: number | null;
  tasksGoingOn: number;
  lastTask: number | null;
  listeners: Set<ActivityListener>;
}

const shared = (): ActivityGlobals => installState<ActivityGlobals>('activity', () => ({
  outgoing: new Map(), incoming: new Map(), lastIncoming: null, tasksGoingOn: 0, lastTask: null, listeners: new Set(),
}));

function tell(machineId: string): void {
  const listeners = shared().listeners;
  for (const listener of listeners) {
    queueMicrotask(() => {
      try { listener(machineId); } catch { listeners.delete(listener); }
    });
  }
}

export function noteOutgoingCall(machineId: string, at = Date.now()): void {
  shared().outgoing.set(machineId, at);
  tell(machineId);
}

export function noteIncomingCall(machineId: string, at = Date.now()): void {
  const state = shared();
  state.incoming.set(machineId, at);
  state.lastIncoming = at;
  tell(machineId);
}

/** The last call to or from `machineId` (ms), or 0. */
export function lastCallWith(machineId: string): number {
  const state = shared();
  return Math.max(state.outgoing.get(machineId) ?? 0, state.incoming.get(machineId) ?? 0);
}

/** The last time a linked machine used this FLUJO through a fleet call (status reads excluded), or null. */
export function lastIncomingFleetCallAt(): number | null {
  return shared().lastIncoming;
}

/** Runs a call by which a linked machine lets this one do something; one that only reads is no task. */
export async function asTaskOfMachine<T>(run: () => Promise<T>): Promise<T> {
  const state = shared();
  state.tasksGoingOn += 1;
  try { return await run(); } finally {
    state.tasksGoingOn -= 1;
    state.lastTask = Date.now();
  }
}

/** When this FLUJO last did something for a linked machine: now while it does, null when it never did. */
export function lastTaskOfMachineAt(now = Date.now()): number | null {
  const { tasksGoingOn, lastTask } = shared();
  return tasksGoingOn > 0 ? now : lastTask;
}

/** Called (never blocking the caller) after every call to or from a linked machine. */
export function onFleetActivity(listener: ActivityListener): () => void {
  const listeners = shared().listeners;
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
