import type {
  FleetCostHint, FleetCostNote, FleetMachineSize, FleetMachineState, FleetMachineStorage, FleetPowerMode, FleetProblem, FleetProviderMachineRef, FleetSizePreset,
} from '@/shared/types/fleet';
import { FleetError, isFleetError } from '../errors';
import { HOURS_PER_MONTH, type FleetProviderAdapter, type ProviderAccount, type ProviderCallOptions, type ProviderChange, type ProviderCreateSpec, type ProviderMachine, type ProviderRuntime, type ProviderStatus } from './types';
import { providerHttp, providerWords, waitFor, type ProviderHttpResponse } from './request';

/**
 * RunPod (https://docs.runpod.io/api-reference-v2, REST API v2 at api.runpod.io).
 *
 * - A pod from the official image, port `4200/http`, address `https://<pod>-4200.proxy.runpod.net`. FLUJO's data
 *   lives at `/workspace` (`FLUJO_DATA_DIR=/workspace/flujo`) on one of two kinds of storage (`FleetMachineStorage`):
 *   - `machine-disk` (the default where RunPod allows it): the pod's own 10 GB volume disk (`mounts.persistent`), made
 *     with the pod. Nothing else to make, no minimum balance, but a stopped pod's data stays on that one computer, so
 *     waking needs a free GPU there, the pod cannot change size, and RunPod bills the disk double while stopped. RunPod
 *     does not give CPU pods a volume disk.
 *   - `network-volume` (CPU pods, or when chosen): a 10 GB network volume made in the data center the scheduler
 *     picked, then mounted. Any computer of that data center can start the pod, and resizing moves the volume to a
 *     new pod; RunPod makes one only with at least $5 in the account.
 * - Pod environment is readable in RunPod's console and API: the seal secret goes into a RunPod secret and the pod
 *   gets only `{{ RUNPOD_SECRET_<name> }}`; the join invite is single use and expires, so it may stay plain.
 * - Sleep-when-idle pods carry RunPod's own `stopAt`, pushed forward while they are used (`keepAlive`), so a pod
 *   stops by itself when this FLUJO is off.
 * - An update sets the pod's image (`PATCH /v2/pods/{id}`) and starts the pod again; the data storage stays.
 */

export const RUNPOD_API = 'https://api.runpod.io';
const CONSOLE_KEYS = 'https://console.runpod.io/user/settings';
const CONSOLE_BILLING = 'https://console.runpod.io/user/billing';
const VOLUME_GB = 10;
/** RunPod's prices per GB and month (docs.runpod.io/pods/pricing, December 2026). */
const VOLUME_USD_PER_GB_MONTH = 0.09;
const DISK_STOPPED_USD_PER_GB_MONTH = 0.2;
const LOW_BALANCE_USD = 1;
/** RunPod makes a network volume only with at least this much in the account (its own rule, December 2026). */
const VOLUME_MIN_BALANCE_USD = 5;
const DATA_PATH = '/workspace';

/** Data centers that can hold network volumes (RunPod's `dataCenters { storageSupport }`, December 2026). */
const STORAGE_DATA_CENTERS = [
  'US-TX-3', 'US-KS-2', 'US-GA-2', 'US-CA-2', 'US-WA-1', 'US-NC-1', 'US-NE-1', 'US-MO-2', 'US-CO-1',
  'CA-MTL-1', 'CA-MTL-3', 'CA-MTL-4', 'EU-RO-1', 'EU-NL-1', 'EU-FR-1', 'EUR-IS-1', 'EUR-IS-3', 'EUR-IS-4',
  'EUR-NO-1', 'EUR-NO-2', 'AP-JP-1', 'AP-IN-1', 'AP-IN-2',
];

interface CpuFlavor { id: string; ramPerVcpu: number; diskPerVcpu: number; usdPerVcpuHour: number }

/** RunPod's CPU flavors (`cpuFlavors`); prices are RunPod's secure-cloud rates per vCPU, rounded up. */
const FLAVORS: CpuFlavor[] = [
  { id: 'cpu3c', ramPerVcpu: 2, diskPerVcpu: 10, usdPerVcpuHour: 0.03 },
  { id: 'cpu3g', ramPerVcpu: 4, diskPerVcpu: 10, usdPerVcpuHour: 0.04 },
  { id: 'cpu3m', ramPerVcpu: 8, diskPerVcpu: 10, usdPerVcpuHour: 0.06 },
  { id: 'cpu5c', ramPerVcpu: 2, diskPerVcpu: 15, usdPerVcpuHour: 0.04 },
  { id: 'cpu5g', ramPerVcpu: 4, diskPerVcpu: 15, usdPerVcpuHour: 0.05 },
  { id: 'cpu5m', ramPerVcpu: 8, diskPerVcpu: 15, usdPerVcpuHour: 0.07 },
];

interface CpuChoice { flavor: CpuFlavor; vcpuCount: number; disk: number }

function powerOfTwoAtLeast(value: number): number {
  let result = 2;
  while (result < value) result *= 2;
  return result;
}

/** For each CPU generation the cheapest flavor that fits a size; the second is tried when the first has no capacity. */
export function runpodCpuChoices(size: FleetMachineSize): CpuChoice[] {
  return ['cpu3', 'cpu5'].map((generation) => {
    const choices = FLAVORS.filter((flavor) => flavor.id.startsWith(generation)).map((flavor) => {
      const vcpuCount = powerOfTwoAtLeast(Math.max(size.cpus, Math.ceil(size.memoryGb / flavor.ramPerVcpu)));
      return { flavor, vcpuCount, disk: Math.max(10, Math.min(size.diskGb, vcpuCount * flavor.diskPerVcpu)) };
    });
    return choices.reduce((best, choice) => (choice.vcpuCount * choice.flavor.usdPerVcpuHour < best.vcpuCount * best.flavor.usdPerVcpuHour ? choice : best));
  });
}

