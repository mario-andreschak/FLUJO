import type { FleetProviderMachineRef } from '@/shared/types/fleet';
import { installFakeFetch, json, recordingJournal } from './fakeHttp';

interface FakeSandbox {
  sandboxId: string;
  exitCode: number | null;
  url: string;
  poll: jest.Mock;
  tunnels: jest.Mock;
  terminate: jest.Mock;
  logs: { tail: jest.Mock };
}

const mockModal = {
  tokenInfo: jest.fn(),
  created: [] as Array<{ params: Record<string, unknown>; sandbox: FakeSandbox }>,
  sandboxes: new Map<string, FakeSandbox>(),
  volumesDeleted: [] as string[],
  volumesMissing: [] as string[],
  volumeVersions: [] as Array<number | undefined>,
  secrets: [] as Array<Record<string, string>>,
  closed: 0,
};

function mockNewSandbox(id: string, url: string): FakeSandbox {
  const sandbox: FakeSandbox = {
    sandboxId: id, exitCode: null, url,
    poll: jest.fn(async () => sandbox.exitCode),
    tunnels: jest.fn(async () => ({ 4200: { url } })),
    terminate: jest.fn(async () => { sandbox.exitCode = 0; return 0; }),
    logs: { tail: jest.fn(async function* tail() { yield { message: 'FLUJO is ready\n' }; yield { message: 'fleet: joined\n' }; }) },
  };
  mockModal.sandboxes.set(id, sandbox);
  return sandbox;
}

const MockNotFoundError = class NotFoundError extends Error {};

jest.mock('modal', () => ({
  ModalClient: class {
    cpClient = { tokenInfoGet: (...args: unknown[]) => mockModal.tokenInfo(...args) };
    apps = { fromName: async (name: string) => ({ appId: `ap-${name}`, name }) };
    images = { fromRegistry: (tag: string) => ({ tag }) };
    volumes = {
      fromName: async (name: string, params?: { version?: number }) => {
        if (mockModal.volumesMissing.includes(name)) throw new MockNotFoundError(`Volume ${name} not found`);
        mockModal.volumeVersions.push(params?.version);
        return { name };
      },
      delete: async (name: string) => { mockModal.volumesDeleted.push(name); },
    };
    secrets = { fromObject: async (values: Record<string, string>) => { mockModal.secrets.push(values); return { secretId: 'st-1' }; } };
    sandboxes = {
      create: async (_app: unknown, _image: unknown, params: Record<string, unknown>) => {
        const count = mockModal.created.length + 1;
        const sandbox = mockNewSandbox(`sb-${count}`, `https://sb${count}.mockModal.host`);
        mockModal.created.push({ params, sandbox });
        return sandbox;
      },
      fromId: async (id: string) => {
        const sandbox = mockModal.sandboxes.get(id);
        if (!sandbox) throw new MockNotFoundError(`Sandbox ${id} not found`);
        return sandbox;
      },
      fromName: async () => { throw new MockNotFoundError('no sandbox with that name'); },
    };
    close() { mockModal.closed += 1; }
  },
}));

import { modalAdapter, modalProblem } from '@/backend/services/fleet/providers/modal';
import { isFleetError } from '@/backend/services/fleet/errors';

const account = { accountId: 'acct_m', provider: 'modal' as const, secret: { tokenId: 'ak-test', tokenSecret: 'as-test' } };
const spec = {
  machineKey: 'mkey123456', name: 'Night shift', size: { cpus: 2, memoryGb: 2, diskGb: 20 }, power: 'sleep-when-idle' as const, idleMinutes: 30,
  image: 'ghcr.io/mario-andreschak/flujo:3.50.3', env: { FLUJO_FLEET_JOIN: 'JOINCODE' }, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' },
};

beforeEach(() => {
  mockModal.created = [];
  mockModal.sandboxes.clear();
  mockModal.volumesDeleted = [];
  mockModal.volumesMissing = [];
  mockModal.volumeVersions = [];
  mockModal.secrets = [];
  mockModal.tokenInfo.mockReset();
});

test('the key check names the Modal workspace', async () => {
  mockModal.tokenInfo.mockResolvedValue({ workspaceName: 'flujo-app', tokenName: 'laptop', userIdentity: {} });
  expect(await modalAdapter.check(account)).toEqual({ identity: 'workspace flujo-app' });
});

