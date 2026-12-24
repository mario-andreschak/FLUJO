import { flyAdapter, flyAppName, flyAutostop, flyGuest, flyProblem } from '@/backend/services/fleet/providers/fly';
import { isFleetError } from '@/backend/services/fleet/errors';
import { installFakeFetch, json, recordingJournal, type FakeRoute } from './fakeHttp';

const account = { accountId: 'acct_f', provider: 'fly' as const, secret: { token: 'FlyV1 fm2_testtoken' } };

let restore: (() => void) | undefined;
afterEach(() => { restore?.(); restore = undefined; });
function fake(routes: FakeRoute[]) {
  const installed = installFakeFetch(routes);
  restore = installed.restore;
  return installed.calls;
}

const MACHINE = {
  id: '3d8d9e1fc75789', name: 'flujo', state: 'created', region: 'fra', instance_id: '01J', private_ip: 'fdaa::3',
  config: { guest: { cpu_kind: 'shared', cpus: 1, memory_mb: 2048 }, services: [{ protocol: 'tcp', internal_port: 4200, autostop: 'suspend', autostart: true }], metadata: { flujo_fleet: 'fkey123456' } },
};

test('an organization token shows the organization; FlyV1 tokens are sent as they are', async () => {
  const calls = fake([{ method: 'GET', match: /\/v1\/tokens\/current$/, reply: json(200, { tokens: [{ token_id: 't1', org_slug: 'personal', organization: 'Mario', user: 'a1b2c3d' }] }) }]);
  expect(await flyAdapter.check(account)).toEqual({ identity: 'Mario (personal)' });
  expect(calls[0].headers.authorization).toBe('FlyV1 fm2_testtoken');
});

test('a deploy token for one app is refused with how to make an organization token', async () => {
  fake([{ method: 'GET', match: /\/v1\/tokens\/current$/, reply: json(200, { tokens: [{ token_id: 't1', org_slug: 'personal', organization: 'Mario', apps: ['website'] }] }) }]);
  const error = await flyAdapter.check(account).catch((caught: unknown) => caught);
  expect(isFleetError(error) && error.problem).toMatchObject({ code: 'PROVIDER_PERMISSION', detail: expect.stringContaining('website'), action: expect.stringContaining('fly tokens create org') });
});

test('a bare token is sent as a bearer token, and a refusal keeps Fly\'s words', async () => {
  const calls = fake([{ method: 'GET', match: /\/v1\/tokens\/current$/, reply: json(401, { error: 'token validation error' }) }]);
  const error = await flyAdapter.check({ ...account, secret: { token: 'fo1_abc' } }).catch((caught: unknown) => caught);
  expect(calls[0].headers.authorization).toBe('Bearer fo1_abc');
  expect(isFleetError(error) && error.problem).toMatchObject({ code: 'PROVIDER_AUTH_REJECTED', detail: 'token validation error (HTTP 401)' });
});

test.each([
  [412, { error: 'insufficient resources to create new machine with existing volume', status: 'insufficient_capacity' }, 'PROVIDER_NO_CAPACITY'],
  [422, { error: 'We need your payment information to continue! Add a credit card or buy credit.' }, 'PROVIDER_BALANCE_LOW'],
  [403, { error: 'unauthorized' }, 'PROVIDER_PERMISSION'],
  [429, { error: 'rate limit exceeded' }, 'PROVIDER_QUOTA'],
])('HTTP %i becomes the right problem', (status, body, code) => {
  const problem = flyProblem({ status, headers: new Headers(), text: JSON.stringify(body), json: body }, 'make the machine').problem;
  expect(problem.code).toBe(code);
  expect(problem.detail).toContain(body.error);
});

test('shared CPUs carry up to 2 GB each; suspend only up to 2 GB', () => {
  expect(flyGuest({ cpus: 1, memoryGb: 2, diskGb: 10 })).toEqual({ cpu_kind: 'shared', cpus: 1, memory_mb: 2048 });
  expect(flyGuest({ cpus: 1, memoryGb: 4, diskGb: 10 })).toEqual({ cpu_kind: 'shared', cpus: 2, memory_mb: 4096 });
  expect(flyAutostop({ cpus: 1, memoryGb: 2, diskGb: 10 }, 'sleep-when-idle')).toBe('suspend');
  expect(flyAutostop({ cpus: 2, memoryGb: 4, diskGb: 10 }, 'sleep-when-idle')).toBe('stop');
  expect(flyAutostop({ cpus: 2, memoryGb: 4, diskGb: 10 }, 'always-on')).toBe('off');
  expect(flyAppName('Mario\'s Laptop helper!', 'fkey123456')).toBe('flujo-mario-s-laptop-helper-fkey123456');
});

