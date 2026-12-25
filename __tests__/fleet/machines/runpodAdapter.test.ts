import { RUNPOD_GPU, runpodAdapter, runpodCpuChoices, runpodGpuChoices, runpodProblem, runpodStorage } from '@/backend/services/fleet/providers/runpod';
import { isFleetError } from '@/backend/services/fleet/errors';
import type { FleetProviderMachineRef } from '@/shared/types/fleet';
import { installFakeFetch, json, recordingJournal, type FakeRoute } from './fakeHttp';

const account = { accountId: 'acct_1', provider: 'runpod' as const, secret: { apiKey: 'rpa_TESTKEY' } };
const API = /^https:\/\/api\.runpod\.io\//;

const POD = {
  id: 'h7x2k9pod', name: 'flujo-studio-abcde12345', status: 'RUNNING', dataCenterId: 'EU-RO-1', cost: 0.06,
  cpu: { id: 'cpu3c', vcpuCount: 2, memory: 4 }, actions: ['stop', 'restart', 'terminate'], runtime: { uptimeSeconds: 12 },
};

let restore: (() => void) | undefined;
afterEach(() => { restore?.(); restore = undefined; });

function fake(routes: FakeRoute[]) {
  const installed = installFakeFetch(routes);
  restore = installed.restore;
  return installed.calls;
}

const ref: FleetProviderMachineRef = {
  provider: 'runpod', accountId: 'acct_1', providerMachineId: POD.id,
  resources: { pod: POD.id, volume: 'vol_9', dataCenter: 'EU-RO-1', machineKey: 'abcde12345', name: 'Studio', 'secret:FLUJO_FLEET_SEAL_SECRET': 'sec_1' },
  size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle', idleMinutes: 30,
  url: `https://${POD.id}-4200.proxy.runpod.net`, image: 'ghcr.io/mario-andreschak/flujo:3.50.3', createdAt: '2026-12-20T00:00:00.000Z',
};

