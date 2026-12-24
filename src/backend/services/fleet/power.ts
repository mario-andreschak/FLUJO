import { isFleetMachineBusy, type FleetLinkRecord, type FleetLocalBusyState, type FleetProviderMachineRef } from '@/shared/types/fleet';
import { openAccount } from './accounts';
import { fleetJson } from './client';
import { problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { listLinks } from './links';
import { machineAction, machineName, powerEntry, renewMachine, restoreMachine, resumeCreations, sandboxStartedAt } from './machines';
import { adapterFor } from './providers';
import { lookRegularly, type Found } from './regularLook';
import { machineCardAnswers } from './routes';

/**
 * Sleep when idle (#1885). Every minute this FLUJO looks at the machines it made in sleep-when-idle mode:
 * - used within `idleMinutes` (a fleet call, or the machine said it was busy): the provider's own stop time is
 *   pushed forward (RunPod `stopAt`, a connection through Modal's tunnel), so the machine still stops by itself if
 *   this FLUJO goes away, and not while it works;
 * - unused for `idleMinutes`: the machine is asked on `GET /api/fleet/local/describe` whether chats, agent runs or
 *   swarms are working; only when it says no (or has not answered for three sweeps while its provider bills it) it
 *   is put to sleep.
 * Modal ends every sandbox after 24 hours, so a running Modal machine that is still wanted is started again before
 * that, at a moment it is not working when there is one. An always-on Modal machine that Modal ended anyway is started
 * again, unless a sleep action put it to sleep. Unfinished creations, and removals that could not reach the provider,
 * are tried again on every sweep.
 */

const SWEEP_MS = 60_000;
const FIRST_SWEEP_MS = 20_000;
const KEEPALIVE_EVERY_MS = 10 * 60_000;
const KEEPALIVE_MARGIN_MS = 30 * 60_000;
/** From here a Modal sandbox is renewed at the first sweep where it says it is not working. */
const MODAL_RENEW_FROM_MS = 21 * 60 * 60_000;
/** From here it is renewed even while it works: Modal ends it at 24 hours either way. */
const MODAL_RENEW_BY_MS = 23 * 60 * 60_000;
/** How long an always-on Modal machine seen running is trusted to still run before its provider is asked again. */
const ALWAYS_ON_CHECK_MS = 5 * 60_000;
const ASLEEP_FRESH_MS = 10 * 60_000;
const UNREACHABLE_SWEEPS_BEFORE_SLEEP = 3;
const DESCRIBE_PATH = '/api/fleet/local/describe';

interface PowerRuntime {
  timer?: ReturnType<typeof setInterval>;
  first?: ReturnType<typeof setTimeout>;
  sweeping?: Promise<Found>;
  lastProblem?: string;
}

const state = globalThis as typeof globalThis & { __flujoFleetPowerRuntime?: PowerRuntime };
const runtime = (state.__flujoFleetPowerRuntime ??= {});

/** True while chats, agent runs or swarms are working on the machine (the shared reading of its describe answer). */
export const isBusy = isFleetMachineBusy;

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

/** The provider's word on whether the machine runs, remembered for the other checks of this sweep. */
async function providerState(ref: FleetProviderMachineRef, machineId: string) {
  const entry = powerEntry(machineId);
  const account = await openAccount(ref.accountId);
  const status = await adapterFor(ref.provider).status(account, ref, { signal: AbortSignal.timeout(20_000) });
  entry.state = status.state;
  entry.stateAt = Date.now();
  return status.state;
}

/**
 * Whether the machine says it is working. One that does not answer (busy, or the network failed for a moment) counts
 * as working, and that is told once: it is renewed when it says it is not working, or from 23 hours on.
 */
async function working(link: FleetLinkRecord): Promise<boolean> {
  try {
    return isFleetMachineBusy(await fleetJson<FleetLocalBusyState>(link.machineId, DESCRIBE_PATH, { timeoutMs: 20_000, background: true }));
  } catch (error) {
    reportOnce(`"${machineName(link)}" did not say whether it is working; it is renewed when it says it is not, or 23 hours after it started.`, error, link.machineId);
    return true;
  }
}

/**
 * Renews a Modal sandbox before Modal's 24-hour limit by starting it again on the same volume. Only a sandbox that
 * runs and is still wanted is renewed: always on, or sleep when idle but used. One the person put to sleep stays
 * asleep, and one that is working is left alone until the limit is close. `renewMachine` checks again under the
 * machine's lock, so a sleep pressed meanwhile wins.
 */
async function renewModal(link: FleetLinkRecord, ref: FleetProviderMachineRef, now: number): Promise<boolean> {
  if (ref.provider !== 'modal') return false;
  const startedAt = sandboxStartedAt(ref);
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started) || now - started < MODAL_RENEW_FROM_MS) return false;
  const entry = powerEntry(link.machineId);
  if (ref.power === 'sleep-when-idle' && now - entry.lastActivity >= ref.idleMinutes * 60_000) return false;
  if (entry.state === 'sleeping' && entry.stateAt && now - entry.stateAt < ASLEEP_FRESH_MS) return false;
  if (await providerState(ref, link.machineId) !== 'online') return false;
  if (now - started < MODAL_RENEW_BY_MS && await working(link)) return false;
  return renewMachine(link.machineId, startedAt);
}

