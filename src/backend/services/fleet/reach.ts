import { createHash } from 'node:crypto';
import type { FleetProblem, FleetReachPartState, FleetReachPatch, FleetReachView } from '@/shared/types/fleet';
import { innerInterfaces } from '@/utils/containerNetwork';
import { createLogger } from '@/utils/logger';
import { checkSetAddresses, checkToldAddresses, noticeBacklog, sendAddressNotices } from './addressNotices';
import { encryptedHomeAddress } from './addressKinds';
import { addressView, advertisedAddressViews, encryptedHomeAddresses, onAdvertisedChange, setAdvertisedAddresses } from './advertised';
import { cloudflaredMissing, findCloudflared, TunnelSupervisor, type Spawner, type TunnelStatus } from './cloudflared';
import { fleetProblem, problemFrom } from './errors';
import { thisMachineAddresses, thisMachineCertificate } from './identity';
import { networkAddresses, PREFERRED_PORTS, startProtocolListener, type ProtocolListener } from './listener';
import { listLinks } from './links';
import { localOrigin } from './localOrigin';
import { changeReach, readReach, saveReachPatch, settingsView, tunnelToken, type ReachFile } from './reachStore';
import { lookRegularly, type Found } from './regularLook';
import { defaultTailscaleDeps, serveOverTailscale, stopServingOverTailscale, type TailscaleDeps } from './tailscale';

const log = createLogger('backend/services/fleet/reach');

/**
 * How other FLUJOs reach this one (docs/features/fleet.md, "Routes between machines"): the protocol-only listener,
 * Tailscale and the Cloudflare tunnel, kept in step with `<data>/fleet/reach.json`. Every part that stops is started
 * again with a growing pause; a change to the settings applies at once. The addresses each part finds go on this
 * machine's card, and every linked machine is told when they change.
 */

const LISTENER_BACKOFF_MS = { first: 1_000, max: 60_000 };
const CHECK_EVERY_MS = 30_000;
const TAILSCALE_CHECK_MS = 2 * 60_000;
const TOLD_CHECK_MS = 5 * 60_000;
const NOTICE_SWEEP_MS = 60_000;
const NOTICE_DEBOUNCE_MS = 2_000;

interface PartView {
  state: FleetReachPartState;
  problem?: FleetProblem;
}

interface ReachState {
  started: boolean;
  listener?: ProtocolListener;
  listenerView: PartView;
  listenerFailures: number;
  listenerRetry?: ReturnType<typeof setTimeout>;
  tailscale: PartView & { dnsName?: string; address?: string; checkedAt?: number };
  tunnel?: { supervisor: TunnelSupervisor; key: string };
  cloudflare: PartView & { address?: string; restarts: number; program?: string };
  applying?: Promise<void>;
  again: boolean;
  timers: Array<ReturnType<typeof setInterval>>;
  noticeTimer?: ReturnType<typeof setTimeout>;
  /** Until this machine knows which of its addresses work, no card of it goes out. */
  addressesChecked?: Promise<unknown>;
  unsubscribe: Array<() => void>;
  deps: ReachDeps;
  lastToldCheck: number;
}

export interface ReachDeps {
  tailscale: TailscaleDeps;
  spawner?: Spawner;
  ports: readonly number[];
  origin: () => string;
  findCloudflared: (configured: string | undefined) => Promise<string | null>;
}

const defaultDeps = (): ReachDeps => ({
  tailscale: defaultTailscaleDeps,
  ports: PREFERRED_PORTS,
  origin: localOrigin,
  findCloudflared: configured => findCloudflared(configured),
});

const globals = globalThis as typeof globalThis & { __flujoFleetReach?: ReachState };
const shared = (): ReachState => (globals.__flujoFleetReach ??= {
  started: false,
  listenerView: { state: 'off' },
  listenerFailures: 0,
  tailscale: { state: 'off' },
  cloudflare: { state: 'off', restarts: 0 },
  again: false,
  timers: [],
  unsubscribe: [],
  deps: defaultDeps(),
  lastToldCheck: 0,
});

/** Lets tests replace the programs, ports and FLUJO's own origin. */
export function setReachDepsForTests(deps: Partial<ReachDeps> | undefined): void {
  shared().deps = deps ? { ...defaultDeps(), ...deps } : defaultDeps();
}

function listenerBackoff(failures: number): number {
  return Math.min(LISTENER_BACKOFF_MS.max, LISTENER_BACKOFF_MS.first * 2 ** Math.max(0, failures - 1));
}

function wantsListener(file: ReachFile): boolean {
  return file.network || file.tailscale || file.cloudflare.enabled;
}

