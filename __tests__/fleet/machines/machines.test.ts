import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FleetCopyRequest, FleetEvent, FleetLinkRecord, FleetProviderMachineRef, SignedFleetMachineCard } from '@/shared/types/fleet';

const mockLinks = new Map<string, FleetLinkRecord>();
const mockAdapter = {
  provider: 'runpod' as const,
  bootTimeoutMs: 60_000,
  check: jest.fn(),
  sizes: () => [],
  costHint: () => ({ perHourUsd: 0.06, sleepingPerMonthUsd: 0.7 }),
  create: jest.fn(),
  status: jest.fn(),
  wake: jest.fn(),
  sleep: jest.fn(),
  restart: jest.fn(),
  resize: jest.fn(),
  remove: jest.fn(),
  logs: jest.fn(async () => ['booting', 'out of memory']),
  find: jest.fn(),
  cleanup: jest.fn(),
  setPower: jest.fn(),
};
const mockLinkWithInvite = jest.fn();
const mockCopyToMachine = jest.fn();

jest.mock('@/backend/services/fleet/providers', () => ({
  adapterFor: () => mockAdapter,
  allSizes: () => ({ docker: [], modal: [], runpod: [], fly: [] }),
}));
jest.mock('@/backend/services/fleet/providers/image', () => ({ officialImage: async () => 'ghcr.io/mario-andreschak/flujo:3.50.3@sha256:abc' }));
jest.mock('@/backend/services/fleet/accounts', () => ({
  openAccount: async (accountId: string) => ({ accountId, provider: 'runpod', secret: { apiKey: 'k' } }),
}));
jest.mock('@/backend/services/fleet/copy', () => ({ copyToMachine: (...args: unknown[]) => mockCopyToMachine(...args) }));
jest.mock('@/backend/services/fleet/links', () => ({
  listLinks: async () => [...mockLinks.values()],
  getLink: async (machineId: string) => mockLinks.get(machineId) ?? null,
  linkWithInvite: (...args: unknown[]) => mockLinkWithInvite(...args),
  updateLink: async (machineId: string, change: (link: FleetLinkRecord) => FleetLinkRecord) => {
    const link = mockLinks.get(machineId);
    if (!link) throw new Error('not linked');
    const next = change(link);
    mockLinks.set(machineId, next);
    return next;
  },
  unlink: async (machineId: string) => { mockLinks.delete(machineId); },
}));

import {
  createCloudMachine, describeManaged, ensureAwake, listCreations, machineAction, powerEntry, resumeCreations,
} from '@/backend/services/fleet/machines';
import { subscribeFleetEvents } from '@/backend/services/fleet/events';
import { FleetError } from '@/backend/services/fleet/errors';
import { forgetLoadedIdentity, getThisMachine } from '@/backend/services/fleet/identity';
import { openFleetSecret, sealFleetSecret } from '@/backend/services/fleet/sealing';

let dataDir: string;
let cardServer: http.Server;
let address: string;
/** The new machine: a real FLUJO identity whose signed card the card server answers with. */
let cloudCard: SignedFleetMachineCard;
let cloudId: string;
let cloudDir: string;
const saved = { ...process.env };