/**
 * Modal ends sandboxes by itself: at its 24-hour limit while this computer was off, after a renewal that failed half
 * way, or by the idle limit a sandbox keeps from before its machine was switched to always on. An always-on Modal
 * machine that is not running is started again, unless a sleep action put it to sleep (`restoreMachine` checks).
 */
async function restoreModal(link: FleetLinkRecord, ref: FleetProviderMachineRef, now: number): Promise<boolean> {
  if (ref.provider !== 'modal' || ref.power !== 'always-on') return false;
  const entry = powerEntry(link.machineId);
  if (entry.state === 'online' && entry.stateAt && now - entry.stateAt < ALWAYS_ON_CHECK_MS) return false;
  return restoreMachine(link.machineId);
}

async function sweepOne(link: FleetLinkRecord & { managed: FleetProviderMachineRef }, now: number): Promise<void> {
  const ref = link.managed;
  const entry = powerEntry(link.machineId);
  if (entry.waking) return;
  if (await renewModal(link, ref, now)) return;
  if (await restoreModal(link, ref, now)) return;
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
  if (await providerState(ref, link.machineId) !== 'online') return;

  const callsBefore = entry.calls;
  let described: FleetLocalBusyState | null = null;
  let failed = false;
  let failure: unknown;
  try {
    described = await fleetJson<FleetLocalBusyState>(link.machineId, DESCRIBE_PATH, { timeoutMs: 20_000, background: true });
    entry.unreachable = 0;
    entry.toldSlow = undefined;
  } catch (error) {
    failed = true;
    failure = error;
  }
  if (entry.calls !== callsBefore) return;
  if (failed) {
    entry.unreachable = (entry.unreachable ?? 0) + 1;
    if (entry.unreachable < UNREACHABLE_SWEEPS_BEFORE_SLEEP) return;
    const problem = problemFrom(failure);
    if (problem.code === 'PEER_TIMEOUT' && await machineCardAnswers(link)) {
      entry.unreachable = 0;
      if (!entry.toldSlow) {
        entry.toldSlow = true;
        recordFleetEvent({ kind: 'problem', machineId: link.machineId, text: `"${machineName(link)}" is too slow to say whether it is working; it stays awake until it says it is not.`, problem });
      }
      return;
    }
    reportOnce(`"${machineName(link)}" has not answered for ${entry.unreachable} minutes while its provider runs it; it is put to sleep.`, failure, link.machineId);
  }
  if (described && isFleetMachineBusy(described)) {
    entry.lastActivity = Date.now();
    entry.lastKeepAlive = undefined;
    return;
  }
  await machineAction(link.machineId, { action: 'sleep' });
  entry.unreachable = 0;
  recordFleetEvent({ kind: 'machine.state', machineId: link.machineId, text: `"${machineName(link)}" went to sleep after ${ref.idleMinutes} minutes without use.` });
}

/** One pass over the machines this FLUJO made. Runs one at a time; a second call waits for the running one. */
export function sweepFleetPower(now = Date.now()): Promise<Found> {
  if (runtime.sweeping) return runtime.sweeping;
  runtime.sweeping = (async (): Promise<Found> => {
    let unfinished = false;
    try {
      unfinished = !await resumeCreations();
    } catch (error) {
      unfinished = true;
      reportOnce('Machines that were being made or removed could not be checked yet; FLUJO tries again in a minute.', error);
    }
    const made = (await listLinks()).filter((link) => link.managed && !link.revokedAt);
    for (const link of made) {
      try {
        await sweepOne(link as FleetLinkRecord & { managed: FleetProviderMachineRef }, now);
      } catch (error) {
        reportOnce(`Checking whether "${machineName(link)}" can sleep failed; FLUJO tries again in a minute.`, error, link.machineId);
      }
    }
    return unfinished || made.length > 0 ? 'something' : 'nothing';
  })().catch((error: unknown): Found => {
    reportOnce('Checking the cloud machines failed; FLUJO tries again in a minute.', error);
    return 'something';
  }).finally(() => { runtime.sweeping = undefined; });
  return runtime.sweeping;
}

/** Starts the sweep once per process. Safe to call from every route and from startup. */
export function startFleetPower(): void {
  if (runtime.timer) return;
  runtime.timer = lookRegularly(SWEEP_MS, () => sweepFleetPower());
  runtime.first = setTimeout(() => { void sweepFleetPower(); }, FIRST_SWEEP_MS);
  runtime.first.unref?.();
}

/** For tests: stops the sweep timers. */
export function stopFleetPower(): void {
  if (runtime.timer) clearInterval(runtime.timer);
  if (runtime.first) clearTimeout(runtime.first);
  runtime.timer = undefined;
  runtime.first = undefined;
}