/** Where a machine of this size keeps its data: the person's choice, else the machine's own disk where RunPod has one. */
export function runpodStorage(size: FleetMachineSize, chosen?: FleetMachineStorage): FleetMachineStorage {
  const storage = chosen ?? (size.gpu ? 'machine-disk' : 'network-volume');
  if (storage === 'machine-disk' && !size.gpu) {
    throw FleetError.of('INVALID_REQUEST', 'At RunPod, only machines with a GPU can keep their data on their own disk.', {
      action: 'Keep the data on a network volume, or pick a size with a GPU.',
    });
  }
  return storage;
}

function storageOfRef(ref: FleetProviderMachineRef): FleetMachineStorage {
  return ref.resources.storage === 'machine-disk' ? 'machine-disk' : 'network-volume';
}

function sleepingPerMonth(storage: FleetMachineStorage): number {
  const rate = storage === 'machine-disk' ? DISK_STOPPED_USD_PER_GB_MONTH : VOLUME_USD_PER_GB_MONTH;
  return Math.round(VOLUME_GB * rate * 100) / 100;
}

function costOf(size: FleetMachineSize, power: FleetPowerMode, storage: FleetMachineStorage = size.gpu ? 'machine-disk' : 'network-volume'): FleetCostHint {
  const asleep = storage === 'machine-disk'
    ? `While asleep only its ${VOLUME_GB} GB disk is billed (RunPod charges a stopped machine's disk double).`
    : `While asleep only the ${VOLUME_GB} GB data volume is billed.`;
  const asleepNote: FleetCostNote = { code: storage === 'machine-disk' ? 'asleep-disk-double' : 'asleep-volume', gb: VOLUME_GB };
  if (size.gpu) {
    return {
      sleepingPerMonthUsd: sleepingPerMonth(storage),
      note: `GPU ${size.gpu}: RunPod shows the hourly price when the machine is made. ${asleep}`,
      notes: [{ code: 'gpu-price-later', gpu: size.gpu }, asleepNote],
    };
  }
  const [choice] = runpodCpuChoices(size);
  const perHour = Math.round(choice.flavor.usdPerVcpuHour * choice.vcpuCount * 1000) / 1000;
  return {
    perHourUsd: perHour,
    sleepingPerMonthUsd: sleepingPerMonth(storage),
    note: power === 'always-on'
      ? `About $${(perHour * HOURS_PER_MONTH).toFixed(0)} a month while always on. RunPod shows the exact rate once the machine exists.`
      : `${asleep} RunPod shows the exact rate once the machine exists.`,
    notes: [
      power === 'always-on' ? { code: 'month-always-on', usd: Math.round(perHour * HOURS_PER_MONTH) } : asleepNote,
      { code: 'exact-rate-later' },
    ],
  };
}

/** The GPU RunPod offers as "With a GPU": its cheapest secure-cloud card (16 GB), which can keep its data on its own disk. */
export const RUNPOD_GPU = 'NVIDIA RTX 2000 Ada Generation';

/**
 * RunPod places one GPU type per request and never falls back (its create-pod docs, December 2026). FLUJO only needs a
 * GPU pod's CPUs, memory and disk, so when a card has none free the next similar one is asked for, cheapest first:
 * secure-cloud cards with 16 GB or more at about $0.24 to $0.28 an hour.
 */
const SIMILAR_GPUS: Record<string, readonly string[]> = {
  [RUNPOD_GPU]: ['NVIDIA RTX A4000', 'NVIDIA RTX 4000 Ada Generation'],
  'NVIDIA RTX A4000': [RUNPOD_GPU, 'NVIDIA RTX 4000 Ada Generation'],
  'NVIDIA RTX 4000 Ada Generation': ['NVIDIA RTX A4000', RUNPOD_GPU],
};

/** The chosen GPU, then the similar cards asked for in order when it has none free. */
export function runpodGpuChoices(gpu: string): string[] {
  return [gpu, ...(SIMILAR_GPUS[gpu] ?? []).filter((other) => other !== gpu)];
}

/** `gpu` gets at least the 2 vCPUs and 8 GB that RunPod gives every GPU pod. */
const PRESET_SIZES: Record<FleetSizePreset['id'], FleetMachineSize> = {
  small: { cpus: 2, memoryGb: 4, diskGb: 20 },
  medium: { cpus: 2, memoryGb: 8, diskGb: 20 },
  large: { cpus: 4, memoryGb: 16, diskGb: 40 },
  gpu: { cpus: 2, memoryGb: 8, diskGb: 20, gpu: RUNPOD_GPU },
};

const gpuName = (gpu: string) => gpu.replace(/^NVIDIA\s+/, '').replace(/\s+Generation$/, '');

function headers(account: ProviderAccount, extra: Record<string, string> = {}): Record<string, string> {
  const key = account.secret.apiKey?.trim();
  if (!key) throw FleetError.of('INVALID_REQUEST', 'Paste a RunPod API key.', { action: 'Create one at runpod.io → Settings → API Keys.', href: CONSOLE_KEYS });
  return { authorization: `Bearer ${key}`, ...extra };
}

