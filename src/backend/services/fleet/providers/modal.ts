import type { ModalClient, Sandbox, SandboxCreateParams } from 'modal';
import type { FleetCostHint, FleetMachineSize, FleetPowerMode, FleetProviderMachineRef, FleetCpuSizePresetId, FleetSizePreset } from '@/shared/types/fleet';
import { FleetError, isFleetError } from '../errors';
import { HOURS_PER_MONTH, type FleetProviderAdapter, type ProviderAccount, type ProviderCallOptions, type ProviderChange, type ProviderMachine, type ProviderRuntime } from './types';

/**
 * Modal (official JS SDK `modal`).
 *
 * - A Sandbox from the official image with an encrypted tunnel on port 4200; the tunnel URL is the address.
 * - FLUJO's data lives on a Modal Volume (`flujo-fleet-<key>`) mounted at `/data`, in its folder `/data/flujo`: Modal
 *   mounts a Volume as a link, and FLUJO refuses a linked data folder and a link above its Codex login, so the folder
 *   inside it is a real one and FLUJO starts with that folder's real path. The
 *   Volume is of version 2: version 1 refuses hard links, which FLUJO uses to publish its lock and key files. Modal commits a Volume every few
 *   seconds while the Sandbox runs and once more when it ends, whatever ends it (sleep, the idle timeout, the 24 h
 *   limit). So sleep is "terminate", wake is "a new Sandbox on the same Volume" (with a new tunnel URL), and an
 *   always-on machine is renewed the same way before Modal's 24 h limit.
 * - Sleep-when-idle Sandboxes get Modal's own idle timeout, `idleMinutes` plus a margin: with no connection through
 *   the tunnel for that long Modal ends the Sandbox, so it never runs on while this FLUJO is off. The margin lets this
 *   FLUJO decide first: it asks the machine whether it is working before the timeout runs out, and while it is used
 *   or working `keepAlive` opens a connection through the tunnel, which starts Modal's idle time again. The data
 *   stays on the Volume.
 * - An update is a restart on the new image: a new Sandbox on the same Volume.
 * - Secrets reach the Sandbox as a Modal Secret, never as plain environment.
 */

export const MODAL_APP = 'flujo-fleet';
const PORT = 4200;
const VOLUME_PATH = '/data';
export const VOLUME_VERSION = 2;
export const START_ON_REAL_DATA_PATH = 'mkdir -p "$FLUJO_DATA_DIR" && FLUJO_DATA_DIR="$(cd "$FLUJO_DATA_DIR" && pwd -P)" && export FLUJO_DATA_DIR'
  + ` && exec node scripts/launch-next.mjs start -p ${PORT} -H 0.0.0.0`;
export const MODAL_DATA_DIR = `${VOLUME_PATH}/flujo`;
const MAX_LIFETIME_MS = 24 * 60 * 60_000;
/** How much longer than the person's idle minutes Modal waits before it ends an unused Sandbox. */
export const MODAL_IDLE_MARGIN_MINUTES = 15;
const CALL_TIMEOUT_MS = 60_000;
const CARD_PATH = '/api/fleet/protocol/card';
const USD_PER_CORE_SECOND = 0.00003942;
const USD_PER_GIB_SECOND = 0.00000667;
const TOKENS_PAGE = 'https://modal.com/settings/tokens';
const USAGE_PAGE = 'https://modal.com/settings/usage';

/** vCPUs as the person sees them; Modal reserves physical cores (one core = two vCPUs) and lets a Sandbox burst. */
function resources(size: FleetMachineSize): Pick<SandboxCreateParams, 'cpu' | 'cpuLimit' | 'memoryMiB' | 'memoryLimitMiB' | 'gpu'> {
  const cores = Math.max(0.125, size.cpus / 8);
  return {
    cpu: cores,
    cpuLimit: Math.max(cores, size.cpus / 2),
    memoryMiB: Math.round(size.memoryGb * 1024),
    memoryLimitMiB: Math.round(size.memoryGb * 2 * 1024),
    ...(size.gpu ? { gpu: size.gpu } : {}),
  };
}

function hourly(cores: number, memoryGib: number): number {
  return (cores * USD_PER_CORE_SECOND + memoryGib * USD_PER_GIB_SECOND) * 3600;
}