test('a new machine: app, secret, addresses, volume at /data, and a machine that hands /data to the node user', async () => {
  const calls = fake([
    { method: 'GET', match: /\/v1\/tokens\/current$/, reply: json(200, { tokens: [{ token_id: 't1', org_slug: 'personal', organization: 'Mario' }] }) },
    { method: 'POST', match: /\/v1\/apps$/, reply: json(201, { id: 'app_1', created_at: 1766188800 }) },
    { method: 'POST', match: /\/secrets$/, reply: json(200, { version: 3 }) },
    { method: 'POST', match: /\/ip_assignments$/, reply: json(200, { ip: '2a09:8280:1::1', shared: false }) },
    { method: 'GET', match: /\/v1\/platform\/regions$/, reply: json(200, { nearest: 'fra', Regions: [] }) },
    { method: 'POST', match: /\/volumes$/, reply: json(200, { id: 'vol_abc', name: 'flujo_data', region: 'fra', size_gb: 10, state: 'created' }) },
    { method: 'POST', match: /\/machines$/, reply: json(200, MACHINE) },
    { method: 'GET', match: /\/wait\?state=started/, reply: json(200, { ok: true, state: 'started' }) },
  ]);
  const { journal, entries } = recordingJournal();
  const made = await flyAdapter.create(account, {
    machineKey: 'fkey123456', name: 'Night shift', size: { cpus: 1, memoryGb: 2, diskGb: 10 }, power: 'sleep-when-idle', idleMinutes: 30,
    image: 'ghcr.io/mario-andreschak/flujo:3.50.3', env: { FLUJO_FLEET_JOIN: 'JOINCODE' }, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' },
  }, { journal });
  expect(made.address).toBe('https://flujo-night-shift-fkey123456.fly.dev');
  expect(made.ref.resources).toMatchObject({ app: 'flujo-night-shift-fkey123456', volume: 'vol_abc', machine: MACHINE.id });
  expect(calls.find((call) => call.url.endsWith('/v1/apps'))?.body).toEqual({ name: 'flujo-night-shift-fkey123456', org_slug: 'personal' });
  expect(calls.find((call) => call.url.endsWith('/secrets'))?.body).toEqual({ values: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' } });
  expect(calls.filter((call) => call.url.endsWith('/ip_assignments')).map((call) => call.body)).toEqual([{ type: 'shared_v4' }, { type: 'v6' }]);
  const machine = calls.find((call) => call.url.endsWith('/machines'))?.body as { config: Record<string, unknown>; min_secrets_version: number; region: string };
  expect(machine.region).toBe('fra');
  expect(machine.min_secrets_version).toBe(3);
  expect(machine.config).toMatchObject({
    image: 'ghcr.io/mario-andreschak/flujo:3.50.3',
    env: { FLUJO_FLEET_JOIN: 'JOINCODE', FLUJO_FLEET_KIND: 'fly', FLUJO_DATA_DIR: '/data', FLUJO_FLEET_PUBLIC_URL: made.address, HOME: '/home/node' },
    guest: { cpu_kind: 'shared', cpus: 1, memory_mb: 2048 },
    services: [{ internal_port: 4200, autostop: 'suspend', autostart: true, min_machines_running: 0 }],
    mounts: [{ volume: 'vol_abc', path: '/data' }],
    processes: [{ user: 'root', exec: ['/bin/sh', '-c', expect.stringContaining('chown node:node /data && exec setpriv --reuid=node') ] }],
  });
  expect(JSON.stringify(machine.config)).not.toContain('seal-secret-value');
  expect(entries.filter((entry) => entry.startsWith('before'))).toEqual([
    'before create-app', 'before set-secrets', 'before assign-ip:shared_v4', 'before assign-ip:v6', 'before create-volume', 'before create-machine',
  ]);
});

test('sleep suspends small machines, removing deletes the whole app', async () => {
  const ref = {
    provider: 'fly' as const, accountId: 'acct_f', providerMachineId: MACHINE.id, resources: { app: 'flujo-night-shift-fkey123456', machineKey: 'fkey123456' },
    size: { cpus: 1, memoryGb: 2, diskGb: 10 }, power: 'sleep-when-idle' as const, idleMinutes: 30, url: 'https://flujo-night-shift-fkey123456.fly.dev',
    image: 'img', createdAt: '2026-12-20T00:00:00.000Z',
  };
  const calls = fake([
    { method: 'GET', match: /\/machines\/3d8d9e1fc75789$/, reply: json(200, { ...MACHINE, state: 'started' }) },
    { method: 'POST', match: /\/suspend$/, reply: json(200, { ok: true }) },
    { method: 'DELETE', match: /\/v1\/apps\/flujo-night-shift-fkey123456$/, reply: json(202, undefined) },
  ]);
  await flyAdapter.sleep(account, ref);
  await flyAdapter.remove(account, ref);
  expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
    `GET /v1/apps/flujo-night-shift-fkey123456/machines/${MACHINE.id}`,
    `POST /v1/apps/flujo-night-shift-fkey123456/machines/${MACHINE.id}/suspend`,
    'DELETE /v1/apps/flujo-night-shift-fkey123456',
  ]);
});

