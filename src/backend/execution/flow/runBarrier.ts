// While an automation works alone, everything else in its workspace waits here before it takes anything the automation
// may need.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { AloneAutomation } from '@/shared/types/execution/events';
import type { PersonaAttribution } from '@/shared/types/enduringAgent';
import { workspaceCacheKey } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';

interface Barrier {
  holderRunId: string;
  automation?: AloneAutomation;
  /** The run of the holder waits for its turn with this agent with memory, so what that agent does before may pass. */
  personaFirst?: string;
  /** Requests of the holder's own work to this FLUJO carry it. Nobody can guess it, and it ends with the barrier. */
  pass: string;
  /** What to call when it is over, and which run waits for that. */
  waiters: Map<() => void, string | undefined>;
}

/** Who wants to pass. */
export interface Passing {
  runId?: string;
  personaAttribution?: PersonaAttribution;
}

const host = globalThis as typeof globalThis & {
  __flujoAdmissionBarriers?: Map<string, Barrier>;
  __flujoAdmittedUnder?: AsyncLocalStorage<string | undefined>;
  __flujoAdmissionOpens?: Set<() => void>;
};
const barriers = host.__flujoAdmissionBarriers ??= new Map();
/** The barrier holder a run was let in under. Everything that run starts belongs to the holder too. */
const admittedUnder = host.__flujoAdmittedUnder ??= new AsyncLocalStorage();

const opens = host.__flujoAdmissionOpens ??= new Set();

const barrierNow = (): Barrier | undefined => barriers.get(workspaceCacheKey('run-admission-barrier'));

function letsIn(barrier: Barrier | undefined, { runId, personaAttribution }: Passing): boolean {
  return !barrier || barrier.holderRunId === runId || barrier.holderRunId === admittedUnder.getStore()
    || (barrier.personaFirst !== undefined && barrier.personaFirst === personaAttribution?.personaId);
}

/** An automation works alone, and this work is not a part of it. */
export function isHeldBack(who: Passing = {}): boolean {
  return !letsIn(barrierNow(), who);
}

/** This run waits until the automation that works alone is done. */
export const isRunHeldBack = (runId: string): boolean => [...barrierNow()?.waiters.values() ?? []].includes(runId);

/** How many pieces of work wait right now until the automation that works alone is done. */
export const heldBackWaiters = (): number => barrierNow()?.waiters.size ?? 0;

/** The automation that works alone right now. */
export function automationAtWorkAlone(): AloneAutomation | undefined {
  return barrierNow()?.automation;
}

/** What work of the automation that works alone hands on, so that a request it makes to this FLUJO is known as its own. */
export function passOfThisWork(): string | undefined {
  const barrier = barrierNow();
  return barrier && barrier.holderRunId === admittedUnder.getStore() ? barrier.pass : undefined;
}

/** Runs `work` as a part of the automation that handed out this pass, while it still works alone. */
export function runWithPass<T>(pass: string | null | undefined, work: () => T): T {
  const barrier = barrierNow();
  return barrier && barrier.pass === pass ? admittedUnder.run(barrier.holderRunId, work) : work();
}

/** Calls `listener` whenever work that was held back may go on. */
export function whenOthersMayGoOn(listener: () => void): void {
  opens.add(listener);
}

/** Waits until no automation works alone any more. Its own work passes at once. `onHeld` hears whose end it waits for. */
export async function waitForWorkspaceRunAdmission(
  who: Passing = {}, signal?: AbortSignal, onHeld?: (by: AloneAutomation | undefined) => void,
): Promise<void> {
  for (;;) {
    signal?.throwIfAborted();
    const barrier = barrierNow();
    if (!barrier || letsIn(barrier, who)) return;
    onHeld?.(barrier.automation);
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal?.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        barrier.waiters.delete(wake);
        reject(signal?.reason);
      };
      barrier.waiters.set(wake, who.runId);
      if (who.runId) tellChange('automations');
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
}

export interface HoldOthersBack {
  automation?: AloneAutomation;
  /** EMERGENCY takes the place of another holder. */
  force?: boolean;
  personaFirst?: string;
}

/** Holds all other work back until the returned function is called. A holder that was replaced opens nothing. */
export function acquireWorkspaceRunBarrier(
  holderRunId: string, { automation, force, personaFirst }: HoldOthersBack = {},
): () => void {
  const key = workspaceCacheKey('run-admission-barrier');
  const current = barriers.get(key);
  const isSame = current?.holderRunId === holderRunId;
  if (current && !isSame && !force) throw new Error('Another workspace run already owns the admission barrier.');
  const barrier: Barrier = {
    holderRunId,
    automation: automation ?? (isSame ? current.automation : undefined),
    ...(personaFirst ? { personaFirst } : {}),
    pass: randomBytes(24).toString('base64url'),
    waiters: new Map(),
  };
  barriers.set(key, barrier);
  current?.waiters.forEach((_run: string | undefined, wake: () => void) => wake());
  tellChange('automations');
  return () => {
    if (barriers.get(key) !== barrier) return;
    barriers.delete(key);
    barrier.waiters.forEach((_run, wake) => wake());
    opens.forEach(listener => listener());
    tellChange('automations');
  };
}

/** The same for a run that was let in, for as long as it works. Inside the work of another holder it holds nobody back itself. */
export function holdOthersBackAsPart(runId: string, automation?: AloneAutomation): (() => void) | undefined {
  const barrier = barrierNow();
  return !barrier || barrier.holderRunId === runId ? acquireWorkspaceRunBarrier(runId, { automation }) : undefined;
}

/** Runs what was let in as a part of the work of the holder there is, if any. */
export const underHolder = <T>(task: () => T): T => admittedUnder.run(barrierNow()?.holderRunId, task);