function costOf(size: FleetMachineSize, power: FleetPowerMode): FleetCostHint {
  const limits = resources(size);
  const idle = hourly(limits.cpu ?? 0.125, size.memoryGb);
  const busy = hourly(limits.cpuLimit ?? 1, size.memoryGb * 2);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return {
    perHourUsd: round(idle),
    sleepingPerMonthUsd: 0,
    note: `${size.gpu ? 'Plus the GPU. ' : ''}Up to $${round(busy)} an hour while working hard (Modal bills what is used). `
      + (power === 'always-on' ? `About $${(idle * HOURS_PER_MONTH).toFixed(0)} a month when mostly idle.` : 'Nothing while asleep: the data volume is free up to 1 TB.'),
    notes: [
      ...(size.gpu ? [{ code: 'plus-gpu' as const }] : []),
      { code: 'busy-up-to', usd: round(busy) },
      power === 'always-on' ? { code: 'month-mostly-idle', usd: Math.round(idle * HOURS_PER_MONTH) } : { code: 'asleep-free' },
    ],
  };
}

const PRESET_SIZES: Record<FleetCpuSizePresetId, FleetMachineSize> = {
  small: { cpus: 2, memoryGb: 2, diskGb: 20 },
  medium: { cpus: 4, memoryGb: 4, diskGb: 20 },
  large: { cpus: 8, memoryGb: 8, diskGb: 40 },
};

function grpcCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code: unknown }).code;
  return typeof code === 'number' ? code : undefined;
}

/** Turns a Modal SDK failure into a problem with Modal's own words. */
export function modalProblem(error: unknown, doing: string): FleetError {
  if (isFleetError(error)) return error;
  const words = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.constructor.name : '';
  const code = grpcCode(error);
  if (code === 16 || /UNAUTHENTICATED|token (not found|.*invalid)|invalid token/i.test(words)) {
    return FleetError.of('PROVIDER_AUTH_REJECTED', 'Modal refused the token.', {
      detail: words,
      action: 'Check that the token ID (starts with ak-) and the token secret (starts with as-) belong together, or create a new token pair on Modal\'s token page.',
      href: TOKENS_PAGE,
    });
  }
  if (code === 7 || /PERMISSION_DENIED/i.test(words)) {
    return FleetError.of('PROVIDER_PERMISSION', `This Modal token may not ${doing}.`, { detail: words, action: 'Use a token of a workspace member who may create apps and sandboxes.', href: TOKENS_PAGE });
  }
  if (/spend limit|billing|payment|credits? (exhausted|ran out)|out of credit/i.test(words)) {
    return FleetError.of('PROVIDER_BALANCE_LOW', `Modal stopped the workspace from spending more, so it cannot ${doing}.`, { detail: words, action: 'Raise the spend limit or add a payment method in Modal\'s usage settings.', href: USAGE_PAGE });
  }
  if (code === 8 || name === 'ResourceExhaustedError' || /RESOURCE_EXHAUSTED|quota|too many/i.test(words)) {
    return FleetError.of('PROVIDER_QUOTA', `Modal's limits do not allow this right now, so it cannot ${doing}.`, { detail: words, action: 'Stop another Modal sandbox or wait a moment, then try again.' });
  }
  if (code === 14 || code === 4 || name === 'TimeoutError' || /UNAVAILABLE|DEADLINE_EXCEEDED|ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(words)) {
    return FleetError.of('PROVIDER_UNAVAILABLE', 'Modal did not answer in time.', { detail: words, action: 'Check the internet connection and try again in a minute.' });
  }
  if (code === 5 || name === 'NotFoundError') {
    return FleetError.of('MACHINE_NOT_FOUND', 'Modal no longer has this machine.', { detail: words });
  }
  return FleetError.of('PROVIDER_REFUSED', `Modal refused to ${doing}.`, { detail: words });
}

function isNotFound(error: unknown): boolean {
  return grpcCode(error) === 5 || (error instanceof Error && error.constructor.name === 'NotFoundError');
}

async function withModal<T>(account: ProviderAccount, doing: string, run: (client: ModalClient) => Promise<T>): Promise<T> {
  const tokenId = account.secret.tokenId?.trim();
  const tokenSecret = account.secret.tokenSecret?.trim();
  if (!tokenId || !tokenSecret) {
    throw FleetError.of('INVALID_REQUEST', 'Paste both the Modal token ID and the token secret.', { href: TOKENS_PAGE });
  }
  const { ModalClient: Client } = await import('modal');
  const client = new Client({ tokenId, tokenSecret, timeoutMs: CALL_TIMEOUT_MS, maxRetries: 3 });
  try {
    return await run(client);
  } catch (error) {
    throw modalProblem(error, doing);
  } finally {
    client.close();
  }
}

