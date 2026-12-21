import type { FleetLinkRecord, FleetLocalBusyState, FleetProviderMachineRef } from '@/shared/types/fleet';
import { openAccount } from './accounts';
import { fleetJson } from './client';
import { problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { listLinks } from './links';
import { machineAction, powerEntry, resumeCreations } from './machines';
import { adapterFor } from './providers';

/**
 * Sleep when idle (#1885). Every minute this FLUJO looks at the machines it made in sleep-when-idle mode:
 * - used within `idleMinutes` (a fleet call, or the machine said it was busy): the provider's own stop time is
 *   pushed forward (RunPod `stopAt`), so the machine still stops by itself if this FLUJO goes away;
 * - unused for `idleMinutes`: the machine is asked on `GET /api/fleet/local/describe` whether chats, agent runs or
 *   swarms are working; only when it says no (or has not answered for three sweeps while its provider bills it) it
 *   is put to sleep.
 * Always-on Modal sandboxes are renewed before Modal's 24-hour limit. Unfinished creations are resumed once.
 */

const SWEEP_MS = 60_000;
const FIRST_SWEEP_MS = 20_000;
const KEEPALIVE_EVERY_MS = 10 * 60_000;
const KEEPALIVE_MARGIN_MS = 30 * 60_000;
const MODAL_RENEW_AFTER_MS = 23 * 60 * 60_000;
const ASLEEP_FRESH_MS = 10 * 60_000;
const UNREACHABLE_SWEEPS_BEFORE_SLEEP = 3;
const DESCRIBE_PATH = '/api/fleet/local/describe';
const RESTING_SWARM = /^(done|stopped|failed|paused|idle|finished|completed|cancell?ed|archived)$/i;

interface PowerRuntime {
  timer?: ReturnType<typeof setInterval>;
  first?: ReturnType<typeof setTimeout>;
  sweeping?: Promise<void>;
  resumed?: boolean;
  lastProblem?: string;
}

const state = globalThis as typeof globalThis & { __flujoFleetPowerRuntime?: PowerRuntime };
const runtime = (state.__flujoFleetPowerRuntime ??= {});

/** True while chats, agent runs or swarms are working on the machine. */
export function isBusy(described: FleetLocalBusyState): boolean {
  if (described.busy === true) return true;
  if ((described.resources?.runningChats ?? 0) > 0) return true;
  return (described.swarms ?? []).some((swarm) => !RESTING_SWARM.test(swarm.status));
}

function reportOnce(text: string, error: unknown, machineId?: string): void {
  const problem = problemFrom(error);
  const key = `${machineId ?? ''}:${problem.code}:${problem.message}`;
  if (machineId) {
    const entry = powerEntry(machineId);
    if (entry.lastProblem === key) return;
    entry.lastProblem = key;
  } else {
    if (runtime.lastProblem === key) return;
    runtime.lastProblem = key;
  }
  recordFleetEvent({ kind: 'problem', ...(machineId ? { machineId } : {}), text, problem });
}

async function renewModal(link: FleetLinkRecord, ref: FleetProviderMachineRef, now: number): Promise<boolean> {
  if (ref.provider !== 'modal' || ref.power !== 'always-on') return false;
  const started = Date.parse(ref.resources.startedAt ?? ref.createdAt);
  if (!Number.isFinite(started) || now - started < MODAL_RENEW_AFTER_MS) return false;
  recordFleetEvent({ kind: 'machine.state', machineId: link.machineId, text: `Renewing "${link.card.name}" before Modal's 24-hour limit; its data stays.` });
  await machineAction(link.machineId, { action: 'restart' });
  return true;
}

async function sweepOne(link: FleetLinkRecord & { managed: FleetProviderMachineRef }, now: number): Promise<void> {
  const ref = link.managed;
  const entry = powerEntry(link.machineId);
  if (entry.waking) return;
  if (await renewModal(link, ref, now)) return;
  if (ref.power !== 'sleep-when-idle') return;
  const adapter = adapterFor(ref.provider);
  const idleMs = ref.idleMinutes * 60_000;
  if (now - entry.lastActivity < idleMs) {
    if (adapter.keepAlive && entry.state !== 'sleeping' && (!entry.lastKeepAlive || now - entry.lastKeepAlive >= KEEPALIVE_EVERY_MS)) {
      const account = await openAccount(ref.accountId);
      await adapter.keepAlive(account, ref, now + idleMs + KEEPALIVE_MARGIN_MS, { signal: AbortSignal.timeout(30_000) });
      entry.lastKeepAlive = now;
    }
    return;
  }
  if (entry.state === 'sleeping' && entry.stateAt && now - entry.stateAt < ASLEEP_FRESH_MS) return;
  const account = await openAccount(ref.accountId);
  const status = await adapter.status(account, ref, { signal: AbortSignal.timeout(20_000) });
  entry.state = status.state;
  entry.stateAt = Date.now();
  if (status.state !== 'online') return;

  const activityBefore = entry.lastActivity;
  const callsBefore = entry.calls;
  let described: FleetLocalBusyState | null = null;
  let failed = false;
  let failure: unknown;
  try {
    described = await fleetJson<FleetLocalBusyState>(link.machineId, DESCRIBE_PATH, { timeoutMs: 20_000 });
    entry.unreachable = 0;
  } catch (error) {
    failed = true;
    failure = error;
    entry.unreachable = (entry.unreachable ?? 0) + 1;
  }
  if (entry.calls - callsBefore > 1) return;
  entry.lastActivity = activityBefore;
  if (failed) {
    if ((entry.unreachable ?? 0) < UNREACHABLE_SWEEPS_BEFORE_SLEEP) return;
    reportOnce(`"${link.card.name}" has not answered for ${entry.unreachable} minutes while its provider runs it; it is put to sleep.`, failure, link.machineId);
  }
  if (described && isBusy(described)) {
    entry.lastActivity = Date.now();
    return;
  }
  await machineAction(link.machineId, { action: 'sleep' });
  entry.unreachable = 0;
  recordFleetEvent({ kind: 'machine.state', machineId: link.machineId, text: `"${link.card.name}" went to sleep after ${ref.idleMinutes} minutes without use.` });
}

/** One pass over the machines this FLUJO made. Runs one at a time; a second call waits for the running one. */
export function sweepFleetPower(now = Date.now()): Promise<void> {
  if (runtime.sweeping) return runtime.sweeping;
  runtime.sweeping = (async () => {
    if (!runtime.resumed) {
      try {
        await resumeCreations();
        runtime.resumed = true;
      } catch (error) {
        reportOnce('Machines that were being made when FLUJO stopped could not be checked yet; FLUJO tries again in a minute.', error);
      }
    }
    const links = await listLinks();
    for (const link of links) {
      if (!link.managed || link.revokedAt) continue;
      try {
        await sweepOne(link as FleetLinkRecord & { managed: FleetProviderMachineRef }, now);
      } catch (error) {
        reportOnce(`Checking whether "${link.card.name}" can sleep failed; FLUJO tries again in a minute.`, error, link.machineId);
      }
    }
  })().catch((error: unknown) => {
    reportOnce('Checking the cloud machines failed; FLUJO tries again in a minute.', error);
  }).finally(() => { runtime.sweeping = undefined; });
  return runtime.sweeping;
}

/** Starts the sweep once per process. Safe to call from every route and from startup. */
export function startFleetPower(): void {
  if (runtime.timer) return;
  runtime.timer = setInterval(() => { void sweepFleetPower(); }, SWEEP_MS);
  runtime.timer.unref?.();
  runtime.first = setTimeout(() => { void sweepFleetPower(); }, FIRST_SWEEP_MS);
  runtime.first.unref?.();
}

/** For tests: stops the sweep timers. */
export function stopFleetPower(): void {
  if (runtime.timer) clearInterval(runtime.timer);
  if (runtime.first) clearTimeout(runtime.first);
  runtime.timer = undefined;
  runtime.first = undefined;
  runtime.resumed = false;
}