/** Turns a RunPod refusal into a problem with RunPod's own words and the way to fix it. */
export function runpodProblem(response: ProviderHttpResponse, doing: string): FleetError {
  const words = providerWords(response);
  const lower = words.toLowerCase();
  if (response.status === 401) {
    return FleetError.of('PROVIDER_AUTH_REJECTED', 'RunPod refused the API key.', {
      detail: words, action: 'Copy the key again from runpod.io → Settings → API Keys, or create a new one.', href: CONSOLE_KEYS,
    });
  }
  if (response.status === 402 || (/insufficient (balance|funds)|balance|at least \$\d+ in your account/.test(lower) && response.status !== 403)) {
    return FleetError.of('PROVIDER_BALANCE_LOW', `RunPod has too little balance to ${doing}.`, {
      detail: words, action: 'Add credit on RunPod\'s billing page, then try again.', href: CONSOLE_BILLING,
    });
  }
  if (response.status === 403) {
    return FleetError.of('PROVIDER_PERMISSION', `This RunPod key may not ${doing}.`, {
      detail: words,
      action: 'Create a key with Read/Write access (or at least the pods, secrets and volumes scopes) at runpod.io → Settings → API Keys.',
      href: CONSOLE_KEYS,
    });
  }
  if (/no instances|no longer any instances|currently available|no available|capacity|could not be placed|out of stock|not enough free/.test(lower)) {
    return FleetError.of('PROVIDER_NO_CAPACITY', 'RunPod has no free machine of this kind right now.', {
      detail: words, action: 'Try again in a few minutes, or pick another size.',
    });
  }
  if ((response.status === 409 && /limit|quota|tier|spend/.test(lower)) || response.status === 429) {
    return FleetError.of('PROVIDER_QUOTA', `RunPod's limits do not allow this ${doing.replace(/^\w+ /, '')} right now.`, {
      detail: words, action: 'Stop another RunPod machine or raise the limit in RunPod\'s settings.', href: CONSOLE_BILLING,
    });
  }
  if (response.status >= 500) {
    return FleetError.of('PROVIDER_UNAVAILABLE', 'RunPod is not answering properly right now.', { detail: words, action: 'Try again in a few minutes.' });
  }
  return FleetError.of('PROVIDER_REFUSED', `RunPod refused to ${doing}.`, { detail: words });
}

async function call(account: ProviderAccount, method: string, path: string, options: ProviderCallOptions & {
  json?: unknown; idempotencyKey?: string; doing: string; allow?: number[]; timeoutMs?: number;
} ): Promise<ProviderHttpResponse> {
  const response = await providerHttp({
    method, url: `${RUNPOD_API}${path}`, json: options.json, signal: options.signal, timeoutMs: options.timeoutMs,
    headers: headers(account, options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}),
    idempotent: method === 'GET' || method === 'DELETE' || Boolean(options.idempotencyKey),
  });
  if (response.status >= 200 && response.status < 300) return response;
  if (options.allow?.includes(response.status)) return response;
  throw runpodProblem(response, options.doing);
}

interface RunpodPod {
  id: string;
  name?: string;
  status?: string;
  dataCenterId?: string | null;
  cost?: number;
  mounts?: { network?: Array<{ volumeId: string; path: string }> };
  cpu?: { id: string; vcpuCount: number; memory?: number };
  stopAt?: string | null;
}

function asPod(value: unknown): RunpodPod {
  if (!value || typeof value !== 'object' || typeof (value as { id?: unknown }).id !== 'string') {
    throw FleetError.of('PROVIDER_REFUSED', 'RunPod answered without a machine.', { detail: JSON.stringify(value)?.slice(0, 300) });
  }
  return value as RunpodPod;
}

export function runpodAddress(podId: string): string {
  return `https://${podId}-4200.proxy.runpod.net`;
}

function stateOf(status: string | undefined): FleetMachineState {
  switch (status) {
    case 'PROVISIONING': case 'STARTING': return 'starting';
    case 'RUNNING': return 'online';
    case 'EXITED': return 'sleeping';
    case 'ERROR': return 'failed';
    case 'TERMINATED': return 'failed';
    default: return 'unknown';
  }
}

function secretName(machineKey: string): string {
  return `flujo_fleet_${machineKey.replace(/[^a-z0-9]/g, '')}_seal`;
}

function podName(spec: { name: string; machineKey: string }): string {
  const slug = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  return `flujo-${slug ? `${slug}-` : ''}${spec.machineKey}`;
}

function stopAtFor(power: FleetPowerMode, idleMinutes: number): string | undefined {
  return power === 'sleep-when-idle' ? new Date(Date.now() + (idleMinutes + 30) * 60_000).toISOString() : undefined;
}

async function storageDataCenters(account: ProviderAccount, signal?: AbortSignal): Promise<string[]> {
  try {
    const response = await providerHttp({
      method: 'POST', url: `${RUNPOD_API}/graphql`, signal, timeoutMs: 10_000, retries: 1, idempotent: true,
      headers: headers(account), json: { query: 'query { dataCenters { id storageSupport listed } }' },
    });
    const list = (response.json as { data?: { dataCenters?: Array<{ id: string; storageSupport?: boolean; listed?: boolean }> } })?.data?.dataCenters;
    const found = (list ?? []).filter((center) => center.storageSupport && center.listed !== false).map((center) => center.id);
    return found.length > 0 ? found : STORAGE_DATA_CENTERS;
  } catch {
    return STORAGE_DATA_CENTERS;
  }
}

function runtimeEnv(runtime: ProviderRuntime, machineKey: string): Record<string, string> {
  const references = Object.fromEntries(Object.keys(runtime.secrets).map((name) => [name, `{{ RUNPOD_SECRET_${secretName(machineKey)}${name === 'FLUJO_FLEET_SEAL_SECRET' ? '' : `_${name.toLowerCase()}`} }}`]));
  return { ...runtime.env, FLUJO_FLEET_KIND: 'runpod', FLUJO_DATA_DIR: `${DATA_PATH}/flujo`, ...references };
}