async function closeListener(state: ReachState): Promise<void> {
  const listener = state.listener;
  state.listener = undefined;
  if (listener) await listener.close();
}

function retryListenerLater(state: ReachState): void {
  if (state.listenerRetry || !state.started) return;
  const delay = listenerBackoff(state.listenerFailures);
  state.listenerRetry = setTimeout(() => {
    state.listenerRetry = undefined;
    applyReachSoon();
  }, delay);
  state.listenerRetry.unref?.();
}

async function ensureListener(state: ReachState, file: ReachFile): Promise<ProtocolListener | undefined> {
  if (!wantsListener(file)) {
    await closeListener(state);
    clearTimeout(state.listenerRetry);
    state.listenerRetry = undefined;
    state.listenerFailures = 0;
    state.listenerView = { state: 'off' };
    return undefined;
  }
  const host = file.network ? '0.0.0.0' : '127.0.0.1';
  if (state.listener && (!state.listener.listening || state.listener.host !== host)) await closeListener(state);
  if (state.listener) return state.listener;
  if (state.listenerRetry) return undefined;
  const ports = file.port ? [file.port, ...state.deps.ports.filter(port => port !== file.port)] : state.deps.ports;
  state.listenerView = { state: state.listenerFailures > 0 ? 'restarting' : 'starting' };
  try {
    const listener = await startProtocolListener({
      host,
      ports,
      origin: state.deps.origin,
      certificate: thisMachineCertificate,
      onError: error => {
        log.warn('The fleet listener stopped', error);
        state.listenerView = { state: 'restarting', problem: fleetProblem('PEER_UNREACHABLE', 'The fleet listener stopped.', { detail: error.message }) };
        applyReachSoon();
      },
      onCallFailed: error => log.error('A fleet call through the listener failed on this computer', error),
    });
    state.listener = listener;
    state.listenerFailures = 0;
    state.listenerView = { state: 'on' };
    if (listener.port !== file.port) {
      await changeReach(current => ({ file: { ...current, port: listener.port }, result: undefined }))
        .catch(error => log.warn('Could not keep the fleet listener\'s port', error));
    }
    log.info(`Fleet listener on ${host}:${listener.port} (only fleet calls are answered there)`);
    return listener;
  } catch (error) {
    state.listenerFailures += 1;
    state.listenerView = {
      state: 'failed',
      problem: fleetProblem('PEER_UNREACHABLE', 'FLUJO could not open its fleet listener.', {
        detail: error instanceof Error ? error.message : String(error),
        action: `FLUJO tries again in ${Math.round(listenerBackoff(state.listenerFailures) / 1000)} seconds.`,
      }),
    };
    retryListenerLater(state);
    return undefined;
  }
}

async function applyTailscale(state: ReachState, file: ReachFile, listener: ProtocolListener | undefined, force: boolean): Promise<void> {
  const deps = state.deps.tailscale;
  if (!file.tailscale) {
    setAdvertisedAddresses('tailscale', []);
    state.tailscale = { state: 'off' };
    const added = file.tailscaleServe;
    if (!added) return;
    const problem = await stopServingOverTailscale(added.httpsPort, added.target, deps);
    if (problem) {
      state.tailscale = { state: 'off', problem };
      return;
    }
    await changeReach(current => {
      const { tailscaleServe: _removed, ...rest } = current;
      return { file: rest as ReachFile, result: undefined };
    });
    return;
  }
  if (!listener) {
    setAdvertisedAddresses('tailscale', []);
    state.tailscale = { state: 'starting' };
    return;
  }
  const target = `http://127.0.0.1:${listener.port}`;
  const recent = Date.now() - (state.tailscale.checkedAt ?? 0) < TAILSCALE_CHECK_MS;
  if (!force && recent && (state.tailscale.state !== 'on' || file.tailscaleServe?.target === target)) return;
  const served = await serveOverTailscale(target, file.tailscaleServe, deps);
  if (!served.ok) {
    setAdvertisedAddresses('tailscale', []);
    const status = served.problem.code === 'PROGRAM_MISSING' ? 'not-installed'
      : /not signed in|not running/i.test(served.problem.message) ? 'signed-out' : 'failed';
    state.tailscale = { state: status, problem: served.problem, checkedAt: Date.now() };
    return;
  }
  if (file.tailscaleServe?.httpsPort !== served.httpsPort || file.tailscaleServe?.target !== target) {
    await changeReach(current => ({ file: { ...current, tailscaleServe: { httpsPort: served.httpsPort, target } }, result: undefined }));
  }
  state.tailscale = {
    state: 'on', address: served.address, dnsName: new URL(served.address).hostname, checkedAt: Date.now(),
    ...(served.problem ? { problem: served.problem } : {}),
  };
  setAdvertisedAddresses('tailscale', [served.address]);
}