test('a token pair that does not belong together is refused with how to fix it', async () => {
  mockModal.tokenInfo.mockRejectedValue(Object.assign(new Error('/mockModal.client.ModalClient/TokenInfoGet UNAUTHENTICATED: Token not found'), { code: 16 }));
  const error = await modalAdapter.check(account).catch((caught: unknown) => caught);
  expect(isFleetError(error) && error.problem).toMatchObject({
    code: 'PROVIDER_AUTH_REJECTED', detail: expect.stringContaining('Token not found'), action: expect.stringContaining('ak-'),
  });
});

test.each([
  [Object.assign(new Error('RESOURCE_EXHAUSTED: too many sandboxes'), { code: 8 }), 'PROVIDER_QUOTA'],
  [new Error('Workspace has reached its spend limit'), 'PROVIDER_BALANCE_LOW'],
  [Object.assign(new Error('UNAVAILABLE: connection reset'), { code: 14 }), 'PROVIDER_UNAVAILABLE'],
  [new Error('Image pull failed: manifest unknown'), 'PROVIDER_REFUSED'],
])('Modal\'s failure %p becomes %s', (error, code) => {
  expect(modalProblem(error, 'make a machine').problem).toMatchObject({ code, detail: error.message });
});

test('a new machine is a sandbox with a tunnel on 4200, a data volume and the secret kept as a Modal secret', async () => {
  const { journal, entries } = recordingJournal();
  const made = await modalAdapter.create(account, spec, { journal });
  expect(made.address).toBe('https://sb1.mockModal.host');
  expect(made.ref).toMatchObject({ providerMachineId: 'sb-1', resources: { app: 'flujo-fleet', volume: 'flujo-fleet-mkey123456', sandbox: 'sb-1', machineKey: 'mkey123456' } });
  const { params } = mockModal.created[0];
  expect(params).toMatchObject({
    encryptedPorts: [4200], timeoutMs: 24 * 60 * 60_000, idleTimeoutMs: (30 + 15) * 60_000, workdir: '/app',
    command: ['sh', '-c', expect.stringMatching(/exec node scripts\/launch-next\.mjs start -p 4200 -H 0\.0\.0\.0$/)],
    env: { FLUJO_FLEET_JOIN: 'JOINCODE', FLUJO_FLEET_KIND: 'modal', FLUJO_DATA_DIR: '/data/flujo' },
    volumes: { '/data': { name: 'flujo-fleet-mkey123456' } }, memoryMiB: 2048, name: 'flujo-mkey123456', tags: { flujo_fleet: 'mkey123456' },
  });
  expect(JSON.stringify(params.env)).not.toContain('seal-secret-value');
  expect(mockModal.secrets).toEqual([{ FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' }]);
  expect(entries).toEqual(['before open-volume', 'after open-volume', 'before create-sandbox', 'after create-sandbox']);
});

test('FLUJO keeps its data in a real folder inside the volume, because Modal mounts a volume as a link and FLUJO refuses a linked data folder', async () => {
  const made = await modalAdapter.create(account, spec);
  await modalAdapter.sleep(account, made.ref);
  await modalAdapter.wake(account, made.ref, { image: spec.image, env: {}, secrets: spec.secrets });
  expect(mockModal.created).toHaveLength(2);
  for (const { params } of mockModal.created) {
    const mounts = Object.keys(params.volumes as Record<string, unknown>);
    const dataDir = (params.env as Record<string, string>).FLUJO_DATA_DIR;
    expect(mounts).toHaveLength(1);
    expect(dataDir).not.toBe(mounts[0]);
    expect(dataDir.startsWith(`${mounts[0]}/`)).toBe(true);
  }
});

test('FLUJO starts with the real path of its data folder, because the volume path is a link and FLUJO refuses a link above its Codex login', async () => {
  const made = await modalAdapter.create(account, spec);
  await modalAdapter.sleep(account, made.ref);
  await modalAdapter.wake(account, made.ref, { image: spec.image, env: {}, secrets: spec.secrets });
  expect(mockModal.created).toHaveLength(2);
  for (const { params } of mockModal.created) {
    const [shell, flag, script] = params.command as string[];
    expect([shell, flag]).toEqual(['sh', '-c']);
    const resolved = script.indexOf('FLUJO_DATA_DIR="$(cd "$FLUJO_DATA_DIR" && pwd -P)" && export FLUJO_DATA_DIR');
    expect(resolved).toBeGreaterThan(script.indexOf('mkdir -p "$FLUJO_DATA_DIR"'));
    expect(script.indexOf('exec node scripts/launch-next.mjs')).toBeGreaterThan(resolved);
  }
});

test('the data volume is of version 2, because version 1 refuses the hard links FLUJO publishes its lock and key files with', async () => {
  const made = await modalAdapter.create(account, spec);
  await modalAdapter.sleep(account, made.ref);
  await modalAdapter.wake(account, made.ref, { image: spec.image, env: {}, secrets: spec.secrets });
  expect(mockModal.volumeVersions).toEqual([2, 2]);
});

test('sleep ends the sandbox (Modal saves the volume), wake starts a new one with a new address', async () => {
  const made = await modalAdapter.create(account, spec);
  const ref: FleetProviderMachineRef = made.ref;
  await modalAdapter.sleep(account, ref);
  expect(mockModal.sandboxes.get('sb-1')?.terminate).toHaveBeenCalledWith({ wait: true });
  expect(await modalAdapter.status(account, ref)).toMatchObject({ state: 'sleeping' });
  const woke = await modalAdapter.wake(account, ref, { image: spec.image, env: {}, secrets: spec.secrets });
  expect(woke.address).toBe('https://sb2.mockModal.host');
  expect(woke.ref).toMatchObject({ providerMachineId: 'sb-2', url: 'https://sb2.mockModal.host', resources: { sandbox: 'sb-2', volume: 'flujo-fleet-mkey123456' } });
  expect(mockModal.created[1].params).toMatchObject({ volumes: { '/data': { name: 'flujo-fleet-mkey123456' } } });
  expect(mockModal.created[1].params.env).not.toHaveProperty('FLUJO_FLEET_JOIN');
});

test('an always-on sandbox has no idle timeout; removing deletes the sandbox and its volume', async () => {
  const made = await modalAdapter.create(account, { ...spec, power: 'always-on' });
  expect(mockModal.created[0].params).not.toHaveProperty('idleTimeoutMs');
  await modalAdapter.remove(account, made.ref);
  expect(mockModal.sandboxes.get('sb-1')?.terminate).toHaveBeenCalled();
  expect(mockModal.volumesDeleted).toEqual(['flujo-fleet-mkey123456']);
});

test('update starts a new sandbox on the new image and the same volume, and the ref names the image', async () => {
  const made = await modalAdapter.create(account, spec);
  const next = 'ghcr.io/mario-andreschak/flujo:3.50.4@sha256:def';
  const updated = await modalAdapter.update?.(account, made.ref, { image: next, env: {}, secrets: spec.secrets });
  expect(mockModal.sandboxes.get('sb-1')?.terminate).toHaveBeenCalled();
  expect(updated).toMatchObject({ address: 'https://sb2.mockModal.host', ref: { image: next, providerMachineId: 'sb-2', resources: { volume: 'flujo-fleet-mkey123456' } } });
  expect(mockModal.created[1].params).toMatchObject({ volumes: { '/data': { name: 'flujo-fleet-mkey123456' } }, idleTimeoutMs: 45 * 60_000 });
});

test('keeping a sleep-when-idle machine alive opens a connection through its Modal address', async () => {
  const made = await modalAdapter.create(account, spec);
  const fake = installFakeFetch([{ method: 'GET', match: /^https:\/\/sb1\.mockModal\.host\/api\/fleet\/protocol\/card$/, reply: json(200, { card: {} }) }]);
  try {
    await modalAdapter.keepAlive?.(account, made.ref, Date.now() + 60 * 60_000);
    await modalAdapter.keepAlive?.(account, { ...made.ref, power: 'always-on' }, Date.now() + 60 * 60_000);
    expect(fake.calls.map((call) => call.url)).toEqual(['https://sb1.mockModal.host/api/fleet/protocol/card']);
  } finally {
    fake.restore();
  }
  const down = installFakeFetch([]);
  try {
    await expect(modalAdapter.keepAlive?.(account, made.ref, Date.now())).rejects.toMatchObject({ problem: { code: 'PEER_UNREACHABLE' } });
  } finally {
    down.restore();
  }
});

test('the machine\'s output comes from the sandbox logs', async () => {
  const made = await modalAdapter.create(account, spec);
  expect(await modalAdapter.logs(account, made.ref, 20)).toEqual(['FLUJO is ready', 'fleet: joined']);
});

test('costs follow Modal\'s per-second prices', () => {
  const [small] = modalAdapter.sizes();
  expect(small.cost.perHourUsd).toBeGreaterThan(0);
  expect(small.cost.sleepingPerMonthUsd).toBe(0);
});

test('an account has a machine as long as its data volume is there, also while no sandbox runs', async () => {
  expect(await modalAdapter.holds?.(account, 'mkey123456', { sandbox: 'sb-ended' })).toBe(true);
  mockModal.volumesMissing = ['flujo-fleet-mkey123456'];
  expect(await modalAdapter.holds?.(account, 'mkey123456', { sandbox: 'sb-ended' })).toBe(false);
});