function bounded<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(FleetError.of('PROVIDER_UNAVAILABLE', `Modal took too long to ${what}.`, { action: 'Try again in a minute.' })), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function volumeName(machineKey: string): string {
  return `flujo-fleet-${machineKey}`;
}

function sandboxName(machineKey: string): string {
  return `flujo-${machineKey}`;
}

interface StartInput {
  machineKey: string;
  size: FleetMachineSize;
  power: FleetPowerMode;
  idleMinutes: number;
  region?: string;
  runtime: ProviderRuntime;
}

async function startSandbox(client: ModalClient, input: StartInput, options: ProviderCallOptions): Promise<{ sandbox: Sandbox; url: string }> {
  const journal = options.journal;
  await journal?.before('open-volume');
  const volume = await bounded(client.volumes.fromName(volumeName(input.machineKey), { createIfMissing: true, version: VOLUME_VERSION }), CALL_TIMEOUT_MS, 'make the data volume');
  await journal?.after('open-volume', { volume: volumeName(input.machineKey) });
  const app = await bounded(client.apps.fromName(MODAL_APP, { createIfMissing: true }), CALL_TIMEOUT_MS, 'open the FLUJO app');
  const image = client.images.fromRegistry(input.runtime.image);
  const secret = await client.secrets.fromObject(input.runtime.secrets);
  journal?.progress?.('Modal is starting the machine (the first start downloads the FLUJO image).');
  await journal?.before('create-sandbox');
  const sandbox = await bounded(client.sandboxes.create(app, image, {
    ...resources(input.size),
    timeoutMs: MAX_LIFETIME_MS,
    ...(input.power === 'sleep-when-idle' ? { idleTimeoutMs: (input.idleMinutes + MODAL_IDLE_MARGIN_MINUTES) * 60_000 } : {}),
    workdir: '/app',
    command: ['sh', '-c', START_ON_REAL_DATA_PATH],
    env: { ...input.runtime.env, FLUJO_FLEET_KIND: 'modal', FLUJO_DATA_DIR: MODAL_DATA_DIR },
    secrets: [secret],
    volumes: { [VOLUME_PATH]: volume },
    encryptedPorts: [PORT],
    name: sandboxName(input.machineKey),
    tags: { flujo_fleet: input.machineKey },
    ...(input.region ? { regions: [input.region] } : {}),
  }), 10 * 60_000, 'start the machine');
  await journal?.after('create-sandbox', { sandbox: sandbox.sandboxId });
  const tunnels = await bounded(sandbox.tunnels(5 * 60_000), 5 * 60_000 + 10_000, 'open the machine\'s address');
  const tunnel = tunnels[PORT];
  if (!tunnel) throw FleetError.of('MACHINE_BOOT_FAILED', 'Modal started the machine without an address.', { detail: `tunnels: ${Object.keys(tunnels).join(', ') || 'none'}` });
  return { sandbox, url: tunnel.url.replace(/\/$/, '') };
}

async function stopSandbox(client: ModalClient, sandboxId: string): Promise<void> {
  let sandbox: Sandbox;
  try {
    sandbox = await bounded(client.sandboxes.fromId(sandboxId), CALL_TIMEOUT_MS, 'find the machine');
  } catch (error) {
    if (isNotFound(error)) return;
    throw error;
  }
  if (await bounded(sandbox.poll(), CALL_TIMEOUT_MS, 'read the machine') !== null) return;
  await bounded(sandbox.terminate({ wait: true }), 3 * 60_000, 'stop the machine and save its data');
}

function refAfterStart(ref: FleetProviderMachineRef, sandbox: Sandbox, url: string, size: FleetMachineSize, image: string): FleetProviderMachineRef {
  return { ...ref, providerMachineId: sandbox.sandboxId, size, url, image, resources: { ...ref.resources, sandbox: sandbox.sandboxId, startedAt: new Date().toISOString() } };
}

async function restartOn(account: ProviderAccount, ref: FleetProviderMachineRef, size: FleetMachineSize, runtime: ProviderRuntime, options: ProviderCallOptions, doing: string): Promise<ProviderChange> {
  return withModal(account, doing, async (client) => {
    await options.journal?.before('stop-sandbox');
    await stopSandbox(client, ref.providerMachineId);
    await options.journal?.after('stop-sandbox');
    const machineKey = ref.resources.machineKey;
    if (!machineKey) throw FleetError.of('INTERNAL', 'This Modal machine has no key, so its data volume cannot be found.');
    const { sandbox, url } = await startSandbox(client, { machineKey, size, power: ref.power, idleMinutes: ref.idleMinutes, region: ref.region, runtime }, options);
    return { ref: refAfterStart(ref, sandbox, url, size, runtime.image), address: url };
  });
}