function onTunnelChange(state: ReachState, status: TunnelStatus): void {
  state.cloudflare = {
    ...state.cloudflare,
    state: status.state === 'off' ? 'off' : status.state,
    restarts: status.restarts,
    ...(status.address ? { address: status.address } : { address: undefined }),
    ...(status.problem ? { problem: status.problem } : { problem: undefined }),
  };
  setAdvertisedAddresses('cloudflare', status.state === 'on' && status.address ? [status.address] : []);
}

async function stopTunnel(state: ReachState): Promise<void> {
  const tunnel = state.tunnel;
  state.tunnel = undefined;
  setAdvertisedAddresses('cloudflare', []);
  if (tunnel) await tunnel.supervisor.stop();
}

async function applyCloudflare(state: ReachState, file: ReachFile, listener: ProtocolListener | undefined): Promise<void> {
  const settings = file.cloudflare;
  if (!settings.enabled) {
    await stopTunnel(state);
    state.cloudflare = { state: 'off', restarts: 0 };
    return;
  }
  if (!listener) {
    await stopTunnel(state);
    state.cloudflare = { state: 'starting', restarts: 0 };
    return;
  }
  const program = await state.deps.findCloudflared(settings.program);
  if (!program) {
    await stopTunnel(state);
    state.cloudflare = { state: 'not-installed', restarts: 0, problem: cloudflaredMissing(settings.program) };
    return;
  }
  const token = settings.mode === 'named' ? await tunnelToken(file).catch(error => {
    state.cloudflare = { state: 'failed', restarts: 0, program, problem: problemFrom(error) };
    return null;
  }) : undefined;
  if (token === null) {
    await stopTunnel(state);
    return;
  }
  const key = [settings.mode, program, listener.port, settings.hostname ?? '', token ? createHash('sha256').update(token).digest('hex') : ''].join('|');
  if (state.tunnel?.key === key) return;
  await stopTunnel(state);
  state.cloudflare = { state: 'starting', restarts: 0, program };
  const supervisor = new TunnelSupervisor(
    { mode: settings.mode, program, port: listener.port, ...(token ? { token } : {}), ...(settings.hostname ? { hostname: settings.hostname } : {}) },
    status => { if (state.tunnel?.supervisor === supervisor) onTunnelChange(state, status); },
    state.deps.spawner,
  );
  state.tunnel = { supervisor, key };
}

const checkTold = () => checkToldAddresses().catch(error => log.warn('Could not check the addresses this machine was told', error));
const checkSet = () => checkSetAddresses().catch(error => log.warn('Could not check the addresses that were set for this machine', error));

async function applyOnce(force: boolean): Promise<void> {
  const state = shared();
  const file = await readReach();
  const before = state.listener;
  const listener = state.started ? await ensureListener(state, file) : undefined;
  if (listener && listener !== before) state.addressesChecked = Promise.all([state.addressesChecked, checkSet()]);
  setAdvertisedAddresses('network', file.network && listener && listener.host === '0.0.0.0' ? networkAddresses(listener.port, await innerInterfaces()) : []);
  await applyTailscale(state, file, listener, force).catch(error => {
    state.tailscale = { state: 'failed', problem: problemFrom(error) };
  });
  await applyCloudflare(state, file, listener).catch(error => {
    state.cloudflare = { state: 'failed', restarts: state.cloudflare.restarts, problem: problemFrom(error) };
  });
}

/** Brings what runs in step with the settings (one pass at a time; a change during a pass runs another). */
export function applyReach(force = false): Promise<void> {
  const state = shared();
  if (state.applying) {
    state.again = true;
    return state.applying;
  }
  const run = (async () => {
    let first = true;
    do {
      state.again = false;
      await applyOnce(force && first).catch(error => log.warn('Could not apply the fleet reach settings', error));
      first = false;
    } while (state.again);
  })().finally(() => { state.applying = undefined; });
  state.applying = run;
  return run;
}

function applyReachSoon(): void {
  void applyReach();
}

function noticesSoon(state: ReachState): void {
  clearTimeout(state.noticeTimer);
  state.noticeTimer = setTimeout(() => { void Promise.resolve(state.addressesChecked).then(sendAddressNotices); }, NOTICE_DEBOUNCE_MS);
  state.noticeTimer.unref?.();
}

