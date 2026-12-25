import type { FleetCostHint, FleetMachineSize, FleetMachineState, FleetPowerMode, FleetProviderMachineRef, FleetCpuSizePresetId, FleetSizePreset } from '@/shared/types/fleet';
import { FleetError } from '../errors';
import { HOURS_PER_MONTH, type FleetProviderAdapter, type ProviderAccount, type ProviderCallOptions, type ProviderChange, type ProviderCreateSpec, type ProviderMachine } from './types';
import { providerHttp, providerWords, type ProviderHttpResponse } from './request';

/**
 * Fly.io Machines API (https://api.machines.dev/v1).
 *
 * - One Fly app per machine, named `flujo-<the person's name>-<key>`, with a shared IPv4 and an IPv6 address, so it
 *   answers at `https://<app>.fly.dev`.
 * - FLUJO's data lives on a Fly volume at `/data`. A new volume belongs to root and the image runs FLUJO as `node`,
 *   so the machine starts as root, hands `/data` to `node` and then drops to `node` before FLUJO starts.
 * - Fly's own proxy is the machine-side safety: sleep-when-idle machines have `autostop` (`suspend` up to 2 GB, which
 *   wakes in about a second, `stop` above) and `autostart`, so they stop by themselves when nothing calls them.
 * - The machine's sealing secret is a Fly app secret, never plain environment.
 * - An update replaces the machine's image in its configuration; Fly starts it again on the same volume.
 */

export const FLY_API = 'https://api.machines.dev';
const PORT = 4200;
const DATA_PATH = '/data';
const TOKENS_PAGE = 'https://fly.io/dashboard/personal/tokens';
const BILLING_PAGE = 'https://fly.io/dashboard/personal/billing';
const VOLUME_USD_PER_GB_MONTH = 0.15;
const START_COMMAND = 'chown node:node /data && exec setpriv --reuid=node --regid=node --init-groups /usr/bin/tini -s -- node scripts/launch-next.mjs start -p 4200 -H 0.0.0.0';

const PRESET_SIZES: Record<FleetCpuSizePresetId, FleetMachineSize> = {
  small: { cpus: 1, memoryGb: 2, diskGb: 10 },
  medium: { cpus: 2, memoryGb: 4, diskGb: 20 },
  large: { cpus: 4, memoryGb: 8, diskGb: 40 },
};

/** Shared CPUs carry up to 2 GB each on Fly. */
export function flyGuest(size: FleetMachineSize): { cpu_kind: 'shared'; cpus: number; memory_mb: number } {
  const memoryMb = Math.max(256, Math.round(size.memoryGb * 1024 / 256) * 256);
  let cpus = 1;
  while (cpus < Math.max(size.cpus, Math.ceil(memoryMb / 2048))) cpus *= 2;
  return { cpu_kind: 'shared', cpus: Math.min(cpus, 8), memory_mb: Math.min(memoryMb, Math.min(cpus, 8) * 2048) };
}

/** `suspend` keeps memory and resumes in about a second, but Fly allows it only up to 2 GB. */
export function flyAutostop(size: FleetMachineSize, power: FleetPowerMode): 'off' | 'stop' | 'suspend' {
  if (power === 'always-on') return 'off';
  return flyGuest(size).memory_mb <= 2048 ? 'suspend' : 'stop';
}

function perMonth(size: FleetMachineSize): number {
  const guest = flyGuest(size);
  return guest.cpus * 1.94 + Math.max(0, guest.memory_mb - guest.cpus * 256) / 256 * 1.25;
}

function costOf(size: FleetMachineSize, power: FleetPowerMode): FleetCostHint {
  const monthly = perMonth(size);
  const sleeping = Math.round((size.diskGb * VOLUME_USD_PER_GB_MONTH + 0.25) * 100) / 100;
  return {
    perHourUsd: Math.round(monthly / HOURS_PER_MONTH * 10_000) / 10_000,
    sleepingPerMonthUsd: sleeping,
    note: power === 'always-on'
      ? `About $${monthly.toFixed(0)} a month while always on, plus $${sleeping.toFixed(2)} for the data volume.`
      : `Fly puts it to sleep by itself when nothing uses it; asleep only the ${size.diskGb} GB data volume is billed.`,
    notes: power === 'always-on'
      ? [{ code: 'month-always-on', usd: Math.round(monthly) }, { code: 'plus-volume', usd: sleeping }]
      : [{ code: 'sleeps-itself' }, { code: 'asleep-volume', gb: size.diskGb }],
  };
}