async function getPod(account: ProviderAccount, podId: string, options: ProviderCallOptions): Promise<RunpodPod | null> {
  const response = await call(account, 'GET', `/v2/pods/${encodeURIComponent(podId)}`, { ...options, doing: 'read the machine', allow: [404] });
  return response.status === 404 ? null : asPod(response.json);
}

async function waitForDataCenter(account: ProviderAccount, podId: string, options: ProviderCallOptions): Promise<RunpodPod> {
  const deadline = Date.now() + 5 * 60_000;
  for (let attempt = 0; ; attempt += 1) {
    const pod = await getPod(account, podId, options);
    if (!pod) throw FleetError.of('MACHINE_BOOT_FAILED', 'RunPod removed the new machine while it was starting.', { action: 'Try again; RunPod sometimes gives up on a machine that cannot start.' });
    if (pod.dataCenterId) return pod;
    if (pod.status === 'ERROR' || pod.status === 'TERMINATED') {
      throw FleetError.of('MACHINE_BOOT_FAILED', 'The new RunPod machine failed before it got a place to run.', { detail: `status ${pod.status}` });
    }
    if (Date.now() > deadline) throw FleetError.of('PROVIDER_NO_CAPACITY', 'RunPod did not find a place for the machine within five minutes.', { action: 'Try again later or pick another size.' });
    await waitFor(Math.min(10_000, 1_000 * 2 ** attempt), options.signal);
  }
}

async function createPod(account: ProviderAccount, spec: ProviderCreateSpec & { dataCenterIds: string[]; volumeId?: string; machineDisk?: boolean }, choice: CpuChoice, keySuffix: string, options: ProviderCallOptions): Promise<RunpodPod> {
  const stopAt = stopAtFor(spec.power, spec.idleMinutes);
  const body = {
    name: podName(spec),
    image: spec.image,
    ...(spec.size.gpu ? { gpu: { id: spec.size.gpu, count: 1 } } : { cpu: { id: choice.flavor.id, vcpuCount: choice.vcpuCount } }),
    cloud: 'SECURE',
    disk: spec.size.gpu ? Math.max(10, spec.size.diskGb) : choice.disk,
    ports: ['4200/http'],
    env: runtimeEnv(spec, spec.machineKey),
    ...(spec.dataCenterIds.length > 0 ? { dataCenterIds: spec.dataCenterIds } : {}),
    ...(spec.volumeId ? { mounts: { network: [{ volumeId: spec.volumeId, path: DATA_PATH }] } } : {}),
    ...(spec.machineDisk ? { mounts: { persistent: { size: VOLUME_GB, path: DATA_PATH } } } : {}),
    ...(stopAt ? { stopAt } : {}),
  };
  const response = await call(account, 'POST', '/v2/pods', {
    ...options, json: body, idempotencyKey: `flujo-fleet-${spec.machineKey}-${keySuffix}`, doing: 'make a machine', timeoutMs: 90_000,
  });
  return asPod(response.json);
}

async function deleteQuietly(account: ProviderAccount, path: string, doing: string, options: ProviderCallOptions): Promise<void> {
  await call(account, 'DELETE', path, { ...options, doing, allow: [404] });
}

async function deleteVolume(account: ProviderAccount, volumeId: string, options: ProviderCallOptions): Promise<void> {
  const deadline = Date.now() + 8 * 60_000;
  for (;;) {
    const response = await call(account, 'DELETE', `/v2/network-volumes/${encodeURIComponent(volumeId)}`, { ...options, doing: 'delete the data volume', allow: [404, 409] });
    if (response.status !== 409) return;
    if (Date.now() > deadline) throw runpodProblem(response, 'delete the data volume');
    options.journal?.progress?.('RunPod keeps a new data volume for five minutes before it can be deleted; waiting.');
    const retryAfter = Number(response.headers.get('retry-after'));
    await waitFor(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(60_000, retryAfter * 1000) : 30_000, options.signal);
  }
}

async function findSecretId(account: ProviderAccount, name: string, options: ProviderCallOptions): Promise<string | undefined> {
  const response = await call(account, 'GET', `/v2/account/secrets?name=${encodeURIComponent(name)}`, { ...options, doing: 'read secrets' });
  const secrets = (response.json as { secrets?: Array<{ id: string; name: string }> })?.secrets ?? [];
  return secrets.find((secret) => secret.name.toLowerCase() === name.toLowerCase())?.id;
}

async function ensureSecrets(account: ProviderAccount, machineKey: string, secrets: Record<string, string>, options: ProviderCallOptions): Promise<Record<string, string>> {
  const resources: Record<string, string> = {};
  for (const [name, value] of Object.entries(secrets)) {
    const secret = `${secretName(machineKey)}${name === 'FLUJO_FLEET_SEAL_SECRET' ? '' : `_${name.toLowerCase()}`}`;
    await options.journal?.before(`create-secret:${secret}`);
    const response = await call(account, 'POST', '/v2/account/secrets', {
      ...options, doing: 'store the machine\'s secret', allow: [409],
      json: { name: secret, value, description: 'FLUJO: the machine\'s own sealing secret. Deleted with the machine.' },
    });
    const id = response.status === 409 ? await findSecretId(account, secret, options) : (response.json as { id?: string })?.id;
    if (!id) throw FleetError.of('PROVIDER_REFUSED', 'RunPod did not keep the machine\'s secret.', { detail: providerWords(response) });
    resources[`secret:${name}`] = id;
    await options.journal?.after(`create-secret:${secret}`, { [`secret:${name}`]: id });
  }
  return resources;
}