/** Addresses are only told to, and heard from, linked machines. */
const withLinks = (task: () => Promise<unknown>) => async (): Promise<Found> => {
  if ((await listLinks()).length === 0) return 'nothing';
  await task();
  return 'something';
};

/** Starts the listener, Tailscale and tunnel parts the settings ask for, and keeps them running (once per process). */
export async function startReach(): Promise<void> {
  const state = shared();
  if (state.started) return;
  state.started = true;
  state.unsubscribe.push(onAdvertisedChange(() => noticesSoon(state)));
  state.timers.push(
    lookRegularly(CHECK_EVERY_MS, async () => {
      await applyReach();
      const file = await readReach();
      return wantsListener(file) || file.tailscaleServe ? 'something' : 'nothing';
    }),
    lookRegularly(NOTICE_SWEEP_MS, withLinks(() => sendAddressNotices())),
    lookRegularly(TOLD_CHECK_MS, withLinks(() => Promise.all([checkTold(), checkSet()]))),
  );
  const applied = applyReach(true);
  state.addressesChecked = applied.then(() => Promise.all([checkTold(), checkSet()]));
  await applied;
  noticesSoon(state);
}

/** Stops the listener and cloudflared (a FLUJO shutting down, tests). The Tailscale entry stays until the setting goes off. */
export async function stopReach(): Promise<void> {
  const state = shared();
  state.started = false;
  for (const timer of state.timers.splice(0)) clearInterval(timer);
  for (const unsubscribe of state.unsubscribe.splice(0)) unsubscribe();
  clearTimeout(state.noticeTimer);
  clearTimeout(state.listenerRetry);
  state.listenerRetry = undefined;
  await state.applying?.catch(() => undefined);
  await stopTunnel(state);
  await closeListener(state);
  for (const source of ['network', 'tailscale', 'cloudflare'] as const) setAdvertisedAddresses(source, []);
  state.listenerView = { state: 'off' };
  state.listenerFailures = 0;
  state.tailscale = { state: 'off' };
  state.cloudflare = { state: 'off', restarts: 0 };
}

/** `GET /api/fleet/reach`: the settings and what runs now. */
export async function reachView(): Promise<FleetReachView> {
  const state = shared();
  const file = await readReach();
  const backlog = await noticeBacklog().catch(error => ({ pending: 0, problem: problemFrom(error) }));
  const encrypted = encryptedHomeAddresses();
  const bestWay = (address: string) => (encrypted.includes(encryptedHomeAddress(address)) ? encryptedHomeAddress(address) : address);
  const fromSetting = thisMachineAddresses().map(address => addressView(bestWay(address), 'setting'));
  const advertised = advertisedAddressViews().map(entry => addressView(bestWay(entry.address), entry.source));
  const listener = state.listener;
  return {
    settings: settingsView(file),
    listener: {
      ...state.listenerView,
      ...(listener ? { port: listener.port, reach: listener.host === '0.0.0.0' ? 'network' as const : 'loopback' as const } : {}),
    },
    tailscale: {
      state: state.tailscale.state,
      ...(state.tailscale.dnsName ? { dnsName: state.tailscale.dnsName } : {}),
      ...(state.tailscale.address ? { address: state.tailscale.address } : {}),
      ...(state.tailscale.problem ? { problem: state.tailscale.problem } : {}),
    },
    cloudflare: {
      state: state.cloudflare.state,
      mode: file.cloudflare.mode,
      ...(state.cloudflare.address ? { address: state.cloudflare.address } : {}),
      ...(file.cloudflare.mode === 'quick' ? { buffered: true } : {}),
      restarts: state.cloudflare.restarts,
      ...(state.cloudflare.program ? { program: state.cloudflare.program } : {}),
      ...(state.cloudflare.problem ? { problem: state.cloudflare.problem } : {}),
    },
    ...(fromSetting.length === 0 && (await innerInterfaces()).size > 0 ? { isInsideContainer: true } : {}),
    addresses: [...fromSetting, ...advertised.filter(entry => !fromSetting.some(item => item.address === entry.address))],
    pendingNotices: backlog.pending,
    ...(backlog.problem ? { noticeProblem: backlog.problem } : {}),
  };
}

/** `PATCH /api/fleet/reach`: saves the change, applies it (bounded by what each part needs) and answers the new view. */
export async function changeReachSettings(patch: FleetReachPatch): Promise<FleetReachView> {
  await saveReachPatch(patch);
  const state = shared();
  if (patch.tailscale !== undefined) state.tailscale = { ...state.tailscale, checkedAt: 0 };
  if (state.started) await applyReach(true);
  else await startReach();
  return reachView();
}