function authorization(account: ProviderAccount): string {
  const token = account.secret.token?.trim();
  if (!token) throw FleetError.of('INVALID_REQUEST', 'Paste a Fly.io access token.', { action: 'Create one with `fly tokens create org` or on Fly\'s tokens page.', href: TOKENS_PAGE });
  return /^FlyV1 /i.test(token) ? token : `Bearer ${token}`;
}

function errorCode(response: ProviderHttpResponse): string {
  const status = response.json && typeof response.json === 'object' ? (response.json as { status?: unknown }).status : undefined;
  return typeof status === 'string' ? status : '';
}

/** Turns a Fly refusal into a problem with Fly's own words and the way to fix it. */
export function flyProblem(response: ProviderHttpResponse, doing: string): FleetError {
  const words = providerWords(response);
  const code = errorCode(response);
  const lower = words.toLowerCase();
  if (response.status === 401) {
    return FleetError.of('PROVIDER_AUTH_REJECTED', 'Fly.io refused the token.', { detail: words, action: 'Create a new organization token with `fly tokens create org` and paste it here.', href: TOKENS_PAGE });
  }
  if (response.status === 402 || /payment|billing|credit card|unpaid|high risk/.test(lower)) {
    return FleetError.of('PROVIDER_BALANCE_LOW', `Fly.io needs a payment method before it can ${doing}.`, { detail: words, action: 'Add a credit card or credit on Fly\'s billing page.', href: BILLING_PAGE });
  }
  if (response.status === 403) {
    return FleetError.of('PROVIDER_PERMISSION', `This Fly.io token may not ${doing}.`, {
      detail: words, action: 'FLUJO makes a new app per machine, so it needs an organization token: run `fly tokens create org` (not a deploy token for one app).', href: TOKENS_PAGE,
    });
  }
  if (/capacity/.test(code) || /insufficient (resources|capacity)|no capacity|could not reserve/.test(lower)) {
    return FleetError.of('PROVIDER_NO_CAPACITY', 'Fly.io has no room for this machine in that region right now.', { detail: words, action: 'Try again in a few minutes, or pick another region or size.' });
  }
  if (response.status === 429 || /limit|quota/.test(lower)) {
    return FleetError.of('PROVIDER_QUOTA', `Fly.io's limits do not allow this right now, so it cannot ${doing}.`, { detail: words, action: 'Wait a minute, or ask Fly to raise the organization\'s limits.' });
  }
  if (response.status >= 500) {
    return FleetError.of('PROVIDER_UNAVAILABLE', 'Fly.io is not answering properly right now.', { detail: words, action: 'Try again in a few minutes.' });
  }
  return FleetError.of('PROVIDER_REFUSED', `Fly.io refused to ${doing}.`, { detail: words });
}

async function call(account: ProviderAccount, method: string, path: string, options: ProviderCallOptions & {
  json?: unknown; doing: string; allow?: number[]; idempotencyKey?: string; timeoutMs?: number; idempotent?: boolean;
}): Promise<ProviderHttpResponse> {
  const response = await providerHttp({
    method, url: `${FLY_API}${path}`, json: options.json, signal: options.signal, timeoutMs: options.timeoutMs,
    headers: { authorization: authorization(account), ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}) },
    idempotent: options.idempotent ?? (method === 'GET' || method === 'DELETE' || Boolean(options.idempotencyKey)),
  });
  if ((response.status >= 200 && response.status < 300) || options.allow?.includes(response.status)) return response;
  throw flyProblem(response, options.doing);
}

export function flyAppName(name: string, machineKey: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '');
  return `flujo-${slug ? `${slug}-` : ''}${machineKey}`.slice(0, 63);
}

function addressOf(app: string): string {
  return `https://${app}.fly.dev`;
}

interface FlyMachine { id: string; state?: string; region?: string; config?: Record<string, unknown> & { guest?: { cpus?: number; memory_mb?: number }; services?: Array<Record<string, unknown>>; metadata?: Record<string, string> } }