export const modalAdapter: FleetProviderAdapter = {
  provider: 'modal',
  bootTimeoutMs: 8 * 60_000,

  async check(account) {
    return withModal(account, 'check the token', async (client) => {
      const info = await bounded(client.cpClient.tokenInfoGet({}, { timeoutMs: 20_000 }), 25_000, 'check the token');
      return { identity: info.workspaceName ? `workspace ${info.workspaceName}` : undefined };
    });
  },

  sizes() {
    return (Object.keys(PRESET_SIZES) as FleetCpuSizePresetId[]).map((id) => {
      const size = PRESET_SIZES[id];
      const limits = resources(size);
      return { id, size, providerType: `Sandbox, ${limits.cpu} to ${limits.cpuLimit} cores, ${size.memoryGb} GB`, cost: costOf(size, 'sleep-when-idle') };
    });
  },

  costHint({ size, power }) {
    return costOf(size, power);
  },

  async create(account, spec, options = {}) {
    return withModal(account, 'make a machine', async (client) => {
      const { sandbox, url } = await startSandbox(client, {
        machineKey: spec.machineKey, size: spec.size, power: spec.power, idleMinutes: spec.idleMinutes, region: spec.region,
        runtime: { image: spec.image, env: spec.env, secrets: spec.secrets },
      }, options);
      const ref: FleetProviderMachineRef = {
        provider: 'modal', accountId: account.accountId, providerMachineId: sandbox.sandboxId,
        resources: { app: MODAL_APP, volume: volumeName(spec.machineKey), sandbox: sandbox.sandboxId, machineKey: spec.machineKey, name: spec.name, startedAt: new Date().toISOString() },
        region: spec.region, size: spec.size, power: spec.power, idleMinutes: spec.idleMinutes, url, image: spec.image, createdAt: new Date().toISOString(),
      };
      return { ref, address: url } satisfies ProviderMachine;
    });
  },

  async status(account, ref) {
    return withModal(account, 'read the machine', async (client) => {
      try {
        const sandbox = await bounded(client.sandboxes.fromId(ref.providerMachineId), CALL_TIMEOUT_MS, 'find the machine');
        const exit = await bounded(sandbox.poll(), CALL_TIMEOUT_MS, 'read the machine');
        return exit === null
          ? { state: 'online' as const, address: ref.url, cost: costOf(ref.size, ref.power) }
          : { state: 'sleeping' as const, cost: costOf(ref.size, ref.power), detail: `The sandbox ended (exit code ${exit}); its data is kept on the volume.` };
      } catch (error) {
        if (isNotFound(error)) return { state: 'sleeping' as const, cost: costOf(ref.size, ref.power), detail: 'No sandbox runs; the data is kept on the volume.' };
        throw error;
      }
    });
  },

  async wake(account, ref, runtime, options = {}) {
    return withModal(account, 'wake the machine', async (client) => {
      try {
        const sandbox = await bounded(client.sandboxes.fromId(ref.providerMachineId), CALL_TIMEOUT_MS, 'find the machine');
        if (await bounded(sandbox.poll(), CALL_TIMEOUT_MS, 'read the machine') === null && ref.url) return { ref, address: ref.url };
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      const machineKey = ref.resources.machineKey;
      if (!machineKey) throw FleetError.of('INTERNAL', 'This Modal machine has no key, so its data volume cannot be found.');
      const { sandbox, url } = await startSandbox(client, { machineKey, size: ref.size, power: ref.power, idleMinutes: ref.idleMinutes, region: ref.region, runtime }, options);
      return { ref: refAfterStart(ref, sandbox, url, ref.size, runtime.image), address: url };
    });
  },

  async sleep(account, ref, options = {}) {
    await withModal(account, 'put the machine to sleep', async (client) => {
      await options.journal?.before('stop-sandbox');
      await stopSandbox(client, ref.providerMachineId);
      await options.journal?.after('stop-sandbox');
    });
  },

  async restart(account, ref, runtime, options = {}) {
    return restartOn(account, ref, ref.size, runtime, options, 'restart the machine');
  },

  async resize(account, ref, size, runtime, options = {}) {
    return restartOn(account, ref, size, runtime, options, 'resize the machine');
  },

  async update(account, ref, runtime, options = {}) {
    return restartOn(account, ref, ref.size, runtime, options, 'start the machine on the new FLUJO version');
  },

  async keepAlive(_account, ref, _untilMs, options = {}) {
    if (ref.power !== 'sleep-when-idle' || !ref.url) return;
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
    try {
      const response = await fetch(`${ref.url}${CARD_PATH}`, { headers: { accept: 'application/json' }, signal });
      await response.arrayBuffer();
    } catch (error) {
      throw FleetError.of('PEER_UNREACHABLE', 'The machine did not answer through its Modal address, so Modal may end it while it works.', {
        detail: error instanceof Error ? error.message : String(error),
        action: 'Check the internet connection; FLUJO tries again in a minute.',
      });
    }
  },

  async remove(account, ref, options = {}) {
    await modalAdapter.cleanup(account, ref.resources.machineKey ?? '', { ...ref.resources, sandbox: ref.providerMachineId }, options);
  },

  async logs(account, ref, lines = 200) {
    return withModal(account, 'read the machine\'s output', async (client) => {
      const sandbox = await bounded(client.sandboxes.fromId(ref.providerMachineId), CALL_TIMEOUT_MS, 'find the machine');
      const collected: string[] = [];
      const read = (async () => {
        for await (const entry of sandbox.logs.tail({ entries: lines })) collected.push(entry.message.replace(/\n$/, ''));
      })();
      await bounded(read, 30_000, 'send the machine\'s output');
      return collected;
    });
  },

  async find(account, machineKey, partial) {
    return withModal(account, 'look for the machine', async (client) => {
      let sandbox: Sandbox | undefined;
      try {
        sandbox = partial.sandbox
          ? await bounded(client.sandboxes.fromId(partial.sandbox), CALL_TIMEOUT_MS, 'find the machine')
          : await bounded(client.sandboxes.fromName(MODAL_APP, sandboxName(machineKey)), CALL_TIMEOUT_MS, 'find the machine');
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
      if (await bounded(sandbox.poll(), CALL_TIMEOUT_MS, 'read the machine') !== null) return null;
      const tunnels = await bounded(sandbox.tunnels(60_000), 70_000, 'open the machine\'s address');
      const url = tunnels[PORT]?.url.replace(/\/$/, '');
      if (!url) return null;
      return {
        ref: {
          provider: 'modal', accountId: account.accountId, providerMachineId: sandbox.sandboxId,
          resources: { ...partial, app: MODAL_APP, volume: volumeName(machineKey), sandbox: sandbox.sandboxId, machineKey },
          size: PRESET_SIZES.small, power: 'sleep-when-idle', idleMinutes: 30, url, image: '', createdAt: new Date().toISOString(),
        },
        address: url,
      };
    });
  },

  async holds(account, machineKey, partial) {
    return withModal(account, 'look for the machine', async (client) => {
      try {
        await bounded(client.volumes.fromName(partial.volume ?? volumeName(machineKey)), CALL_TIMEOUT_MS, 'find the data volume');
        return true;
      } catch (error) {
        if (isNotFound(error)) return false;
        throw error;
      }
    });
  },

  async cleanup(account, machineKey, partial, options = {}) {
    await withModal(account, 'delete the machine', async (client) => {
      const sandboxIds = new Set(Object.entries(partial).filter(([key]) => key === 'sandbox').map(([, value]) => value));
      if (machineKey) {
        try {
          sandboxIds.add((await bounded(client.sandboxes.fromName(MODAL_APP, sandboxName(machineKey)), CALL_TIMEOUT_MS, 'find the machine')).sandboxId);
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
      }
      for (const sandboxId of sandboxIds) {
        await options.journal?.before(`stop-sandbox:${sandboxId}`);
        await stopSandbox(client, sandboxId);
        await options.journal?.after(`stop-sandbox:${sandboxId}`);
      }
      const volume = partial.volume ?? (machineKey ? volumeName(machineKey) : undefined);
      if (volume) {
        await options.journal?.before(`delete-volume:${volume}`);
        await bounded(client.volumes.delete(volume, { allowMissing: true }), CALL_TIMEOUT_MS, 'delete the data volume');
        await options.journal?.after(`delete-volume:${volume}`);
      }
    });
  },
};