async function listPods(account: ProviderAccount, options: ProviderCallOptions): Promise<RunpodPod[]> {
  const response = await call(account, 'GET', '/v2/pods', { ...options, doing: 'list machines' });
  return ((response.json as { pods?: unknown[] })?.pods ?? []).map(asPod);
}

async function listVolumes(account: ProviderAccount, options: ProviderCallOptions): Promise<Array<{ id: string; name: string }>> {
  const response = await call(account, 'GET', '/v2/network-volumes', { ...options, doing: 'list data volumes' });
  return (response.json as { networkVolumes?: Array<{ id: string; name: string }> })?.networkVolumes ?? [];
}

function refFrom(account: ProviderAccount, spec: ProviderCreateSpec, pod: RunpodPod, resources: Record<string, string>, size: FleetMachineSize): FleetProviderMachineRef {
  return {
    provider: 'runpod', accountId: account.accountId, providerMachineId: pod.id,
    resources: { ...resources, pod: pod.id, ...(pod.dataCenterId ? { dataCenter: pod.dataCenterId } : {}) },
    region: pod.dataCenterId ?? spec.region, size, power: spec.power, idleMinutes: spec.idleMinutes,
    url: runpodAddress(pod.id), image: spec.image, createdAt: new Date().toISOString(),
  };
}

async function action(account: ProviderAccount, podId: string, name: 'start' | 'stop' | 'restart', options: ProviderCallOptions & { stopAt?: string }): Promise<ProviderHttpResponse> {
  return call(account, 'POST', `/v2/pods/${encodeURIComponent(podId)}/action`, {
    ...options, doing: name === 'start' ? 'start the machine' : name === 'stop' ? 'stop the machine' : 'restart the machine',
    json: { action: name, ...(options.stopAt && name === 'start' ? { stopAt: options.stopAt } : {}) }, allow: [409], idempotencyKey: undefined,
  });
}