function stateOf(state: string | undefined): FleetMachineState {
  switch (state) {
    case 'started': return 'online';
    case 'created': case 'starting': case 'replacing': case 'updating': return 'starting';
    case 'stopping': case 'suspending': return 'stopping';
    case 'stopped': case 'suspended': return 'sleeping';
    case 'destroying': return 'deleting';
    case 'destroyed': case 'failed': return 'failed';
    default: return 'unknown';
  }
}

function machineConfig(spec: { image: string; env: Record<string, string>; size: FleetMachineSize; power: FleetPowerMode; machineKey: string }, app: string, volumeId: string): Record<string, unknown> {
  return {
    image: spec.image,
    env: { ...spec.env, FLUJO_FLEET_KIND: 'fly', FLUJO_DATA_DIR: DATA_PATH, FLUJO_FLEET_PUBLIC_URL: addressOf(app), HOME: '/home/node' },
    guest: flyGuest(spec.size),
    services: [{
      protocol: 'tcp', internal_port: PORT,
      autostop: flyAutostop(spec.size, spec.power), autostart: true, min_machines_running: spec.power === 'always-on' ? 1 : 0,
      ports: [{ port: 443, handlers: ['tls', 'http'] }, { port: 80, handlers: ['http'], force_https: true }],
    }],
    mounts: [{ volume: volumeId, path: DATA_PATH }],
    restart: { policy: spec.power === 'always-on' ? 'always' : 'on-failure', max_retries: 5 },
    processes: [{ user: 'root', exec: ['/bin/sh', '-c', START_COMMAND] }],
    stop_config: { signal: 'SIGTERM', timeout: '30s' },
    metadata: { flujo_fleet: spec.machineKey },
  };
}

async function nearestRegion(account: ProviderAccount, options: ProviderCallOptions): Promise<string> {
  const response = await call(account, 'GET', '/v1/platform/regions', { ...options, doing: 'list regions', timeoutMs: 15_000 });
  const nearest = (response.json as { nearest?: unknown })?.nearest;
  return typeof nearest === 'string' && nearest ? nearest : 'iad';
}

async function getMachine(account: ProviderAccount, app: string, machineId: string, options: ProviderCallOptions): Promise<FlyMachine | null> {
  const response = await call(account, 'GET', `/v1/apps/${app}/machines/${machineId}`, { ...options, doing: 'read the machine', allow: [404] });
  return response.status === 404 ? null : response.json as FlyMachine;
}

async function waitForState(account: ProviderAccount, app: string, machineId: string, state: string, options: ProviderCallOptions): Promise<void> {
  const response = await call(account, 'GET', `/v1/apps/${app}/machines/${machineId}/wait?state=${state}&timeout=60`, {
    ...options, doing: 'wait for the machine', allow: [408], timeoutMs: 70_000,
  });
  if (response.status === 408) options.journal?.progress?.(`Fly.io is still bringing the machine to "${state}".`);
}

function appOf(ref: FleetProviderMachineRef): string {
  const app = ref.resources.app;
  if (!app) throw FleetError.of('INTERNAL', 'This Fly.io machine has no app name saved.');
  return app;
}