describe('RunPod key check', () => {
  test('a working key shows the account email and balance', async () => {
    const calls = fake([
      { method: 'GET', match: /\/v2\/billing\/balance$/, reply: json(200, { balanceAmount: 4.4988780438, billingMode: 'PREPAID' }) },
      { method: 'POST', match: /\/v2\/(pods|account\/secrets|network-volumes)$/, reply: json(422, { title: 'Unprocessable Entity', status: 422, detail: 'validation failed' }) },
      { method: 'POST', match: /\/graphql$/, reply: json(200, { data: { myself: { email: 'owner@example.com', clientBalance: 4.4988780438 } } }) },
    ]);
    const result = await runpodAdapter.check(account);
    expect(result).toMatchObject({ identity: 'owner@example.com', balanceUsd: 4.5 });
    expect(calls.every((call) => call.headers.authorization === 'Bearer rpa_TESTKEY')).toBe(true);
  });

  test('a read-only key is refused with RunPod\'s words and how to fix it', async () => {
    fake([
      { method: 'GET', match: /\/v2\/billing\/balance$/, reply: json(200, { balanceAmount: 10 }) },
      { method: 'POST', match: /\/v2\/pods$/, reply: json(403, { title: 'Forbidden', status: 403, detail: 'this token does not grant pods:write' }) },
    ]);
    const error = await runpodAdapter.check(account).catch((caught: unknown) => caught);
    expect(isFleetError(error) && error.problem).toMatchObject({
      code: 'PROVIDER_PERMISSION',
      message: expect.stringContaining('read-only'),
      detail: expect.stringContaining('this token does not grant pods:write'),
      action: expect.stringContaining('Read/Write'),
    });
  });

  test('a wrong key is refused as such', async () => {
    fake([{ method: 'GET', match: API, reply: json(401, { detail: 'Subject token is invalid or expired' }) }]);
    const error = await runpodAdapter.check(account).catch((caught: unknown) => caught);
    expect(isFleetError(error) && error.problem).toMatchObject({ code: 'PROVIDER_AUTH_REJECTED', detail: 'Subject token is invalid or expired (HTTP 401)' });
  });

  test('a balance under one dollar is a warning with the top-up page', async () => {
    fake([
      { method: 'GET', match: /\/v2\/billing\/balance$/, reply: json(200, { balanceAmount: 0.42 }) },
      { method: 'POST', match: /\/v2\//, reply: json(422, { detail: 'validation failed' }) },
      { method: 'POST', match: /\/graphql$/, reply: json(200, { data: { myself: { email: 'owner@example.com' } } }) },
    ]);
    const result = await runpodAdapter.check(account);
    expect(result.problem).toMatchObject({ code: 'PROVIDER_BALANCE_LOW', href: expect.stringContaining('billing') });
  });

  test('under five dollars it warns that RunPod will not make a data volume yet', async () => {
    fake([
      { method: 'GET', match: /\/v2\/billing\/balance$/, reply: json(200, { balanceAmount: 4.36 }) },
      { method: 'POST', match: /\/v2\//, reply: json(422, { detail: 'validation failed' }) },
      { method: 'POST', match: /\/graphql$/, reply: json(200, { data: { myself: { email: 'owner@example.com' } } }) },
    ]);
    const result = await runpodAdapter.check(account);
    expect(result.problem).toMatchObject({ code: 'PROVIDER_BALANCE_LOW', message: expect.stringContaining('at least $5'), action: expect.stringContaining('keep working') });
  });

  test('from five dollars there is no warning', async () => {
    fake([
      { method: 'GET', match: /\/v2\/billing\/balance$/, reply: json(200, { balanceAmount: 5.2 }) },
      { method: 'POST', match: /\/v2\//, reply: json(422, { detail: 'validation failed' }) },
      { method: 'POST', match: /\/graphql$/, reply: json(200, { data: { myself: { email: 'owner@example.com' } } }) },
    ]);
    expect((await runpodAdapter.check(account)).problem).toBeUndefined();
  });
});

describe('RunPod refusals', () => {
  const answer = (status: number, body: unknown) => ({ status, headers: new Headers(), text: JSON.stringify(body), json: body });
  test.each([
    [402, { detail: 'Insufficient balance to deploy this pod' }, 'PROVIDER_BALANCE_LOW'],
    [400, { detail: 'You must have at least $5 in your account to create a network volume' }, 'PROVIDER_BALANCE_LOW'],
    [400, { detail: 'There are no instances currently available for this configuration' }, 'PROVIDER_NO_CAPACITY'],
    [400, { detail: 'There are no longer any instances available with the requested specifications. Please refresh and try again.' }, 'PROVIDER_NO_CAPACITY'],
    [429, { detail: 'Too many requests' }, 'PROVIDER_QUOTA'],
    [409, { detail: 'Pod limit reached for your account tier' }, 'PROVIDER_QUOTA'],
    [500, { detail: 'internal error' }, 'PROVIDER_UNAVAILABLE'],
    [422, { detail: 'image is required' }, 'PROVIDER_REFUSED'],
  ])('HTTP %i becomes %s and keeps RunPod\'s words', (status, body, code) => {
    const problem = runpodProblem(answer(status, body), 'make a machine').problem;
    expect(problem.code).toBe(code);
    expect(problem.detail).toContain(body.detail);
  });
});

describe('RunPod sizes', () => {
  test('memory decides the CPU flavor, and vCPUs are a power of two', () => {
    expect(runpodCpuChoices({ cpus: 2, memoryGb: 4, diskGb: 20 })[0]).toMatchObject({ flavor: { id: 'cpu3c' }, vcpuCount: 2, disk: 20 });
    expect(runpodCpuChoices({ cpus: 2, memoryGb: 8, diskGb: 20 })[0]).toMatchObject({ flavor: { id: 'cpu3g' }, vcpuCount: 2 });
    expect(runpodCpuChoices({ cpus: 3, memoryGb: 16, diskGb: 40 })[0]).toMatchObject({ flavor: { id: 'cpu3g' }, vcpuCount: 4, disk: 40 });
    expect(runpodCpuChoices({ cpus: 2, memoryGb: 4, diskGb: 20 })[1].flavor.id).toBe('cpu5c');
  });

  test('the presets show RunPod\'s machine types and costs', () => {
    const [small] = runpodAdapter.sizes();
    expect(small).toMatchObject({ id: 'small', providerType: 'cpu3c × 2 vCPU', cost: { perHourUsd: 0.06, sleepingPerMonthUsd: 0.9 } });
  });
});

describe('making a RunPod machine', () => {
  test('secret first, then the pod, then a data volume in the pod\'s data center', async () => {
    const calls = fake([
      { method: 'POST', match: /\/v2\/account\/secrets$/, reply: json(201, { id: 'sec_1', name: 'flujo_fleet_abcde12345_seal' }) },
      { method: 'POST', match: /\/graphql$/, reply: json(200, { data: { dataCenters: [{ id: 'EU-RO-1', storageSupport: true, listed: true }, { id: 'US-X', storageSupport: false }] } }) },
      { method: 'POST', match: /\/v2\/pods$/, reply: json(400, { detail: 'There are no instances currently available' }), times: 1 },
      { method: 'POST', match: /\/v2\/pods$/, reply: json(201, { ...POD, status: 'PROVISIONING' }) },
      { method: 'GET', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, POD) },
      { method: 'POST', match: /\/v2\/network-volumes$/, reply: json(201, { id: 'vol_9', name: 'flujo-fleet-abcde12345', size: 10, dataCenterId: 'EU-RO-1' }) },
      { method: 'PATCH', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, POD) },
    ]);
    const { journal, entries } = recordingJournal();
    const made = await runpodAdapter.create(account, {
      machineKey: 'abcde12345', name: 'Studio', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle', idleMinutes: 30,
      image: 'ghcr.io/mario-andreschak/flujo:3.50.3', env: { FLUJO_FLEET_JOIN: 'JOINCODE' }, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' },
    }, { journal });
    expect(made.address).toBe('https://h7x2k9pod-4200.proxy.runpod.net');
    expect(made.ref.resources).toMatchObject({ pod: 'h7x2k9pod', volume: 'vol_9', dataCenter: 'EU-RO-1', 'secret:FLUJO_FLEET_SEAL_SECRET': 'sec_1' });
    expect(entries).toEqual([
      'before create-secret:flujo_fleet_abcde12345_seal', 'after create-secret:flujo_fleet_abcde12345_seal',
      'before create-pod:cpu3c', 'after create-pod:cpu3c', 'before create-pod:cpu5c', 'after create-pod:cpu5c',
      'before create-volume', 'after create-volume', 'before mount-volume', 'after mount-volume',
    ]);
    const podBody = calls.filter((call) => call.method === 'POST' && call.url.endsWith('/v2/pods'))[1].body as Record<string, unknown>;
    expect(podBody).toMatchObject({
      name: 'flujo-studio-abcde12345', image: 'ghcr.io/mario-andreschak/flujo:3.50.3', cpu: { id: 'cpu5c', vcpuCount: 2 }, ports: ['4200/http'],
      dataCenterIds: ['EU-RO-1'],
      env: {
        FLUJO_FLEET_JOIN: 'JOINCODE', FLUJO_FLEET_KIND: 'runpod', FLUJO_DATA_DIR: '/workspace/flujo',
        FLUJO_FLEET_SEAL_SECRET: '{{ RUNPOD_SECRET_flujo_fleet_abcde12345_seal }}',
      },
      stopAt: expect.any(String),
    });
    expect(JSON.stringify(podBody)).not.toContain('seal-secret-value');
    const createCalls = calls.filter((call) => call.url.endsWith('/v2/pods') && call.method === 'POST');
    expect(createCalls.every((call) => call.headers['idempotency-key']?.startsWith('flujo-fleet-abcde12345-'))).toBe(true);
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ mounts: { network: [{ volumeId: 'vol_9', path: '/workspace' }] } });
  });

  test('a GPU machine keeps its data on its own disk: no volume to make, no data center to wait for', async () => {
    const calls = fake([
      { method: 'POST', match: /\/v2\/account\/secrets$/, reply: json(201, { id: 'sec_1', name: 'flujo_fleet_abcde12345_seal' }) },
      { method: 'POST', match: /\/v2\/pods$/, reply: json(201, { ...POD, status: 'PROVISIONING', dataCenterId: null }) },
      { method: 'GET', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, { ...POD, dataCenterId: 'CA-MTL-1' }) },
    ]);
    const { journal, entries } = recordingJournal();
    const made = await runpodAdapter.create(account, {
      machineKey: 'abcde12345', name: 'Studio', size: { cpus: 4, memoryGb: 16, diskGb: 40, gpu: 'NVIDIA RTX A4000' }, power: 'sleep-when-idle', idleMinutes: 30,
      image: 'ghcr.io/mario-andreschak/flujo:3.50.3', env: { FLUJO_FLEET_JOIN: 'joincode' }, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' },
    }, { journal });
    expect(made.ref.resources).toMatchObject({ pod: 'h7x2k9pod', storage: 'machine-disk', dataCenter: 'CA-MTL-1', machineKey: 'abcde12345' });
    expect(made.ref.resources.volume).toBeUndefined();
    expect(entries).toEqual([
      'before create-secret:flujo_fleet_abcde12345_seal', 'after create-secret:flujo_fleet_abcde12345_seal', 'before create-pod:disk', 'after create-pod:disk',
    ]);
    const podBody = calls.find((call) => call.method === 'POST' && call.url.endsWith('/v2/pods'))?.body as Record<string, unknown>;
    expect(podBody).toMatchObject({ gpu: { id: 'NVIDIA RTX A4000', count: 1 }, mounts: { persistent: { size: 10, path: '/workspace' } }, env: { FLUJO_DATA_DIR: '/workspace/flujo' } });
    expect(podBody).not.toHaveProperty('dataCenterIds');
    expect(calls.some((call) => call.url.includes('network-volumes') || call.url.endsWith('/graphql'))).toBe(false);
    expect(runpodAdapter.costHint({ size: { cpus: 4, memoryGb: 16, diskGb: 40, gpu: 'NVIDIA RTX A4000' }, power: 'sleep-when-idle' }))
      .toMatchObject({ sleepingPerMonthUsd: 2, note: expect.stringContaining('double') });
  });

  test('when RunPod has no RTX 2000 Ada free, it asks for the similar cards in order and the machine shows the one it got', async () => {
    const noneFree = json(400, { title: 'Bad Request', status: 400, detail: 'There are no longer any instances available with the requested specifications. Please refresh and try again.' });
    const calls = fake([
      { method: 'POST', match: /\/v2\/account\/secrets$/, reply: json(201, { id: 'sec_1', name: 'flujo_fleet_abcde12345_seal' }) },
      { method: 'POST', match: /\/v2\/pods$/, reply: noneFree, times: 1 },
      { method: 'POST', match: /\/v2\/pods$/, reply: json(201, { ...POD, status: 'PROVISIONING', dataCenterId: null }) },
      { method: 'GET', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, { ...POD, dataCenterId: 'EU-RO-1' }) },
    ]);
    const { journal, entries } = recordingJournal();
    const progress: string[] = [];
    const made = await runpodAdapter.create(account, {
      machineKey: 'abcde12345', name: 'Studio', size: { cpus: 2, memoryGb: 8, diskGb: 20, gpu: RUNPOD_GPU }, power: 'sleep-when-idle', idleMinutes: 30,
      image: 'ghcr.io/mario-andreschak/flujo:3.51.0', env: {}, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' },
    }, { journal: { ...journal, progress: (line: string) => { progress.push(line); } } });
    const asked = calls.filter((call) => call.method === 'POST' && call.url.endsWith('/v2/pods'));
    expect(asked.map((call) => (call.body as { gpu: { id: string } }).gpu.id)).toEqual([RUNPOD_GPU, 'NVIDIA RTX A4000']);
    expect(new Set(asked.map((call) => call.headers['idempotency-key'])).size).toBe(2);
    expect(made.ref.size.gpu).toBe('NVIDIA RTX A4000');
    expect(entries).toEqual([
      'before create-secret:flujo_fleet_abcde12345_seal', 'after create-secret:flujo_fleet_abcde12345_seal',
      'before create-pod:disk', 'after create-pod:disk', 'before create-pod:disk:NVIDIA RTX A4000', 'after create-pod:disk:NVIDIA RTX A4000',
    ]);
    expect(progress).toContain('RunPod has no RTX 2000 Ada free right now; asking for the RTX A4000 instead.');
  });

  test('when none of the similar cards is free, it says so after asking for each once', async () => {
    const calls = fake([
      { method: 'POST', match: /\/v2\/account\/secrets$/, reply: json(201, { id: 'sec_1', name: 'flujo_fleet_abcde12345_seal' }) },
      { method: 'POST', match: /\/v2\/pods$/, reply: json(400, { detail: 'There are no longer any instances available with the requested specifications.' }) },
    ]);
    const error = await runpodAdapter.create(account, {
      machineKey: 'abcde12345', name: 'Studio', size: { cpus: 2, memoryGb: 8, diskGb: 20, gpu: RUNPOD_GPU }, power: 'sleep-when-idle', idleMinutes: 30,
      image: 'img', env: {}, secrets: {},
    }).catch((caught: unknown) => caught);
    expect(isFleetError(error) && error.problem.code).toBe('PROVIDER_NO_CAPACITY');
    expect(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/v2/pods')).map((call) => (call.body as { gpu: { id: string } }).gpu.id))
      .toEqual(runpodGpuChoices(RUNPOD_GPU));
    expect(runpodGpuChoices(RUNPOD_GPU)).toEqual([RUNPOD_GPU, 'NVIDIA RTX A4000', 'NVIDIA RTX 4000 Ada Generation']);
    expect(runpodGpuChoices('NVIDIA H100 80GB HBM3')).toEqual(['NVIDIA H100 80GB HBM3']);
  });

  test('a refusal that is not about free machines stops at the first card', async () => {
    const calls = fake([
      { method: 'POST', match: /\/v2\/account\/secrets$/, reply: json(201, { id: 'sec_1', name: 'flujo_fleet_abcde12345_seal' }) },
      { method: 'POST', match: /\/v2\/pods$/, reply: json(402, { title: 'Payment Required', detail: 'Your balance is too low to deploy this pod.' }) },
    ]);
    const error = await runpodAdapter.create(account, {
      machineKey: 'abcde12345', name: 'Studio', size: { cpus: 2, memoryGb: 8, diskGb: 20, gpu: RUNPOD_GPU }, power: 'sleep-when-idle', idleMinutes: 30,
      image: 'img', env: {}, secrets: {},
    }).catch((caught: unknown) => caught);
    expect(isFleetError(error) && error.problem.code).toBe('PROVIDER_BALANCE_LOW');
    expect(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/v2/pods'))).toHaveLength(1);
  });

  test('a machine without a GPU keeps its data on a network volume, because RunPod gives it no disk of its own', () => {
    expect(runpodStorage({ cpus: 2, memoryGb: 4, diskGb: 20 })).toBe('network-volume');
    expect(runpodStorage({ cpus: 2, memoryGb: 4, diskGb: 20, gpu: 'NVIDIA RTX A4000' })).toBe('machine-disk');
    expect(runpodStorage({ cpus: 2, memoryGb: 4, diskGb: 20, gpu: 'NVIDIA RTX A4000' }, 'network-volume')).toBe('network-volume');
    let refused: unknown;
    try { runpodStorage({ cpus: 2, memoryGb: 4, diskGb: 20 }, 'machine-disk'); } catch (error) { refused = error; }
    expect(isFleetError(refused) && refused.problem).toMatchObject({ code: 'INVALID_REQUEST', action: expect.stringContaining('network volume') });
    expect(runpodAdapter.costHint({ size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle' })).toMatchObject({ sleepingPerMonthUsd: 0.9 });
  });

  test('too little balance stops before anything is billed and says where to top up', async () => {
    fake([
      { method: 'POST', match: /\/v2\/account\/secrets$/, reply: json(201, { id: 'sec_1' }) },
      { method: 'POST', match: /\/graphql$/, reply: json(200, { data: { dataCenters: [] } }) },
      { method: 'POST', match: /\/v2\/pods$/, reply: json(402, { title: 'Payment Required', detail: 'Your balance is too low to deploy this pod.' }) },
    ]);
    const error = await runpodAdapter.create(account, {
      machineKey: 'abcde12345', name: 'Studio', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'always-on', idleMinutes: 30,
      image: 'img', env: {}, secrets: {},
    }).catch((caught: unknown) => caught);
    expect(isFleetError(error) && error.problem).toMatchObject({ code: 'PROVIDER_BALANCE_LOW', detail: expect.stringContaining('balance is too low') });
  });
});

describe('a RunPod machine\'s life', () => {
  test('status, sleep, wake and the stop time follow RunPod\'s pod', async () => {
    const calls = fake([
      { method: 'GET', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, { ...POD, status: 'EXITED' }), times: 1 },
      { method: 'POST', match: /\/action$/, reply: json(200, POD) },
      { method: 'PATCH', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, POD) },
    ]);
    expect(await runpodAdapter.status(account, ref)).toMatchObject({ state: 'sleeping', cost: { perHourUsd: 0.06 } });
    await runpodAdapter.sleep(account, ref);
    const woke = await runpodAdapter.wake(account, ref, { image: ref.image, env: {}, secrets: {} });
    expect(woke.address).toBe(ref.url);
    await runpodAdapter.keepAlive?.(account, ref, Date.parse('2026-12-20T12:00:00.000Z'));
    const actions = calls.filter((call) => call.url.endsWith('/action')).map((call) => (call.body as { action: string }).action);
    expect(actions).toEqual(['stop', 'start']);
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ stopAt: '2026-12-20T12:00:00.000Z' });
  });

  test('update sets the pod\'s image and restarts a running pod; a stopped one is started', async () => {
    const next = 'ghcr.io/mario-andreschak/flujo:3.50.4@sha256:def';
    const calls = fake([
      { method: 'PATCH', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, POD) },
      { method: 'GET', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, POD), times: 1 },
      { method: 'GET', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, { ...POD, status: 'EXITED' }) },
      { method: 'POST', match: /\/action$/, reply: json(200, POD) },
    ]);
    const { journal, entries } = recordingJournal();
    const running = await runpodAdapter.update?.(account, ref, { image: next, env: {}, secrets: {} }, { journal });
    expect(running).toEqual({ ref: { ...ref, image: next }, address: ref.url });
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ image: next });
    expect(entries).toEqual(['before set-image', 'after set-image', 'before restart-pod', 'after restart-pod']);
    await runpodAdapter.update?.(account, ref, { image: next, env: {}, secrets: {} });
    expect(calls.filter((call) => call.url.endsWith('/action')).map((call) => (call.body as { action: string }).action)).toEqual(['restart', 'start']);
  });

  test('update of a pod RunPod no longer has says so', async () => {
    fake([
      { method: 'PATCH', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, POD) },
      { method: 'GET', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(404, { detail: 'pod not found' }) },
    ]);
    const error = await runpodAdapter.update?.(account, ref, { image: 'img', env: {}, secrets: {} }).catch((caught: unknown) => caught);
    expect(isFleetError(error) && error.problem.code).toBe('MACHINE_NOT_FOUND');
  });

  test('removing deletes the pod, waits out RunPod\'s five-minute volume rule, and deletes the secret', async () => {
    const calls = fake([
      { method: 'DELETE', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(204, undefined) },
      { method: 'GET', match: /\/v2\/pods$/, reply: json(200, { pods: [] }) },
      { method: 'GET', match: /\/v2\/network-volumes$/, reply: json(200, { networkVolumes: [{ id: 'vol_9', name: 'flujo-fleet-abcde12345' }] }) },
      { method: 'DELETE', match: /\/v2\/network-volumes\/vol_9$/, reply: json(409, { detail: 'network volume cannot be deleted within 5 minutes of creation' }, { 'retry-after': '0.001' }), times: 1 },
      { method: 'DELETE', match: /\/v2\/network-volumes\/vol_9$/, reply: json(204, undefined) },
      { method: 'GET', match: /\/v2\/account\/secrets\?name=/, reply: json(200, { secrets: [{ id: 'sec_1', name: 'flujo_fleet_abcde12345_seal' }] }) },
      { method: 'DELETE', match: /\/v2\/account\/secrets\/sec_1$/, reply: json(204, undefined) },
    ]);
    await runpodAdapter.remove(account, ref);
    expect(calls.filter((call) => call.method === 'DELETE').map((call) => new URL(call.url).pathname)).toEqual([
      '/v2/pods/h7x2k9pod', '/v2/network-volumes/vol_9', '/v2/network-volumes/vol_9', '/v2/account/secrets/sec_1',
    ]);
  });

  test('a machine on its own disk whose computer is full says so plainly when woken, and cannot change size', async () => {
    const diskRef: FleetProviderMachineRef = { ...ref, size: { ...ref.size, gpu: 'NVIDIA RTX A4000' }, resources: { pod: POD.id, storage: 'machine-disk', machineKey: 'abcde12345', name: 'Studio' } };
    fake([
      { method: 'POST', match: /\/v2\/pods\/h7x2k9pod\/action$/, reply: json(409, { detail: 'There are not enough free GPUs on the host machine to start this pod.' }) },
      { method: 'GET', match: /\/v2\/pods\/h7x2k9pod$/, reply: json(200, { ...POD, status: 'EXITED' }) },
    ]);
    const woken = await runpodAdapter.wake(account, diskRef, { image: 'img', env: {}, secrets: {} }).catch((caught: unknown) => caught);
    expect(isFleetError(woken) && woken.problem).toMatchObject({
      code: 'PROVIDER_NO_CAPACITY', message: expect.stringContaining('keeps Studio\'s data has no free GPU'),
      detail: expect.stringContaining('not enough free GPUs'), action: expect.stringContaining('Try again in a while'),
    });
    const resized = await runpodAdapter.resize(account, diskRef, { cpus: 8, memoryGb: 32, diskGb: 40 }, { image: 'img', env: {}, secrets: {} }).catch((caught: unknown) => caught);
    expect(isFleetError(resized) && resized.problem).toMatchObject({ code: 'INVALID_REQUEST', action: expect.stringContaining('Make a new machine') });
  });

  test('the machine\'s output comes from RunPod\'s log stream', async () => {
    const stream = 'data: {"source":"container","line":"FLUJO is ready on 4200","ts":"2026-12-20T00:00:01Z"}\n\n'
      + 'data: {"source":"container","line":"fleet: waiting for the join","ts":"2026-12-20T00:00:02Z"}\n\n';
    fake([{ method: 'GET', match: /\/logs\?/, reply: new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }) }]);
    expect(await runpodAdapter.logs(account, ref, 10)).toEqual(['FLUJO is ready on 4200', 'fleet: waiting for the join']);
  });
});

test('an account has a machine as long as the pod or its data volume is there', async () => {
  const has = (pods: unknown[], networkVolumes: unknown[]) => {
    restore?.();
    fake([
      { method: 'GET', match: /\/v2\/pods\/[^/]+$/, reply: json(404, { title: 'Not Found' }) },
      { method: 'GET', match: /\/v2\/pods$/, reply: json(200, { pods }) },
      { method: 'GET', match: /\/v2\/network-volumes$/, reply: json(200, { networkVolumes }) },
    ]);
    return runpodAdapter.holds?.(account, 'abcde12345', { pod: 'old-pod' });
  };
  expect(await has([POD], [])).toBe(true);
  expect(await has([], [{ id: 'vol_9', name: 'flujo-fleet-abcde12345' }])).toBe(true);
  expect(await has([{ ...POD, name: 'flujo-studio-zzzzz99999' }], [{ id: 'vol_1', name: 'flujo-fleet-zzzzz99999' }])).toBe(false);
});