async function readSse(response: Response, maxLines: number, windowMs: number): Promise<string[]> {
  const lines: string[] = [];
  const reader = response.body?.getReader();
  if (!reader) return lines;
  const decoder = new TextDecoder();
  let buffered = '';
  const stopAt = Date.now() + windowMs;
  try {
    while (Date.now() < stopAt && lines.length < maxLines) {
      const timeout = waitFor(Math.max(1, stopAt - Date.now())).then(() => null);
      const chunk = await Promise.race([reader.read(), timeout]);
      if (!chunk || chunk.done) break;
      buffered += decoder.decode(chunk.value, { stream: true });
      const parts = buffered.split('\n');
      buffered = parts.pop() ?? '';
      for (const part of parts) {
        if (!part.startsWith('data:')) continue;
        try {
          const event = JSON.parse(part.slice(5).trim()) as { line?: string };
          if (typeof event.line === 'string') lines.push(event.line);
        } catch {
          lines.push(part.slice(5).trim());
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return lines.slice(-maxLines);
}

/** RunPod's own words when a woken machine's computer has no room: the next step is never "try another computer". */
function hostFull(error: FleetError, name: string): FleetError {
  return FleetError.of('PROVIDER_NO_CAPACITY', `The RunPod computer that keeps ${name}'s data has no free GPU right now.`, {
    detail: error.problem.detail ?? error.problem.message,
    action: 'Try again in a while; RunPod frees GPUs often. If it stays full, make a new machine and copy your things to it on the page Machines '
      + '(delete this one afterwards, its data stays on that computer until then), or keep the data on a network volume next time '
      + 'so the machine can start on any computer in its data center.',
  });
}

function balanceProblem(balanceUsd: number | undefined): FleetProblem | undefined {
  if (balanceUsd === undefined) return undefined;
  if (balanceUsd < LOW_BALANCE_USD) {
    return FleetError.of('PROVIDER_BALANCE_LOW', `Your RunPod balance is $${balanceUsd.toFixed(2)}. Machines stop when it runs out.`, {
      action: 'Add credit on RunPod\'s billing page.', href: CONSOLE_BILLING,
    }).problem;
  }
  if (balanceUsd < VOLUME_MIN_BALANCE_USD) {
    return FleetError.of('PROVIDER_BALANCE_LOW', `Your RunPod balance is $${balanceUsd.toFixed(2)}. RunPod makes the network volume of a new machine only with at least $${VOLUME_MIN_BALANCE_USD} in the account.`, {
      action: `Add credit on RunPod's billing page to reach $${VOLUME_MIN_BALANCE_USD} before you make a machine without a GPU. Machines with a GPU keep their data on their own disk and do not need it; machines you already have keep working.`, href: CONSOLE_BILLING,
    }).problem;
  }
  return undefined;
}

export const runpodAdapter: FleetProviderAdapter = {
  provider: 'runpod',
  bootTimeoutMs: 8 * 60_000,

  async check(account, options = {}) {
    const balance = await call(account, 'GET', '/v2/billing/balance', { ...options, doing: 'read the balance', allow: [403, 404] });
    let balanceUsd = balance.status === 200 ? Number((balance.json as { balanceAmount?: unknown })?.balanceAmount) : undefined;
    for (const [path, doing] of [['/v2/pods', 'make machines'], ['/v2/account/secrets', 'store secrets'], ['/v2/network-volumes', 'make data volumes']] as const) {
      const probe = await providerHttp({ method: 'POST', url: `${RUNPOD_API}${path}`, json: {}, headers: headers(account), signal: options.signal, idempotent: true });
      if (probe.status === 401 || probe.status === 403) {
        const problem = runpodProblem(probe, doing);
        if (probe.status === 403) {
          throw FleetError.of('PROVIDER_PERMISSION', `RunPod refused the key: it may not ${doing} (it is read-only or limited).`, {
            detail: problem.problem.detail,
            action: 'Create a key with Read/Write access at runpod.io → Settings → API Keys and paste it here.',
            href: CONSOLE_KEYS,
          });
        }
        throw problem;
      }
    }
    let identity: string | undefined;
    try {
      const me = await providerHttp({
        method: 'POST', url: `${RUNPOD_API}/graphql`, headers: headers(account), signal: options.signal, idempotent: true, timeoutMs: 15_000, retries: 1,
        json: { query: 'query { myself { email clientBalance } }' },
      });
      const myself = (me.json as { data?: { myself?: { email?: string; clientBalance?: number } } })?.data?.myself;
      if (myself?.email) identity = myself.email;
      if (balanceUsd === undefined && typeof myself?.clientBalance === 'number') balanceUsd = myself.clientBalance;
    } catch (error) {
      if (!isFleetError(error)) throw error;
    }
    const roundedBalance = balanceUsd !== undefined && Number.isFinite(balanceUsd) ? Math.round(balanceUsd * 100) / 100 : undefined;
    return {
      identity,
      balanceUsd: roundedBalance,
      problem: balanceProblem(roundedBalance),
    };
  },

  sizes() {
    return (Object.keys(PRESET_SIZES) as FleetSizePreset['id'][]).map((id) => {
      const size = PRESET_SIZES[id];
      if (size.gpu) return { id, size, providerType: gpuName(size.gpu), cost: costOf(size, 'sleep-when-idle') };
      const [choice] = runpodCpuChoices(size);
      return { id, size, providerType: `${choice.flavor.id} × ${choice.vcpuCount} vCPU`, cost: costOf(size, 'sleep-when-idle') };
    });
  },

  costHint({ size, power, storage }) {
    return costOf(size, power, storage);
  },

  async create(account, spec, options = {}) {
    const journal = options.journal;
    const storage = runpodStorage(spec.size, spec.storage);
    const resources = await ensureSecrets(account, spec.machineKey, spec.secrets, options);
    if (storage === 'machine-disk') {
      const [choice] = runpodCpuChoices(spec.size);
      const gpus = spec.size.gpu ? runpodGpuChoices(spec.size.gpu) : [undefined];
      let made: { pod: RunpodPod; size: FleetMachineSize } | undefined;
      let lastNoCapacity: FleetError | undefined;
      for (const [index, gpu] of gpus.entries()) {
        const size = gpu ? { ...spec.size, gpu } : spec.size;
        const key = index === 0 ? 'create-pod:disk' : `create-pod:disk:${gpu}`;
        if (index > 0 && gpu) journal?.progress?.(`RunPod has no ${gpuName(gpus[index - 1] ?? '')} free right now; asking for the ${gpuName(gpu)} instead.`);
        await journal?.before(key);
        try {
          const pod = await createPod(account, { ...spec, size, dataCenterIds: spec.region ? [spec.region] : [], machineDisk: true }, choice,
            index === 0 ? 'disk' : `disk-${gpuName(gpu ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, options);
          await journal?.after(key, { pod: pod.id });
          made = { pod, size };
          break;
        } catch (error) {
          if (!(isFleetError(error) && error.problem.code === 'PROVIDER_NO_CAPACITY')) throw error;
          await journal?.after(key);
          lastNoCapacity = error;
        }
      }
      if (!made) throw lastNoCapacity ?? FleetError.of('PROVIDER_NO_CAPACITY', 'RunPod has no free machine of this kind right now.');
      journal?.progress?.('RunPod is finding a place for the machine.');
      const placed = await waitForDataCenter(account, made.pod.id, options);
      const ref = refFrom(account, spec, placed, { ...resources, storage, machineKey: spec.machineKey, name: spec.name }, made.size);
      return { ref, address: runpodAddress(made.pod.id) };
    }
    const dataCenterIds = await storageDataCenters(account, options.signal);
    let pod: RunpodPod | undefined;
    let lastNoCapacity: FleetError | undefined;
    for (const choice of runpodCpuChoices(spec.size)) {
      const key = `create-pod:${choice.flavor.id}`;
      await journal?.before(key);
      try {
        pod = await createPod(account, { ...spec, dataCenterIds }, choice, `pod-${choice.flavor.id}-${choice.vcpuCount}`, options);
        await journal?.after(key, { pod: pod.id });
        break;
      } catch (error) {
        if (isFleetError(error) && error.problem.code === 'PROVIDER_NO_CAPACITY') {
          await journal?.after(key);
          lastNoCapacity = error;
          continue;
        }
        throw error;
      }
    }
    if (!pod) throw lastNoCapacity ?? FleetError.of('PROVIDER_NO_CAPACITY', 'RunPod has no free machine of this kind right now.');
    journal?.progress?.('RunPod is finding a place for the machine.');
    const placed = await waitForDataCenter(account, pod.id, options);
    const dataCenter = placed.dataCenterId as string;
    await journal?.before('create-volume');
    const volume = await call(account, 'POST', '/v2/network-volumes', {
      ...options, doing: 'make the data volume', json: { name: `flujo-fleet-${spec.machineKey}`, size: VOLUME_GB, dataCenter },
    });
    const volumeId = (volume.json as { id?: string })?.id;
    if (!volumeId) throw FleetError.of('PROVIDER_REFUSED', 'RunPod did not make the data volume.', { detail: providerWords(volume) });
    await journal?.after('create-volume', { volume: volumeId, dataCenter });
    await journal?.before('mount-volume');
    await call(account, 'PATCH', `/v2/pods/${encodeURIComponent(pod.id)}`, {
      ...options, doing: 'attach the data volume', idempotencyKey: undefined, json: { mounts: { network: [{ volumeId, path: DATA_PATH }] } },
    });
    await journal?.after('mount-volume');
    const ref = refFrom(account, spec, placed, { ...resources, storage, volume: volumeId, dataCenter, machineKey: spec.machineKey, name: spec.name }, spec.size);
    return { ref, address: runpodAddress(pod.id) };
  },

  async status(account, ref, options = {}) {
    const pod = await getPod(account, ref.providerMachineId, options);
    if (!pod) return { state: 'failed', detail: 'RunPod no longer has this machine.' } satisfies ProviderStatus;
    return {
      state: stateOf(pod.status),
      address: runpodAddress(pod.id),
      cost: { perHourUsd: typeof pod.cost === 'number' ? pod.cost : undefined, sleepingPerMonthUsd: sleepingPerMonth(storageOfRef(ref)) },
      detail: pod.status,
    };
  },

  async wake(account, ref, _runtime, options = {}) {
    const stopAt = stopAtFor(ref.power, ref.idleMinutes);
    await options.journal?.before('start-pod');
    try {
      const response = await action(account, ref.providerMachineId, 'start', { ...options, stopAt });
      if (response.status === 409) {
        const pod = await getPod(account, ref.providerMachineId, options);
        if (pod?.status !== 'RUNNING' && pod?.status !== 'STARTING' && pod?.status !== 'PROVISIONING') throw runpodProblem(response, 'start the machine');
      }
    } catch (error) {
      if (storageOfRef(ref) === 'machine-disk' && isFleetError(error) && error.problem.code === 'PROVIDER_NO_CAPACITY') {
        throw hostFull(error, ref.resources.name ?? 'this machine');
      }
      throw error;
    }
    await options.journal?.after('start-pod');
    return { ref, address: runpodAddress(ref.providerMachineId) };
  },

  async sleep(account, ref, options = {}) {
    await options.journal?.before('stop-pod');
    const response = await action(account, ref.providerMachineId, 'stop', options);
    if (response.status === 409) {
      const pod = await getPod(account, ref.providerMachineId, options);
      if (pod && pod.status !== 'EXITED') throw runpodProblem(response, 'stop the machine');
    }
    await options.journal?.after('stop-pod');
  },

  async restart(account, ref, runtime, options = {}) {
    const pod = await getPod(account, ref.providerMachineId, options);
    if (!pod) throw FleetError.of('MACHINE_NOT_FOUND', 'RunPod no longer has this machine.');
    if (pod.status !== 'RUNNING') return runpodAdapter.wake(account, ref, runtime, options);
    await options.journal?.before('restart-pod');
    const response = await action(account, ref.providerMachineId, 'restart', options);
    if (response.status === 409) throw runpodProblem(response, 'restart the machine');
    await options.journal?.after('restart-pod');
    return { ref, address: runpodAddress(ref.providerMachineId) };
  },

  async update(account, ref, runtime, options = {}) {
    await options.journal?.before('set-image');
    await call(account, 'PATCH', `/v2/pods/${encodeURIComponent(ref.providerMachineId)}`, {
      ...options, doing: 'change the machine\'s FLUJO version', json: { image: runtime.image }, timeoutMs: 90_000,
    });
    await options.journal?.after('set-image');
    const next: FleetProviderMachineRef = { ...ref, image: runtime.image };
    const pod = await getPod(account, ref.providerMachineId, options);
    if (!pod) throw FleetError.of('MACHINE_NOT_FOUND', 'RunPod no longer has this machine.');
    if (pod.status !== 'RUNNING') {
      const woken = await runpodAdapter.wake(account, next, runtime, options);
      return { ...woken, ref: next };
    }
    await options.journal?.before('restart-pod');
    const response = await action(account, ref.providerMachineId, 'restart', options);
    if (response.status === 409) {
      const after = await getPod(account, ref.providerMachineId, options);
      if (after?.status === 'RUNNING' || after?.status === 'EXITED') throw runpodProblem(response, 'restart the machine on the new FLUJO version');
    }
    await options.journal?.after('restart-pod');
    return { ref: next, address: runpodAddress(ref.providerMachineId) };
  },

  async resize(account, ref, size, runtime, options = {}) {
    const volumeId = ref.resources.volume;
    const dataCenter = ref.resources.dataCenter ?? ref.region;
    if (storageOfRef(ref) === 'machine-disk' || !volumeId || !dataCenter) {
      throw FleetError.of('INVALID_REQUEST', 'This RunPod machine keeps its data on its own disk, so it cannot change size.', {
        action: 'Make a new machine of the size you want and copy your models, apps and agents to it on the page Machines.',
      });
    }
    await runpodAdapter.sleep(account, ref, options);
    const spec: ProviderCreateSpec = { ...runtime, machineKey: ref.resources.machineKey ?? ref.providerMachineId.toLowerCase(), name: ref.resources.name ?? 'flujo', size, power: ref.power, idleMinutes: ref.idleMinutes, region: dataCenter };
    let created: RunpodPod | undefined;
    let lastError: unknown;
    for (const choice of runpodCpuChoices(size)) {
      const key = `resize-pod:${choice.flavor.id}:${choice.vcpuCount}`;
      await options.journal?.before(key);
      try {
        created = await createPod(account, { ...spec, dataCenterIds: [dataCenter], volumeId }, choice, `resize-${choice.flavor.id}-${choice.vcpuCount}-${Date.now()}`, options);
        await options.journal?.after(key, { pod: created.id });
        break;
      } catch (error) {
        await options.journal?.after(key);
        lastError = error;
        if (!(isFleetError(error) && error.problem.code === 'PROVIDER_NO_CAPACITY')) break;
      }
    }
    if (!created) {
      await runpodAdapter.wake(account, ref, runtime, options).catch(() => undefined);
      throw lastError instanceof Error ? lastError : FleetError.of('PROVIDER_NO_CAPACITY', 'RunPod has no free machine of the new size right now.');
    }
    await options.journal?.before('delete-old-pod');
    await deleteQuietly(account, `/v2/pods/${encodeURIComponent(ref.providerMachineId)}`, 'delete the old machine', options);
    await options.journal?.after('delete-old-pod');
    const next: FleetProviderMachineRef = { ...ref, providerMachineId: created.id, size, url: runpodAddress(created.id), resources: { ...ref.resources, pod: created.id } };
    return { ref: next, address: runpodAddress(created.id) } satisfies ProviderChange;
  },

  async remove(account, ref, options = {}) {
    await runpodAdapter.cleanup(account, ref.resources.machineKey ?? '', { ...ref.resources, pod: ref.providerMachineId }, options);
  },

  async logs(account, ref, lines = 200, options = {}) {
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const response = await fetch(`${RUNPOD_API}/v2/pods/${encodeURIComponent(ref.providerMachineId)}/logs?source=container&tail=${Math.min(5000, lines)}`, {
      headers: { ...headers(account), accept: 'text/event-stream' }, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    }).catch((error: unknown) => {
      throw FleetError.of('PROVIDER_UNAVAILABLE', 'RunPod did not send the machine\'s output.', { detail: error instanceof Error ? error.message : String(error) });
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let json: unknown;
      try { json = JSON.parse(text); } catch { json = undefined; }
      throw runpodProblem({ status: response.status, headers: response.headers, text, json }, 'read the machine\'s output');
    }
    try {
      return await readSse(response, lines, 4_000);
    } finally {
      controller.abort();
    }
  },

  async keepAlive(account, ref, untilMs, options = {}) {
    if (ref.power !== 'sleep-when-idle') return;
    const response = await call(account, 'PATCH', `/v2/pods/${encodeURIComponent(ref.providerMachineId)}`, {
      ...options, doing: 'move the machine\'s stop time', json: { stopAt: new Date(untilMs).toISOString() }, allow: [400, 409],
    });
    if (response.status === 400 || response.status === 409) {
      const pod = await getPod(account, ref.providerMachineId, options);
      if (pod?.status === 'RUNNING') throw runpodProblem(response, 'move the machine\'s stop time');
    }
  },

  async setPower(account, ref, options = {}) {
    const stopAt = stopAtFor(ref.power, ref.idleMinutes) ?? null;
    await call(account, 'PATCH', `/v2/pods/${encodeURIComponent(ref.providerMachineId)}`, {
      ...options, doing: 'change when the machine stops', json: { stopAt },
    });
  },

  async find(account, machineKey, partial, options = {}) {
    let pod: RunpodPod | null = null;
    if (partial.pod) pod = await getPod(account, partial.pod, options);
    if (!pod) pod = (await listPods(account, options)).find((candidate) => candidate.name?.endsWith(`-${machineKey}`)) ?? null;
    if (!pod) return null;
    const volume = partial.volume ?? (await listVolumes(account, options)).find((candidate) => candidate.name === `flujo-fleet-${machineKey}`)?.id;
    const resources: Record<string, string> = { ...partial, pod: pod.id, machineKey, ...(volume ? { volume } : {}) };
    const size: FleetMachineSize = { cpus: pod.cpu?.vcpuCount ?? 2, memoryGb: pod.cpu?.memory ?? 4, diskGb: 20 };
    return {
      ref: {
        provider: 'runpod', accountId: account.accountId, providerMachineId: pod.id, resources, region: pod.dataCenterId ?? undefined,
        size, power: pod.stopAt ? 'sleep-when-idle' : 'always-on', idleMinutes: 30, url: runpodAddress(pod.id), image: '', createdAt: new Date().toISOString(),
      },
      address: runpodAddress(pod.id),
    } satisfies ProviderMachine;
  },

  async holds(account, machineKey, partial, options = {}) {
    if (await runpodAdapter.find(account, machineKey, partial, options)) return true;
    return (await listVolumes(account, options)).some(({ id, name }) => id === partial.volume || name === `flujo-fleet-${machineKey}`);
  },

  async cleanup(account, machineKey, partial, options = {}) {
    const podIds = new Set(Object.entries(partial).filter(([key]) => key === 'pod' || key.startsWith('pod:')).map(([, value]) => value));
    if (machineKey) {
      for (const pod of await listPods(account, options)) if (pod.name?.endsWith(`-${machineKey}`)) podIds.add(pod.id);
    }
    for (const podId of podIds) {
      await options.journal?.before(`delete-pod:${podId}`);
      await deleteQuietly(account, `/v2/pods/${encodeURIComponent(podId)}`, 'delete the machine', options);
      await options.journal?.after(`delete-pod:${podId}`);
    }
    const volumeIds = new Set(partial.volume ? [partial.volume] : []);
    if (machineKey) {
      for (const volume of await listVolumes(account, options)) if (volume.name === `flujo-fleet-${machineKey}`) volumeIds.add(volume.id);
    }
    for (const volumeId of volumeIds) {
      await options.journal?.before(`delete-volume:${volumeId}`);
      await deleteVolume(account, volumeId, options);
      await options.journal?.after(`delete-volume:${volumeId}`);
    }
    const secretIds = new Set(Object.entries(partial).filter(([key]) => key.startsWith('secret:')).map(([, value]) => value));
    if (machineKey) {
      const id = await findSecretId(account, secretName(machineKey), options);
      if (id) secretIds.add(id);
    }
    for (const secretId of secretIds) {
      await deleteQuietly(account, `/v2/account/secrets/${encodeURIComponent(secretId)}`, 'delete the machine\'s secret', options);
    }
  },
};