test('update replaces the image in the machine\'s configuration, which starts it, and keeps the rest', async () => {
  const ref = {
    provider: 'fly' as const, accountId: 'acct_f', providerMachineId: MACHINE.id, resources: { app: 'flujo-night-shift-fkey123456', machineKey: 'fkey123456' },
    size: { cpus: 1, memoryGb: 2, diskGb: 10 }, power: 'sleep-when-idle' as const, idleMinutes: 30, url: 'https://flujo-night-shift-fkey123456.fly.dev',
    image: 'ghcr.io/mario-andreschak/flujo:3.50.3', createdAt: '2026-12-20T00:00:00.000Z',
  };
  const configured = { ...MACHINE.config, image: 'ghcr.io/mario-andreschak/flujo:3.50.3', mounts: [{ volume: 'vol_abc', path: '/data' }] };
  const calls = fake([
    { method: 'GET', match: /\/machines\/3d8d9e1fc75789$/, reply: json(200, { ...MACHINE, state: 'suspended', config: configured }) },
    { method: 'POST', match: /\/machines\/3d8d9e1fc75789$/, reply: json(200, MACHINE) },
    { method: 'GET', match: /\/wait\?state=started/, reply: json(200, { ok: true, state: 'started' }) },
  ]);
  const next = 'ghcr.io/mario-andreschak/flujo:3.50.4@sha256:def';
  const { journal, entries } = recordingJournal();
  const updated = await flyAdapter.update?.(account, ref, { image: next, env: {}, secrets: {} }, { journal });
  expect(updated).toEqual({ ref: { ...ref, image: next }, address: ref.url });
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ config: { ...configured, image: next } });
  expect(entries).toEqual(['before update-machine', 'after update-machine']);
});

test('an account has a machine as long as its app is there; an app of somebody else is not its own', async () => {
  fake([
    { method: 'GET', match: /\/v1\/apps\/flujo-mine$/, reply: json(200, { name: 'flujo-mine' }) },
    { method: 'GET', match: /\/v1\/apps\/flujo-gone$/, reply: json(404, { error: 'app not found' }) },
    { method: 'GET', match: /\/v1\/apps\/flujo-theirs$/, reply: json(403, { error: 'unauthorized' }) },
  ]);
  expect(await flyAdapter.holds?.(account, 'fkey123456', { app: 'flujo-mine' })).toBe(true);
  expect(await flyAdapter.holds?.(account, 'fkey123456', { app: 'flujo-gone' })).toBe(false);
  expect(await flyAdapter.holds?.(account, 'fkey123456', { app: 'flujo-theirs' })).toBe(false);
  expect(await flyAdapter.holds?.(account, 'fkey123456', {})).toBe(false);
});