beforeAll(async () => {
  cloudDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-machines-cloud-'));
  process.env.FLUJO_DATA_DIR = cloudDir;
  process.env.FLUJO_FLEET_SEAL_SECRET = 'test-seal-secret-with-more-than-32-characters';
  cloudCard = await getThisMachine();
  cloudId = cloudCard.card.machineId;
  forgetLoadedIdentity();
  cardServer = http.createServer((request, response) => {
    if (request.url === '/api/fleet/protocol/card') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(cloudCard));
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => { cardServer.listen(0, '127.0.0.1', resolve); });
  address = `http://127.0.0.1:${(cardServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => { cardServer.close(() => resolve()); });
  await fs.rm(cloudDir, { recursive: true, force: true });
});

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-machines-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  process.env.FLUJO_FLEET_SEAL_SECRET = 'test-seal-secret-with-more-than-32-characters';
  for (const mock of Object.values(mockAdapter)) if (typeof mock === 'function' && 'mockReset' in mock) mock.mockReset();
  mockAdapter.bootTimeoutMs = 60_000;
  mockAdapter.logs.mockResolvedValue(['booting', 'out of memory']);
  mockLinkWithInvite.mockReset().mockImplementation(async (request: { invite: string; name: string; managed: FleetProviderMachineRef }) => {
    const decoded = JSON.parse(Buffer.from(request.invite.replace('flujo-fleet:1:', ''), 'base64url').toString('utf8')) as { address: string; machineId: string };
    const link: FleetLinkRecord = {
      machineId: decoded.machineId,
      card: { protocol: 1, machineId: decoded.machineId, publicKey: 'pk', name: request.name, kind: 'runpod', flujoVersion: '3.50.3', platform: 'linux', addresses: [decoded.address], issuedAt: 'x' },
      scopesGranted: [], scopesHeld: [], pairedAt: 'x', managed: request.managed,
    };
    mockLinks.set(link.machineId, link);
    return link;
  });
  mockLinks.clear();
  mockCopyToMachine.mockReset();
});

afterEach(async () => {
  process.env = { ...saved };
  await fs.rm(dataDir, { recursive: true, force: true });
});

function refFor(machineKey: string, url = address): FleetProviderMachineRef {
  return {
    provider: 'runpod', accountId: 'acct_1', providerMachineId: 'pod-1', resources: { pod: 'pod-1', volume: 'vol-1', machineKey },
    size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle', idleMinutes: 30, url, image: 'img', createdAt: 'x',
  };
}

const request = { provider: 'runpod' as const, accountId: 'acct_1', name: 'Night shift', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'sleep-when-idle' as const };

/** Resolves when the creation reaches a final state; every fleet event of the run is kept. */
function settled(creationId: string): Promise<FleetEvent[]> {
  const seen: FleetEvent[] = [];
  return new Promise((resolve) => {
    const check = async () => {
      const record = (await listCreations()).find((value) => value.creationId === creationId);
      if (record && record.state !== 'running' && record.state !== 'cleaning-up') { stop(); resolve(seen); }
    };
    const stop = subscribeFleetEvents((event) => { if (event.creationId === creationId) { seen.push(event); void check(); } });
    void check();
  });
}

test('a machine is made, waited for, linked with its own join code, and its sealing secret is kept', async () => {
  mockAdapter.create.mockImplementation(async (_account: unknown, spec: { machineKey: string }, options: { journal: { before: (key: string) => Promise<void>; after: (key: string, made?: Record<string, string>) => Promise<void> } }) => {
    const journalBefore = JSON.parse(await fs.readFile(path.join(dataDir, 'fleet', 'machines-journal.json'), 'utf8'));
    expect(journalBefore.creations[0]).toMatchObject({ state: 'running', step: 'create' });
    await options.journal.before('create-pod');
    const onDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'fleet', 'machines-journal.json'), 'utf8'));
    expect(onDisk.creations[0].calls).toEqual([{ key: 'create-pod', state: 'pending', at: expect.any(String) }]);
    await options.journal.after('create-pod', { pod: 'pod-1' });
    return { ref: refFor(spec.machineKey), address };
  });
  const { creationId } = await createCloudMachine(request);
  const events = await settled(creationId);
  const [creation] = await listCreations();
  expect(creation).toMatchObject({ creationId, state: 'done', step: 'done', machineId: cloudId, address });
  expect(events.filter((event) => event.kind === 'machine.step').map((event) => event.step)).toEqual(['create', 'boot', 'link', 'done']);

  const spec = mockAdapter.create.mock.calls[0][1] as { env: Record<string, string>; secrets: Record<string, string>; image: string };
  expect(spec.image).toBe('ghcr.io/mario-andreschak/flujo:3.50.3@sha256:abc');
  expect(spec.env.FLUJO_FLEET_JOIN).toMatch(/^[a-z2-7]{26}$/);
  expect(Date.parse(spec.env.FLUJO_FLEET_JOIN_EXPIRES_AT) - Date.now()).toBeGreaterThan(25 * 60_000);
  expect(spec.secrets.FLUJO_FLEET_SEAL_SECRET.length).toBeGreaterThanOrEqual(32);
  const linkRequest = mockLinkWithInvite.mock.calls[0][0] as { invite: string; name: string; managed: FleetProviderMachineRef };
  expect(JSON.parse(Buffer.from(linkRequest.invite.slice('flujo-fleet:1:'.length), 'base64url').toString('utf8')))
    .toEqual({ address, machineId: cloudId, code: spec.env.FLUJO_FLEET_JOIN });
  expect(linkRequest).toMatchObject({ name: 'Night shift', managed: { provider: 'runpod', providerMachineId: 'pod-1', url: address } });

  const journal = JSON.parse(await fs.readFile(path.join(dataDir, 'fleet', 'machines-journal.json'), 'utf8'));
  const text = JSON.stringify(journal);
  expect(text).not.toContain(spec.env.FLUJO_FLEET_JOIN);
  expect(text).not.toContain(spec.secrets.FLUJO_FLEET_SEAL_SECRET);
  expect(await openFleetSecret(journal.machines[0].sealedSeal)).toBe(spec.secrets.FLUJO_FLEET_SEAL_SECRET);
});

test('a refusal while making removes what was made and keeps the provider\'s words', async () => {
  mockAdapter.create.mockImplementation(async (_account: unknown, _spec: unknown, options: { journal: { before: (key: string) => Promise<void>; after: (key: string, made?: Record<string, string>) => Promise<void> } }) => {
    await options.journal.before('create-secret');
    await options.journal.after('create-secret', { 'secret:FLUJO_FLEET_SEAL_SECRET': 'sec_1' });
    throw FleetError.of('PROVIDER_NO_CAPACITY', 'RunPod has no free machine of this kind right now.', { detail: 'There are no instances currently available (HTTP 400)' });
  });
  const { creationId } = await createCloudMachine(request);
  await settled(creationId);
  const [creation] = await listCreations();
  expect(creation).toMatchObject({ state: 'cleaned-up', problem: { code: 'PROVIDER_NO_CAPACITY', detail: expect.stringContaining('no instances') } });
  expect(mockAdapter.cleanup).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/^[a-z2-7]{10}$/), { 'secret:FLUJO_FLEET_SEAL_SECRET': 'sec_1' }, expect.anything());
  expect(mockLinkWithInvite).not.toHaveBeenCalled();
});

test('a machine that never answers fails with its last output, is removed, and the parts left are named when removal fails', async () => {
  mockAdapter.bootTimeoutMs = 1;
  mockAdapter.create.mockResolvedValue({ ref: refFor('k'), address: 'http://127.0.0.1:9' });
  mockAdapter.cleanup.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'api.runpod.io did not answer.'));
  const { creationId } = await createCloudMachine(request);
  await settled(creationId);
  const [creation] = await listCreations();
  expect(creation.state).toBe('failed');
  expect(creation.problem).toMatchObject({
    code: 'MACHINE_BOOT_FAILED', detail: expect.stringContaining('out of memory'), action: expect.stringContaining('pod: pod-1'),
  });
});

test('the chosen items are copied after linking, with copy.ts\'s own request shape', async () => {
  mockAdapter.create.mockImplementation(async (_account: unknown, spec: { machineKey: string }) => ({ ref: refFor(spec.machineKey), address }));
  mockCopyToMachine.mockResolvedValue({ results: [{ item: { kind: 'model', id: 'gpt' }, ok: true, name: 'GPT' }] });
  const copy: FleetCopyRequest = { items: [{ kind: 'model', id: 'gpt' }], withSecrets: true };
  const { creationId } = await createCloudMachine({ ...request, copy });
  const events = await settled(creationId);
  const [creation] = await listCreations();
  expect(creation).toMatchObject({ state: 'done', machineId: cloudId });
  expect(creation.problem).toBeUndefined();
  expect(mockCopyToMachine).toHaveBeenCalledWith(cloudId, copy);
  expect(events.filter((event) => event.kind === 'machine.step').map((event) => event.step)).toEqual(['create', 'boot', 'link', 'copy', 'done']);
});

test('items that were not copied are reported, and the machine is still ready', async () => {
  mockAdapter.create.mockImplementation(async (_account: unknown, spec: { machineKey: string }) => ({ ref: refFor(spec.machineKey), address }));
  mockCopyToMachine.mockResolvedValueOnce({
    results: [
      { item: { kind: 'model', id: 'gpt' }, ok: true },
      { item: { kind: 'mcp-server', id: 'github' }, ok: false, problem: { code: 'COPY_PARTIAL', message: 'Install npx there.', at: 'x' } },
    ],
  });
  const { creationId } = await createCloudMachine({ ...request, copy: { items: [{ kind: 'model', id: 'gpt' }, { kind: 'mcp-server', id: 'github' }], withSecrets: false } });
  await settled(creationId);
  const [creation] = await listCreations();
  expect(creation).toMatchObject({
    state: 'done', machineId: cloudId, problem: { code: 'COPY_PARTIAL', message: '1 of 2 items were not copied.', detail: expect.stringContaining('Install npx there.') },
  });
  mockCopyToMachine.mockRejectedValueOnce(FleetError.of('PEER_UNREACHABLE', 'Night shift cannot be reached right now.'));
  const second = await createCloudMachine({ ...request, copy: { items: [{ kind: 'model', id: 'gpt' }], withSecrets: false } });
  await settled(second.creationId);
  const failed = (await listCreations()).find((value) => value.creationId === second.creationId);
  expect(failed).toMatchObject({ state: 'done', problem: { code: 'COPY_PARTIAL', detail: expect.stringContaining('cannot be reached') } });
});

test('a machine whose card is not signed by its own key is not taken for the new machine', async () => {
  const fake = http.createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ card: { ...cloudCard.card, name: 'Someone else' }, signature: cloudCard.signature }));
  });
  await new Promise<void>((resolve) => { fake.listen(0, '127.0.0.1', resolve); });
  try {
    const fakeAddress = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    mockAdapter.bootTimeoutMs = 2_500;
    mockAdapter.create.mockResolvedValue({ ref: refFor('k', fakeAddress), address: fakeAddress });
    const { creationId } = await createCloudMachine(request);
    await settled(creationId);
    const [creation] = await listCreations();
    expect(creation.problem).toMatchObject({ code: 'MACHINE_BOOT_FAILED', detail: expect.stringContaining('not a machine card signed by its own key') });
    expect(mockLinkWithInvite).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>((resolve) => { fake.close(() => resolve()); });
  }
}, 30_000);

test('requests are checked before anything is made', async () => {
  await expect(createCloudMachine({ ...request, name: '' })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
  await expect(createCloudMachine({ ...request, size: { cpus: 2, memoryGb: 0, diskGb: 20 } })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
  await expect(createCloudMachine({ ...request, provider: 'fly' })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST', message: expect.stringContaining('belongs to RunPod') } });
  await expect(createCloudMachine({ ...request, storage: 'floppy' as never })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
  expect(mockAdapter.create).not.toHaveBeenCalled();
});

test('the chosen storage reaches the provider', async () => {
  mockAdapter.create.mockImplementation(async (_account: unknown, spec: { machineKey: string }) => ({ ref: refFor(spec.machineKey), address }));
  const { creationId } = await createCloudMachine({ ...request, storage: 'network-volume' });
  await settled(creationId);
  expect(mockAdapter.create.mock.calls[0][1]).toMatchObject({ storage: 'network-volume' });
});

describe('after FLUJO restarts', () => {
  async function writeJournal(record: Record<string, unknown>): Promise<void> {
    await fs.mkdir(path.join(dataDir, 'fleet'), { recursive: true });
    const base = {
      creationId: 'create_r1', machineKey: 'rkey123456', provider: 'runpod', accountId: 'acct_1', name: 'Night shift', size: request.size,
      power: 'sleep-when-idle', idleMinutes: 30, state: 'running', step: 'create',
      sealedJoin: await sealFleetSecret('joinjoinjoinjoinjoinjoin22'), joinExpiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
      sealedSeal: await sealFleetSecret('s'.repeat(43)), resources: {}, calls: [], startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    await fs.writeFile(path.join(dataDir, 'fleet', 'machines-journal.json'), JSON.stringify({ version: 1, creations: [{ ...base, ...record }], machines: [] }), 'utf8');
  }

  test('a provider call with an unknown outcome is never repeated: what exists is removed', async () => {
    await writeJournal({ calls: [{ key: 'create-pod', state: 'pending', at: 'x' }], resources: { 'secret:FLUJO_FLEET_SEAL_SECRET': 'sec_1' } });
    await resumeCreations();
    const [creation] = await listCreations();
    expect(mockAdapter.create).not.toHaveBeenCalled();
    expect(mockAdapter.cleanup).toHaveBeenCalledWith(expect.anything(), 'rkey123456', { 'secret:FLUJO_FLEET_SEAL_SECRET': 'sec_1' }, expect.anything());
    expect(creation).toMatchObject({ state: 'cleaned-up', problem: { message: expect.stringContaining('closed while the machine was being made') } });
  });

  test('a finished machine the provider still has is linked with the still-valid join code', async () => {
    await writeJournal({ step: 'boot', ref: refFor('rkey123456'), address, calls: [{ key: 'create-pod', state: 'done', at: 'x' }] });
    mockAdapter.find.mockResolvedValue({ ref: refFor('rkey123456'), address });
    await resumeCreations();
    await settled('create_r1');
    const [creation] = await listCreations();
    expect(creation).toMatchObject({ state: 'done', machineId: cloudId });
    const invite = (mockLinkWithInvite.mock.calls[0][0] as { invite: string }).invite;
    expect(JSON.parse(Buffer.from(invite.slice('flujo-fleet:1:'.length), 'base64url').toString('utf8')).code).toBe('joinjoinjoinjoinjoinjoin22');
  });

  test('when the join code has run out the machine is removed instead', async () => {
    await writeJournal({ step: 'boot', ref: refFor('rkey123456'), address, joinExpiresAt: new Date(Date.now() + 60_000).toISOString(), calls: [{ key: 'create-pod', state: 'done', at: 'x' }] });
    await resumeCreations();
    expect(mockAdapter.find).not.toHaveBeenCalled();
    expect(mockAdapter.cleanup).toHaveBeenCalled();
    expect((await listCreations())[0].state).toBe('cleaned-up');
  });
});

describe('a machine Fleet made', () => {
  async function linked(machineId: string, ref: FleetProviderMachineRef): Promise<void> {
    mockLinks.set(machineId, {
      machineId,
      card: { protocol: 1, machineId, publicKey: 'pk', name: 'Night shift', kind: 'modal', flujoVersion: '3.50.3', platform: 'linux', addresses: [ref.url ?? ''], issuedAt: 'x' },
      scopesGranted: [], scopesHeld: [], pairedAt: 'x', managed: ref,
    });
    await fs.mkdir(path.join(dataDir, 'fleet'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'fleet', 'machines-journal.json'), JSON.stringify({
      version: 1, creations: [], machines: [{ machineId, machineKey: 'k', sealedSeal: await sealFleetSecret('seal-'.repeat(9)), createdAt: 'x' }],
    }), 'utf8');
  }

  test('waking starts it again with its sealing secret and moves the link to the new address; callers waiting together share one wake', async () => {
    await linked(cloudId, refFor('k', 'https://old.modal.host'));
    Object.assign(powerEntry(cloudId), { state: 'sleeping', stateAt: 0 });
    mockAdapter.status.mockResolvedValue({ state: 'sleeping' });
    mockAdapter.wake.mockImplementation(async (_account: unknown, ref: FleetProviderMachineRef) => ({ ref: { ...ref, providerMachineId: 'sb-2' }, address }));
    await Promise.all([ensureAwake(cloudId), ensureAwake(cloudId)]);
    expect(mockAdapter.wake).toHaveBeenCalledTimes(1);
    expect((mockAdapter.wake.mock.calls[0][2] as { secrets: Record<string, string> }).secrets).toEqual({ FLUJO_FLEET_SEAL_SECRET: 'seal-'.repeat(9) });
    expect(mockLinks.get(cloudId)).toMatchObject({ address, card: { addresses: ['https://old.modal.host'] }, managed: { providerMachineId: 'sb-2', url: address } });
    expect(await describeManaged(mockLinks.get(cloudId) as FleetLinkRecord)).toMatchObject({ state: 'online', cost: { perHourUsd: 0.06 } });
  });

  test('a woken machine that answers as another machine is not taken as awake', async () => {
    await linked('m_aaaaaaaaaaaaaaaaaaaaaaaaaa', refFor('k', 'https://old.modal.host'));
    mockAdapter.bootTimeoutMs = 2_500;
    mockAdapter.status.mockResolvedValue({ state: 'sleeping' });
    mockAdapter.wake.mockImplementation(async (_account: unknown, ref: FleetProviderMachineRef) => ({ ref: { ...ref, providerMachineId: 'sb-3' }, address }));
    await expect(ensureAwake('m_aaaaaaaaaaaaaaaaaaaaaaaaaa')).rejects.toMatchObject({
      problem: { code: 'MACHINE_BOOT_FAILED', detail: expect.stringContaining('answers as another machine') },
    });
  }, 30_000);

  test('sleep, power mode and delete go through the provider', async () => {
    await linked('m-life', refFor('k'));
    expect(await machineAction('m-life', { action: 'sleep' })).toEqual({ machineId: 'm-life', state: 'sleeping' });
    await machineAction('m-life', { action: 'set-power', power: 'always-on' });
    expect(mockAdapter.setPower).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ power: 'always-on' }), expect.anything());
    expect(mockLinks.get('m-life')?.managed?.power).toBe('always-on');
    await machineAction('m-life', { action: 'delete' });
    expect(mockAdapter.remove).toHaveBeenCalled();
    expect(mockLinks.has('m-life')).toBe(false);
    const journal = JSON.parse(await fs.readFile(path.join(dataDir, 'fleet', 'machines-journal.json'), 'utf8'));
    expect(journal.machines).toEqual([]);
  });

  test('a machine Fleet did not make cannot be changed from here', async () => {
    mockLinks.set('m-own', { machineId: 'm-own', card: { protocol: 1, machineId: 'm-own', publicKey: 'pk', name: 'Laptop', kind: 'desktop', flujoVersion: '3.50.3', platform: 'win32', addresses: [], issuedAt: 'x' }, scopesGranted: [], scopesHeld: [], pairedAt: 'x' });
    await expect(machineAction('m-own', { action: 'sleep' })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST', message: expect.stringContaining('Laptop') } });
    await expect(ensureAwake('m-own')).resolves.toBeUndefined();
  });

  test('a state that cannot be read shows as unknown, with the provider\'s words as an event', async () => {
    await linked('m-unknown', refFor('k'));
    mockAdapter.status.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'api.runpod.io did not answer.'));
    const seen: FleetEvent[] = [];
    const stop = subscribeFleetEvents((event) => { seen.push(event); });
    expect(await describeManaged(mockLinks.get('m-unknown') as FleetLinkRecord)).toMatchObject({ state: 'unknown', cost: { perHourUsd: 0.06 } });
    await Promise.resolve();
    stop();
    expect(seen.some((event) => event.kind === 'problem' && event.problem?.code === 'PROVIDER_UNAVAILABLE')).toBe(true);
  });
});