export const flyAdapter: FleetProviderAdapter = {
  provider: 'fly',
  bootTimeoutMs: 6 * 60_000,

  async check(account, options = {}) {
    const response = await call(account, 'GET', '/v1/tokens/current', { ...options, doing: 'check the token', timeoutMs: 15_000 });
    const tokens = (response.json as { tokens?: Array<{ org_slug?: string; organization?: string; apps?: string[] }> })?.tokens ?? [];
    const token = tokens.find((entry) => !account.secret.org || entry.org_slug === account.secret.org) ?? tokens[0];
    if (!token) {
      throw FleetError.of('PROVIDER_PERMISSION', 'This Fly.io token does not belong to an organization.', {
        action: 'Create an organization token with `fly tokens create org` and paste it here.', href: TOKENS_PAGE,
      });
    }
    if (token.apps && token.apps.length > 0) {
      throw FleetError.of('PROVIDER_PERMISSION', 'This is a Fly.io deploy token for one app; FLUJO needs to make new apps.', {
        detail: `The token is limited to: ${token.apps.join(', ')}`,
        action: 'Create an organization token with `fly tokens create org` and paste that instead.', href: TOKENS_PAGE,
      });
    }
    return { identity: token.organization ? `${token.organization} (${token.org_slug})` : token.org_slug };
  },

  sizes() {
    return (Object.keys(PRESET_SIZES) as FleetCpuSizePresetId[]).map((id) => {
      const size = PRESET_SIZES[id];
      const guest = flyGuest(size);
      return { id, size, providerType: `shared-cpu-${guest.cpus}x, ${guest.memory_mb / 1024} GB`, cost: costOf(size, 'sleep-when-idle') };
    });
  },

  costHint({ size, power }) {
    return costOf(size, power);
  },

  async create(account, spec: ProviderCreateSpec, options = {}) {
    const journal = options.journal;
    const app = flyAppName(spec.name, spec.machineKey);
    const org = account.secret.org?.trim() || (await flyOrg(account, options));
    await journal?.before('create-app');
    const created = await call(account, 'POST', '/v1/apps', { ...options, doing: 'make the app', allow: [409, 422], idempotencyKey: `flujo-fleet-${spec.machineKey}`, json: { name: app, org_slug: org } });
    if (created.status === 409 || created.status === 422) {
      const mine = await call(account, 'GET', `/v1/apps/${app}`, { ...options, doing: 'read the app', allow: [403, 404] });
      if (mine.status !== 200) throw FleetError.of('PROVIDER_REFUSED', 'Fly.io already has an app with this name.', { detail: providerWords(created), action: 'Pick another machine name.' });
    }
    await journal?.after('create-app', { app });
    let secretsVersion: number | undefined;
    if (Object.keys(spec.secrets).length > 0) {
      await journal?.before('set-secrets');
      const secrets = await call(account, 'POST', `/v1/apps/${app}/secrets`, { ...options, doing: 'store the machine\'s secret', idempotent: true, json: { values: spec.secrets } });
      const version = (secrets.json as { version?: unknown })?.version;
      secretsVersion = typeof version === 'number' ? version : undefined;
      await journal?.after('set-secrets');
    }
    for (const type of ['shared_v4', 'v6']) {
      await journal?.before(`assign-ip:${type}`);
      await call(account, 'POST', `/v1/apps/${app}/ip_assignments`, { ...options, doing: 'give the app an address', json: { type } });
      await journal?.after(`assign-ip:${type}`);
    }
    const region = spec.region ?? await nearestRegion(account, options);
    const guest = flyGuest(spec.size);
    await journal?.before('create-volume');
    const volume = await call(account, 'POST', `/v1/apps/${app}/volumes`, {
      ...options, doing: 'make the data volume', json: { name: 'flujo_data', region, size_gb: spec.size.diskGb, compute: guest, encrypted: true },
    });
    const volumeId = (volume.json as { id?: string })?.id;
    if (!volumeId) throw FleetError.of('PROVIDER_REFUSED', 'Fly.io did not make the data volume.', { detail: providerWords(volume) });
    await journal?.after('create-volume', { volume: volumeId });
    journal?.progress?.('Fly.io is starting the machine (the first start downloads the FLUJO image).');
    await journal?.before('create-machine');
    const machineResponse = await call(account, 'POST', `/v1/apps/${app}/machines`, {
      ...options, doing: 'make the machine', timeoutMs: 120_000,
      json: { name: 'flujo', region, config: machineConfig(spec, app, volumeId), ...(secretsVersion !== undefined ? { min_secrets_version: secretsVersion } : {}) },
    });
    const machine = machineResponse.json as FlyMachine;
    if (!machine?.id) throw FleetError.of('PROVIDER_REFUSED', 'Fly.io answered without a machine.', { detail: providerWords(machineResponse) });
    await journal?.after('create-machine', { machine: machine.id });
    await waitForState(account, app, machine.id, 'started', options);
    const ref: FleetProviderMachineRef = {
      provider: 'fly', accountId: account.accountId, providerMachineId: machine.id,
      resources: { app, volume: volumeId, machine: machine.id, machineKey: spec.machineKey, name: spec.name, org },
      region: machine.region ?? region, size: spec.size, power: spec.power, idleMinutes: spec.idleMinutes,
      url: addressOf(app), image: spec.image, createdAt: new Date().toISOString(),
    };
    return { ref, address: addressOf(app) } satisfies ProviderMachine;
  },

  async status(account, ref, options = {}) {
    const machine = await getMachine(account, appOf(ref), ref.providerMachineId, options);
    if (!machine) return { state: 'failed', detail: 'Fly.io no longer has this machine.' };
    return { state: stateOf(machine.state), address: addressOf(appOf(ref)), cost: costOf(ref.size, ref.power), detail: machine.state };
  },

  async wake(account, ref, _runtime, options = {}) {
    const app = appOf(ref);
    await options.journal?.before('start-machine');
    await call(account, 'POST', `/v1/apps/${app}/machines/${ref.providerMachineId}/start`, { ...options, doing: 'start the machine', idempotent: true });
    await options.journal?.after('start-machine');
    await waitForState(account, app, ref.providerMachineId, 'started', options);
    return { ref, address: addressOf(app) };
  },

  async sleep(account, ref, options = {}) {
    const app = appOf(ref);
    const machine = await getMachine(account, app, ref.providerMachineId, options);
    if (!machine || machine.state === 'stopped' || machine.state === 'suspended') return;
    await options.journal?.before('stop-machine');
    const suspend = flyGuest(ref.size).memory_mb <= 2048;
    const response = await call(account, 'POST', `/v1/apps/${app}/machines/${ref.providerMachineId}/${suspend ? 'suspend' : 'stop'}`, {
      ...options, doing: 'put the machine to sleep', idempotent: true, allow: suspend ? [400, 412] : [], json: suspend ? undefined : { signal: 'SIGTERM', timeout: '30s' },
    });
    if (suspend && response.status !== 200) {
      await call(account, 'POST', `/v1/apps/${app}/machines/${ref.providerMachineId}/stop`, { ...options, doing: 'put the machine to sleep', idempotent: true, json: { signal: 'SIGTERM', timeout: '30s' } });
    }
    await options.journal?.after('stop-machine');
  },

  async restart(account, ref, runtime, options = {}) {
    const app = appOf(ref);
    const machine = await getMachine(account, app, ref.providerMachineId, options);
    if (!machine) throw FleetError.of('MACHINE_NOT_FOUND', 'Fly.io no longer has this machine.');
    if (machine.state !== 'started') return flyAdapter.wake(account, ref, runtime, options);
    await options.journal?.before('restart-machine');
    await call(account, 'POST', `/v1/apps/${app}/machines/${ref.providerMachineId}/restart?timeout=30s`, { ...options, doing: 'restart the machine', idempotent: true });
    await options.journal?.after('restart-machine');
    await waitForState(account, app, ref.providerMachineId, 'started', options);
    return { ref, address: addressOf(app) };
  },

  async resize(account, ref, size, _runtime, options = {}) {
    const app = appOf(ref);
    const machine = await getMachine(account, app, ref.providerMachineId, options);
    if (!machine?.config) throw FleetError.of('MACHINE_NOT_FOUND', 'Fly.io no longer has this machine.');
    const services = (machine.config.services ?? []).map((service) => ({
      ...service, autostop: flyAutostop(size, ref.power), min_machines_running: ref.power === 'always-on' ? 1 : 0,
    }));
    const restart = { policy: ref.power === 'always-on' ? 'always' : 'on-failure', max_retries: 5 };
    await options.journal?.before('update-machine');
    await call(account, 'POST', `/v1/apps/${app}/machines/${ref.providerMachineId}`, {
      ...options, doing: 'resize the machine', idempotent: true, timeoutMs: 120_000, json: { config: { ...machine.config, guest: flyGuest(size), services, restart } },
    });
    await options.journal?.after('update-machine');
    return { ref: { ...ref, size }, address: addressOf(app) } satisfies ProviderChange;
  },

  async update(account, ref, runtime, options = {}) {
    const app = appOf(ref);
    const machine = await getMachine(account, app, ref.providerMachineId, options);
    if (!machine?.config) throw FleetError.of('MACHINE_NOT_FOUND', 'Fly.io no longer has this machine.');
    await options.journal?.before('update-machine');
    await call(account, 'POST', `/v1/apps/${app}/machines/${ref.providerMachineId}`, {
      ...options, doing: 'start the machine on the new FLUJO version', idempotent: true, timeoutMs: 120_000, json: { config: { ...machine.config, image: runtime.image } },
    });
    await options.journal?.after('update-machine');
    await waitForState(account, app, ref.providerMachineId, 'started', options);
    return { ref: { ...ref, image: runtime.image }, address: addressOf(app) } satisfies ProviderChange;
  },

  async setPower(account, ref, options = {}) {
    await flyAdapter.resize(account, ref, ref.size, { image: ref.image, env: {}, secrets: {} }, options);
  },

  async remove(account, ref, options = {}) {
    await flyAdapter.cleanup(account, ref.resources.machineKey ?? '', ref.resources, options);
  },

  async logs(account, ref, lines = 200, options = {}) {
    const response = await call(account, 'GET', `/v1/apps/${appOf(ref)}/machines/${ref.providerMachineId}/events?limit=${Math.min(100, lines)}`, { ...options, doing: 'read the machine\'s events' });
    const events = (response.json as Array<{ type?: string; status?: string; source?: string; timestamp?: number; request?: { exit_event?: { exit_code?: number; oom_killed?: boolean } } }>) ?? [];
    const lineFor = (event: (typeof events)[number]) => {
      const exit = event.request?.exit_event;
      const extra = exit ? ` (exit code ${exit.exit_code ?? '?'}${exit.oom_killed ? ', out of memory' : ''})` : '';
      return `${event.timestamp ? new Date(event.timestamp).toISOString() : ''} ${event.type ?? ''} ${event.status ?? ''} by ${event.source ?? 'fly'}${extra}`.trim();
    };
    return [...events].reverse().map(lineFor).concat(`Full output: run \`fly logs -a ${appOf(ref)}\`.`).slice(-lines);
  },

  async find(account, machineKey, partial, options = {}) {
    const app = partial.app;
    if (!app) return null;
    const response = await call(account, 'GET', `/v1/apps/${app}/machines`, { ...options, doing: 'list the machines', allow: [404] });
    if (response.status === 404) return null;
    const machine = (response.json as FlyMachine[]).find((candidate) => candidate.config?.metadata?.flujo_fleet === machineKey) ?? (response.json as FlyMachine[])[0];
    if (!machine) return null;
    const guest = machine.config?.guest;
    const memoryGb = (guest?.memory_mb ?? 2048) / 1024;
    const autostop = machine.config?.services?.[0]?.autostop;
    return {
      ref: {
        provider: 'fly', accountId: account.accountId, providerMachineId: machine.id,
        resources: { ...partial, app, machine: machine.id, machineKey },
        region: machine.region, size: { cpus: guest?.cpus ?? 1, memoryGb, diskGb: 10 },
        power: autostop === 'off' || autostop === false ? 'always-on' : 'sleep-when-idle', idleMinutes: 30,
        url: addressOf(app), image: '', createdAt: new Date().toISOString(),
      },
      address: addressOf(app),
    };
  },

  async holds(account, _machineKey, { app }, options = {}) {
    if (!app) return false;
    const { status } = await call(account, 'GET', `/v1/apps/${app}`, { ...options, doing: 'look for the app', allow: [403, 404] });
    return status === 200;
  },

  async cleanup(account, _machineKey, partial, options = {}) {
    const app = partial.app;
    if (!app) return;
    await options.journal?.before(`delete-app:${app}`);
    await call(account, 'DELETE', `/v1/apps/${app}`, { ...options, doing: 'delete the app', allow: [404] });
    await options.journal?.after(`delete-app:${app}`);
  },
};

async function flyOrg(account: ProviderAccount, options: ProviderCallOptions): Promise<string> {
  const response = await call(account, 'GET', '/v1/tokens/current', { ...options, doing: 'check the token', timeoutMs: 15_000 });
  const slug = (response.json as { tokens?: Array<{ org_slug?: string }> })?.tokens?.[0]?.org_slug;
  return slug || 'personal';
}
