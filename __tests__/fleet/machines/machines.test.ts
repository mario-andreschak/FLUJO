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
  update: jest.fn() as jest.Mock | undefined,
};
const mockLinkWithInvite = jest.fn();
const mockOfficialImage = jest.fn(async () => 'ghcr.io/mario-andreschak/flujo:3.50.3@sha256:abc');
const mockCopyToMachine = jest.fn();
const mockReadAccountSoon = jest.fn();
const mockOpenAccount = jest.fn(async (accountId: string) => ({ accountId, provider: 'runpod', secret: { apiKey: 'k' } }));

jest.mock('@/backend/services/fleet/providers', () => ({
  adapterFor: () => mockAdapter,
  allSizes: () => ({ docker: [], modal: [], runpod: [], fly: [] }),
}));
jest.mock('@/backend/services/fleet/providers/image', () => ({
  ...jest.requireActual('@/backend/services/fleet/providers/image'),
  officialImage: () => mockOfficialImage(),
  flujoVersion: async () => '3.50.4',
}));
/** How far the clock is ahead: a pause of Fleet moves it on, and takes no time of the test. */
let mockAheadMs = 0;
jest.mock('@/backend/services/fleet/providers/request', () => ({
  ...jest.requireActual('@/backend/services/fleet/providers/request'),
  waitFor: async (ms: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    mockAheadMs += ms;
  },
}));
jest.mock('@/backend/services/fleet/accounts', () => ({
  openAccount: (accountId: string) => mockOpenAccount(accountId),
  readAccountSoon: (accountId: string) => mockReadAccountSoon(accountId),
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
  copyToNewMachine, createCloudMachine, describeManaged, dismissCreation, ensureAwake, forgetFailedAction, linkNewMachine, listCreations, machineAction, powerEntry, renewMachine, restoreMachine, resumeCreations,
  answersWithoutFleet, startMachineAction, toldOf, withoutFleetProblem,
} from '@/backend/services/fleet/machines';
import { recentFleetEvents, subscribeFleetEvents } from '@/backend/services/fleet/events';
import { FleetError } from '@/backend/services/fleet/errors';
import { nextTurn, waitUntil } from '../../helpers/waitFor';
import { forgetLoadedIdentity, getThisMachine } from '@/backend/services/fleet/identity';
import { openFleetSecret, sealFleetSecret } from '@/backend/services/fleet/sealing';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';

let dataDir: string;
let cardServer: http.Server;
let address: string;
/** The new machine: a real FLUJO identity whose signed card the card server answers with. */
let cloudCard: SignedFleetMachineCard;
let cloudId: string;
let cloudDir: string;
const saved = { ...process.env };

beforeAll(async () => {
  const now = Date.now.bind(Date);
  jest.spyOn(Date, 'now').mockImplementation(() => now() + mockAheadMs);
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
  await fs.rm(cloudDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-machines-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  process.env.FLUJO_FLEET_SEAL_SECRET = 'test-seal-secret-with-more-than-32-characters';
  mockAdapter.update = jest.fn();
  for (const mock of Object.values(mockAdapter)) if (typeof mock === 'function' && 'mockReset' in mock) mock.mockReset();
  mockOfficialImage.mockReset().mockResolvedValue('ghcr.io/mario-andreschak/flujo:3.50.3@sha256:abc');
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
  mockReadAccountSoon.mockReset();
});

afterEach(async () => {
  process.env = { ...saved };
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
  await waitUntil(() => mockReadAccountSoon.mock.calls.length > 0, { waitingFor: 'the account to be read again after the machine was made' });
  expect(mockReadAccountSoon).toHaveBeenCalledWith('acct_1');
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

test('a link that comes before the new machine opened its join code is tried again', async () => {
  mockAdapter.create.mockImplementation(async (_account: unknown, spec: { machineKey: string }) => ({ ref: refFor(spec.machineKey), address }));
  const linkNormally = mockLinkWithInvite.getMockImplementation();
  mockLinkWithInvite.mockRejectedValueOnce(FleetError.of('INVITE_INVALID', 'This invite does not match any invite of this machine.'));
  mockLinkWithInvite.mockImplementation(async (...args: unknown[]) => linkNormally?.(...args));
  const { creationId } = await createCloudMachine(request);
  await settled(creationId);
  expect((await listCreations())[0]).toMatchObject({ state: 'done', machineId: cloudId });
  expect((await listCreations())[0].problem).toBeUndefined();
  expect(mockLinkWithInvite).toHaveBeenCalledTimes(2);
  expect(mockAdapter.cleanup).not.toHaveBeenCalled();
});

test('a link that finds nobody at the new machine\'s address for a moment is tried again', async () => {
  mockAdapter.create.mockImplementation(async (_account: unknown, spec: { machineKey: string }) => ({ ref: refFor(spec.machineKey), address }));
  const linkNormally = mockLinkWithInvite.getMockImplementation();
  mockLinkWithInvite.mockRejectedValueOnce(FleetError.of('PEER_UNREACHABLE', 'The other machine is not answering at its address right now.'));
  mockLinkWithInvite.mockImplementation(async (...args: unknown[]) => linkNormally?.(...args));
  const { creationId } = await createCloudMachine(request);
  await settled(creationId);
  expect((await listCreations())[0]).toMatchObject({ state: 'done', machineId: cloudId });
  expect(mockLinkWithInvite).toHaveBeenCalledTimes(2);
});

test('a link refused for good says what the new machine last wrote', async () => {
  mockAdapter.create.mockImplementation(async (_account: unknown, spec: { machineKey: string }) => ({ ref: refFor(spec.machineKey), address }));
  mockAdapter.logs.mockResolvedValue(['Workspace migration: FAILED', 'FLUJO data root must be a real directory']);
  mockLinkWithInvite.mockRejectedValue(FleetError.of('PEER_REFUSED', 'The other machine refused the connection.', { detail: '403: no' }));
  const { creationId } = await createCloudMachine(request);
  await settled(creationId);
  const [creation] = await listCreations();
  expect(creation.problem).toMatchObject({ code: 'PEER_REFUSED', message: 'The other machine refused the connection.' });
  expect(creation.problem?.detail).toContain('403: no');
  expect(creation.problem?.detail).toContain('FLUJO data root must be a real directory');
  expect(mockLinkWithInvite).toHaveBeenCalledTimes(1);
});

test('an empty 404 from the provider\'s proxy means still starting; only a FLUJO page means FLUJO without Fleet', () => {
  expect(answersWithoutFleet(404, '')).toBe(false);
  expect(answersWithoutFleet(404, '  ')).toBe(false);
  expect(answersWithoutFleet(404, '<!DOCTYPE html><html><body>This page could not be found.</body></html>')).toBe(true);
  expect(answersWithoutFleet(405, 'Method Not Allowed')).toBe(true);
  expect(answersWithoutFleet(502, 'Bad Gateway')).toBe(false);
  expect(answersWithoutFleet(200, '{}')).toBe(false);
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

test('a machine that never answers fails with its last output, is removed, and the parts left are named when removal is refused', async () => {
  mockAdapter.bootTimeoutMs = 1;
  mockAdapter.create.mockResolvedValue({ ref: refFor('k'), address: 'http://127.0.0.1:9' });
  mockAdapter.cleanup.mockRejectedValue(FleetError.of('PROVIDER_REFUSED', 'RunPod refused to delete the pod.'));
  const { creationId } = await createCloudMachine(request);
  await settled(creationId);
  const [creation] = await listCreations();
  expect(creation.state).toBe('failed');
  expect(creation.problem).toMatchObject({
    code: 'MACHINE_BOOT_FAILED', detail: expect.stringContaining('out of memory'), action: expect.stringContaining('pod: pod-1'),
  });
});

test('a failed creation can be taken off the list for good; one still being made cannot', async () => {
  mockAdapter.bootTimeoutMs = 1;
  mockAdapter.create.mockResolvedValue({ ref: refFor('k'), address: 'http://127.0.0.1:9' });
  const { creationId } = await createCloudMachine(request);
  await settled(creationId);
  expect((await listCreations()).map((creation) => creation.creationId)).toEqual([creationId]);
  await dismissCreation(creationId);
  expect(await listCreations()).toEqual([]);
  await dismissCreation(creationId);
  await dismissCreation('create_gone');
  const journal = JSON.parse(await fs.readFile(path.join(dataDir, 'fleet', 'machines-journal.json'), 'utf8'));
  expect(journal.creations[0]).toMatchObject({ creationId, dismissedAt: expect.any(String) });

  let release: () => void = () => undefined;
  mockAdapter.create.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ ref: refFor('k2'), address }); }));
  const running = await createCloudMachine(request);
  await waitUntil(async () => mockAdapter.create.mock.calls.length === 2);
  await expect(dismissCreation(running.creationId)).rejects.toMatchObject({ problem: { code: 'MACHINE_BUSY' } });
  release();
  await settled(running.creationId);
});

test('a join code the new machine never accepts is told as a failed start, not as a pasted link to copy again', async () => {
  mockLinkWithInvite.mockRejectedValue(FleetError.of('INVITE_INVALID', 'This invite does not match any invite of this machine.', { action: 'Copy the whole link again.' }));
  const joinAlmostOver = new Date(Date.now() + 30_000).toISOString();
  const refused = await linkNewMachine({ invite: 'flujo-fleet:1:x', name: 'Night shift' }, joinAlmostOver, AbortSignal.timeout(10_000), async () => ['Fleet: join code expired'])
    .then(() => null, (error: FleetError) => error.problem);
  expect(refused).toMatchObject({ code: 'MACHINE_BOOT_FAILED', action: expect.stringContaining('Make the machine again') });
  expect(refused?.detail).toContain('This invite does not match any invite of this machine.');
  expect(refused?.detail).toContain('Fleet: join code expired');
  expect(mockLinkWithInvite).toHaveBeenCalledTimes(1);
});

test('when removing a failed machine cannot reach the provider, the next sweep removes it', async () => {
  mockAdapter.bootTimeoutMs = 1;
  mockAdapter.create.mockResolvedValue({ ref: refFor('k'), address: 'http://127.0.0.1:9' });
  mockAdapter.cleanup.mockRejectedValueOnce(FleetError.of('PROVIDER_UNAVAILABLE', 'api.runpod.io did not answer.'));
  await createCloudMachine(request);
  await waitUntil(async () => (await listCreations())[0]?.problem?.action?.includes('tries again every minute') === true, { waitingFor: 'the removal to wait for the provider' });
  expect((await listCreations())[0]).toMatchObject({ state: 'cleaning-up', problem: { code: 'MACHINE_BOOT_FAILED', action: expect.stringContaining('pod: pod-1') } });
  await waitUntil(async () => {
    await resumeCreations();
    return (await listCreations())[0].state === 'cleaned-up';
  }, { waitingFor: 'the sweep to remove the machine' });
  expect(mockAdapter.cleanup).toHaveBeenCalledTimes(2);
  expect((await listCreations())[0].problem).toMatchObject({ code: 'MACHINE_BOOT_FAILED', action: 'Try again. If it happens again, pick a bigger size or another region.' });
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
  mockCopyToMachine.mockRejectedValueOnce(FleetError.of('SCOPE_DENIED', 'Night shift does not allow this machine to add things there.'));
  const second = await createCloudMachine({ ...request, copy: { items: [{ kind: 'model', id: 'gpt' }], withSecrets: false } });
  await settled(second.creationId);
  const failed = (await listCreations()).find((value) => value.creationId === second.creationId);
  expect(failed).toMatchObject({ state: 'done', problem: { code: 'COPY_PARTIAL', detail: expect.stringContaining('does not allow') } });
  expect(mockCopyToMachine).toHaveBeenCalledTimes(2);
});

test('a new machine that stops answering right after its link gets the items that never reached it once it answers again', async () => {
  const unreachable = { code: 'PEER_UNREACHABLE' as const, message: 'Night shift cannot be reached right now.', at: 'x' };
  mockCopyToMachine
    .mockRejectedValueOnce(FleetError.of('PEER_UNREACHABLE', 'Night shift cannot be reached right now.'))
    .mockResolvedValueOnce({
      results: [
        { item: { kind: 'model', id: 'gpt' }, ok: false, problem: unreachable },
        { item: { kind: 'mcp-server', id: 'github' }, ok: false, problem: { code: 'COPY_PARTIAL', message: 'Install npx there.', at: 'x' } },
      ],
    })
    .mockResolvedValueOnce({ results: [{ item: { kind: 'model', id: 'gpt' }, ok: true }] });
  const copy: FleetCopyRequest = { items: [{ kind: 'model', id: 'gpt' }, { kind: 'mcp-server', id: 'github' }], withSecrets: false };
  const problem = await copyToNewMachine(copy, cloudId, Date.now() + 60_000, AbortSignal.timeout(30_000));
  expect(mockCopyToMachine).toHaveBeenCalledTimes(3);
  expect(mockCopyToMachine).toHaveBeenLastCalledWith(cloudId, { items: [{ kind: 'model', id: 'gpt' }], withSecrets: false });
  expect(problem).toMatchObject({ code: 'COPY_PARTIAL', message: '1 of 2 items were not copied.', detail: 'mcp-server github: Install npx there.' });
});

test('a new machine that stays unreachable is reported once the copy wait is over', async () => {
  mockCopyToMachine.mockRejectedValue(FleetError.of('PEER_UNREACHABLE', 'Night shift cannot be reached right now.'));
  const problem = await copyToNewMachine({ items: [{ kind: 'model', id: 'gpt' }], withSecrets: false }, cloudId, Date.now(), AbortSignal.timeout(10_000));
  expect(problem).toMatchObject({ code: 'COPY_PARTIAL', detail: expect.stringContaining('cannot be reached') });
  expect(mockCopyToMachine).toHaveBeenCalledTimes(1);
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
});

test('requests are checked before anything is made', async () => {
  await expect(createCloudMachine({ ...request, name: '' })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
  await expect(createCloudMachine({ ...request, size: { cpus: 2, memoryGb: 0, diskGb: 20 } })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
  await expect(createCloudMachine({ ...request, provider: 'fly' })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST', message: expect.stringContaining('belongs to RunPod') } });
  await expect(createCloudMachine({ ...request, storage: 'floppy' as never })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
  expect(mockAdapter.create).not.toHaveBeenCalled();
});

test('a version without a published image is refused before anything is asked of the provider', async () => {
  mockOfficialImage.mockRejectedValue(FleetError.of('IMAGE_NOT_PUBLISHED', 'FLUJO 3.50.4 has no published image yet, so a cloud machine cannot run this version.'));
  await expect(createCloudMachine(request)).rejects.toMatchObject({ problem: { code: 'IMAGE_NOT_PUBLISHED' } });
  expect(mockAdapter.create).not.toHaveBeenCalled();
  expect(await listCreations()).toEqual([]);
});

test('a creation that fails before the provider was asked for anything ends without a cleanup call', async () => {
  mockAdapter.create.mockRejectedValue(FleetError.of('PROVIDER_AUTH_REJECTED', 'RunPod refused the API key.'));
  const { creationId } = await createCloudMachine(request);
  await settled(creationId);
  expect((await listCreations())[0]).toMatchObject({ state: 'cleaned-up', problem: { code: 'PROVIDER_AUTH_REJECTED' } });
  expect(mockAdapter.cleanup).not.toHaveBeenCalled();
});

test('a machine that answers without Fleet gets advice by which side is older', async () => {
  const older = (await withoutFleetProblem('ghcr.io/mario-andreschak/flujo:3.50.3@sha256:abc', true, 'HTTP 404 not found')).problem;
  expect(older).toMatchObject({ code: 'VERSION_MISMATCH', message: expect.stringContaining('older than this FLUJO (3.50.4)'), action: expect.stringContaining('"Update to 3.50.4"'), detail: 'HTTP 404 not found' });
  expect(older.action).not.toContain('Update FLUJO here');
  expect((await withoutFleetProblem('ghcr.io/mario-andreschak/flujo:3.50.3', false, '')).problem.action).toContain('FLUJO_FLEET_IMAGE');
  const same = (await withoutFleetProblem('ghcr.io/mario-andreschak/flujo:3.50.4', false, '')).problem;
  expect(same).toMatchObject({ message: expect.stringContaining('development build'), action: expect.stringContaining('make the machine again') });
  expect(same.action).toContain('FLUJO_FLEET_IMAGE');
  expect((await withoutFleetProblem('ghcr.io/mario-andreschak/flujo:3.51.0', true, '')).problem.action).toContain('Update FLUJO here to 3.51.0');
  expect((await withoutFleetProblem('flujo-fleet-test:local', true, '')).problem).toMatchObject({
    message: expect.stringContaining('flujo-fleet-test:local'), action: expect.stringContaining('then delete the machine on the page Machines and make it again'),
  });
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
    const beforeTheRestart = new Date(Date.now() - 10 * 60_000).toISOString();
    const base = {
      creationId: 'create_r1', machineKey: 'rkey123456', provider: 'runpod', accountId: 'acct_1', name: 'Night shift', size: request.size,
      power: 'sleep-when-idle', idleMinutes: 30, state: 'running', step: 'create',
      sealedJoin: await sealFleetSecret('joinjoinjoinjoinjoinjoin22'), joinExpiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
      sealedSeal: await sealFleetSecret('s'.repeat(43)), resources: {}, calls: [], startedAt: beforeTheRestart, updatedAt: beforeTheRestart,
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

  test('a creation that could not be checked is checked again on the next call, and its problem is shown once', async () => {
    await writeJournal({ step: 'boot', ref: refFor('rkey123456'), address, calls: [{ key: 'create-pod', state: 'done', at: 'x' }] });
    mockAdapter.find.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'api.runpod.io did not answer.'));
    const problemsBefore = recentFleetEvents(500).filter((event) => event.creationId === 'create_r1' && event.kind === 'problem').length;
    expect(await resumeCreations()).toBe(false);
    expect(await resumeCreations()).toBe(false);
    expect(recentFleetEvents(500).filter((event) => event.creationId === 'create_r1' && event.kind === 'problem')).toHaveLength(problemsBefore + 1);
    expect((await listCreations())[0].state).toBe('running');
    expect(mockAdapter.cleanup).not.toHaveBeenCalled();
    mockAdapter.find.mockResolvedValue({ ref: refFor('rkey123456'), address });
    expect(await resumeCreations()).toBe(true);
    await settled('create_r1');
    expect((await listCreations())[0]).toMatchObject({ state: 'done', machineId: cloudId });
  });

  test('a creation this FLUJO started itself is left to its own run', async () => {
    await writeJournal({ startedAt: new Date(Date.now() + 1_000).toISOString(), calls: [] });
    expect(await resumeCreations()).toBe(true);
    expect((await listCreations())[0].state).toBe('running');
  });

  test('when the join code has run out the machine is removed instead', async () => {
    await writeJournal({ step: 'boot', ref: refFor('rkey123456'), address, joinExpiresAt: new Date(Date.now() + 60_000).toISOString(), calls: [{ key: 'create-pod', state: 'done', at: 'x' }] });
    await resumeCreations();
    expect(mockAdapter.find).not.toHaveBeenCalled();
    expect(mockAdapter.cleanup).toHaveBeenCalled();
    expect((await listCreations())[0].state).toBe('cleaned-up');
  });

  test('a removal that cannot reach the provider is tried again on every sweep until it is done, and told once', async () => {
    await writeJournal({ creationId: 'create_wait', step: 'boot', ref: refFor('rkey123456'), address, joinExpiresAt: new Date(Date.now() + 60_000).toISOString(), calls: [{ key: 'create-pod', state: 'done', at: 'x' }] });
    mockAdapter.cleanup.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'api.runpod.io did not answer.'));
    const told = () => recentFleetEvents(500).filter((event) => event.creationId === 'create_wait' && event.text.includes('failed for now')).length;
    expect(await resumeCreations()).toBe(false);
    expect(await resumeCreations()).toBe(false);
    expect(mockAdapter.cleanup).toHaveBeenCalledTimes(2);
    expect(told()).toBe(1);
    const [waiting] = await listCreations();
    expect(waiting).toMatchObject({
      state: 'cleaning-up',
      problem: { message: expect.stringContaining('closed while the machine was being made'), detail: expect.stringContaining('did not answer'), action: expect.stringContaining('tries again every minute') },
    });
    expect(waiting.problem?.action).toContain('pod: pod-1');
    mockAdapter.cleanup.mockResolvedValue(undefined);
    expect(await resumeCreations()).toBe(true);
    const [removed] = await listCreations();
    expect(removed).toMatchObject({ state: 'cleaned-up', problem: { message: expect.stringContaining('closed while the machine was being made') } });
    expect(removed.problem?.detail).toBeUndefined();
    expect(await resumeCreations()).toBe(true);
    expect(mockAdapter.cleanup).toHaveBeenCalledTimes(3);
  });

  test('a removal that was already waiting before the restart is tried again', async () => {
    await writeJournal({
      creationId: 'create_left', state: 'cleaning-up', ref: refFor('rkey123456'), calls: [{ key: 'create-pod', state: 'done', at: 'x' }],
      problem: { code: 'MACHINE_BOOT_FAILED', message: 'The machine did not answer within 8 minutes.', at: 'x' },
    });
    mockAdapter.cleanup.mockRejectedValueOnce(FleetError.of('DOCKER_NOT_RUNNING', 'Docker is not running on this computer.'));
    expect(await resumeCreations()).toBe(false);
    expect((await listCreations())[0].state).toBe('cleaning-up');
    expect(await resumeCreations()).toBe(true);
    expect((await listCreations())[0]).toMatchObject({ state: 'cleaned-up', problem: { code: 'MACHINE_BOOT_FAILED', message: 'The machine did not answer within 8 minutes.' } });
  });

  test('a removal waits until the account it needs is connected again', async () => {
    await writeJournal({ creationId: 'create_wait', calls: [{ key: 'create-pod', state: 'done', at: 'x' }], resources: { pod: 'pod-1' } });
    mockOpenAccount.mockRejectedValueOnce(FleetError.of('ACCOUNT_NOT_LINKED', 'This provider account is not connected here any more.'));
    expect(await resumeCreations()).toBe(false);
    expect((await listCreations())[0]).toMatchObject({ state: 'cleaning-up', problem: { detail: expect.stringContaining('not connected here') } });
    expect(await resumeCreations()).toBe(true);
    expect((await listCreations())[0].state).toBe('cleaned-up');
    expect(mockAdapter.cleanup).toHaveBeenCalledTimes(1);
  });

  test('a removal the provider refuses for good ends as failed, names what is left, and is not tried again', async () => {
    await writeJournal({ creationId: 'create_refused', calls: [{ key: 'create-pod', state: 'pending', at: 'x' }], resources: { pod: 'pod-9' } });
    mockAdapter.cleanup.mockRejectedValue(FleetError.of('PROVIDER_AUTH_REJECTED', 'RunPod refused the API key.'));
    expect(await resumeCreations()).toBe(true);
    expect((await listCreations())[0]).toMatchObject({ state: 'failed', problem: { detail: expect.stringContaining('refused the API key'), action: expect.stringContaining('pod: pod-9') } });
    expect(await resumeCreations()).toBe(true);
    expect(mockAdapter.cleanup).toHaveBeenCalledTimes(1);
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
    const sealedSeal = await sealFleetSecret('seal-'.repeat(9));
    await fs.writeFile(path.join(dataDir, 'fleet', 'machines-journal.json'), JSON.stringify({
      version: 1, creations: [], machines: [...mockLinks.keys()].map((id) => ({ machineId: id, machineKey: 'k', sealedSeal, createdAt: 'x' })),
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
  });

  test('the pages hear when a machine begins to fall asleep and when it sleeps', async () => {
    await linked('m-heard', refFor('k'));
    const heard = new Set<string | undefined>();
    const stop = followWorkspaceChanges((topic) => { if (topic === 'fleet') heard.add(powerEntry('m-heard').state ?? toldOf('m-heard')?.action); });
    await machineAction('m-heard', { action: 'sleep' });
    stop();
    expect([...heard]).toEqual(['sleep', 'stopping', 'sleeping']);
  });

  test('sleep, power mode and delete go through the provider', async () => {
    await linked('m-life', refFor('k'));
    expect(await machineAction('m-life', { action: 'sleep' })).toEqual({ machineId: 'm-life', state: 'sleeping' });
    await machineAction('m-life', { action: 'set-power', power: 'always-on' });
    expect(mockAdapter.setPower).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ power: 'always-on' }), expect.anything());
    expect(mockLinks.get('m-life')?.managed?.power).toBe('always-on');
    expect(mockReadAccountSoon).not.toHaveBeenCalled();
    await machineAction('m-life', { action: 'delete' });
    expect(mockAdapter.remove).toHaveBeenCalled();
    expect(mockReadAccountSoon).toHaveBeenCalledWith('acct_1');
    expect(mockLinks.has('m-life')).toBe(false);
    const journal = JSON.parse(await fs.readFile(path.join(dataDir, 'fleet', 'machines-journal.json'), 'utf8'));
    expect(journal.machines).toEqual([]);
  });

  test('a machine Fleet did not make cannot be changed from here', async () => {
    mockLinks.set('m-own', { machineId: 'm-own', card: { protocol: 1, machineId: 'm-own', publicKey: 'pk', name: 'Laptop', kind: 'desktop', flujoVersion: '3.50.3', platform: 'win32', addresses: [], issuedAt: 'x' }, scopesGranted: [], scopesHeld: [], pairedAt: 'x' });
    await expect(machineAction('m-own', { action: 'sleep' })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST', message: expect.stringContaining('Laptop') } });
    await expect(ensureAwake('m-own')).resolves.toBeUndefined();
  });

  test('when the provider cannot be asked, calls to a machine not known to be asleep go ahead; it is asked again after a minute', async () => {
    await linked('m-api-down', refFor('k'));
    mockAdapter.status.mockRejectedValue(FleetError.of('PROVIDER_AUTH_REJECTED', 'RunPod refused the API key.'));
    await expect(ensureAwake('m-api-down')).resolves.toBeUndefined();
    await expect(ensureAwake('m-api-down')).resolves.toBeUndefined();
    expect(mockAdapter.status).toHaveBeenCalledTimes(1);
    expect(mockAdapter.wake).not.toHaveBeenCalled();
    expect(recentFleetEvents(500).filter((event) => event.machineId === 'm-api-down' && event.problem?.code === 'PROVIDER_AUTH_REJECTED')).toHaveLength(1);
    powerEntry('m-api-down').statusFailedAt = Date.now() - 61_000;
    await ensureAwake('m-api-down');
    expect(mockAdapter.status).toHaveBeenCalledTimes(2);
  });

  test('a machine known to be asleep is not called blindly when its provider cannot be asked', async () => {
    await linked('m-asleep', refFor('k'));
    Object.assign(powerEntry('m-asleep'), { state: 'sleeping', stateAt: Date.now() });
    mockAdapter.status.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'api.runpod.io did not answer.'));
    await expect(ensureAwake('m-asleep')).rejects.toMatchObject({ problem: { code: 'PROVIDER_UNAVAILABLE' } });
    expect(powerEntry('m-asleep').state).toBe('sleeping');
  });

  test('a machine that answered within the last minute is not asked about again', async () => {
    await linked('m-seen', refFor('k'));
    mockLinks.set('m-seen', { ...(mockLinks.get('m-seen') as FleetLinkRecord), lastSeenAt: new Date().toISOString() });
    await ensureAwake('m-seen');
    expect(mockAdapter.status).not.toHaveBeenCalled();
  });

  test('a call while the machine restarts waits for the restart instead of going to the stopped machine', async () => {
    await linked(cloudId, refFor('k'));
    mockLinks.set(cloudId, { ...(mockLinks.get(cloudId) as FleetLinkRecord), lastSeenAt: new Date().toISOString() });
    Object.assign(powerEntry(cloudId), { state: 'online', stateAt: 0, statusFailedAt: undefined });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockAdapter.restart.mockImplementation(async (_account: unknown, ref: FleetProviderMachineRef) => { await gate; return { ref, address }; });
    const restarting = machineAction(cloudId, { action: 'restart' });
    await waitUntil(() => mockAdapter.restart.mock.calls.length > 0, { waitingFor: 'the restart to reach the provider' });
    let answered = false;
    const call = ensureAwake(cloudId).then(() => { answered = true; });
    for (let turn = 0; turn < 20; turn += 1) await nextTurn();
    expect(answered).toBe(false);
    release();
    await restarting;
    await call;
    expect(answered).toBe(true);
    expect(mockAdapter.status).not.toHaveBeenCalled();
  });

  test('a machine an action left starting is asked about before a call, even when it answered a moment ago', async () => {
    await linked('m-left-starting', refFor('k'));
    mockLinks.set('m-left-starting', { ...(mockLinks.get('m-left-starting') as FleetLinkRecord), lastSeenAt: new Date().toISOString() });
    Object.assign(powerEntry('m-left-starting'), { state: 'starting', stateAt: 0 });
    mockAdapter.status.mockResolvedValue({ state: 'online' });
    await ensureAwake('m-left-starting');
    expect(mockAdapter.status).toHaveBeenCalledTimes(1);
    expect(mockAdapter.wake).not.toHaveBeenCalled();
  });

  test('a renewal that waited behind a sleep leaves the machine asleep', async () => {
    const startedAt = new Date(Date.now() - 22 * 60 * 60_000).toISOString();
    await linked('m-renew', { ...refFor('k'), provider: 'modal', power: 'always-on', resources: { ...refFor('k').resources, startedAt } });
    let running = true;
    mockAdapter.status.mockImplementation(async () => ({ state: running ? 'online' : 'sleeping' }));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockAdapter.sleep.mockImplementation(async () => { await gate; running = false; });
    const sleeping = machineAction('m-renew', { action: 'sleep' });
    await waitUntil(() => mockAdapter.sleep.mock.calls.length > 0, { waitingFor: 'the sleep to reach the provider' });
    const renewing = renewMachine('m-renew', startedAt);
    release();
    await sleeping;
    expect(await renewing).toBe(false);
    expect(mockAdapter.restart).not.toHaveBeenCalled();
    expect(await renewMachine('m-renew', new Date(Date.now() - 23 * 60 * 60_000).toISOString())).toBe(false);
    expect(mockAdapter.status).toHaveBeenCalledTimes(1);
  });

  test('a renewal of a sandbox that still runs starts it again with its data', async () => {
    const startedAt = new Date(Date.now() - 22 * 60 * 60_000).toISOString();
    await linked(cloudId, { ...refFor('k'), provider: 'modal', power: 'always-on', resources: { ...refFor('k').resources, startedAt } });
    mockAdapter.status.mockResolvedValue({ state: 'online' });
    mockAdapter.restart.mockImplementation(async (_account: unknown, ref: FleetProviderMachineRef) => ({ ref: { ...ref, providerMachineId: 'sb-renewed' }, address }));
    expect(await renewMachine(cloudId, startedAt)).toBe(true);
    expect((mockAdapter.restart.mock.calls[0][2] as { secrets: Record<string, string> }).secrets).toEqual({ FLUJO_FLEET_SEAL_SECRET: 'seal-'.repeat(9) });
    expect(mockLinks.get(cloudId)?.managed?.providerMachineId).toBe('sb-renewed');
  });

  test('an always-on machine its provider ended is started again, but not one a sleep action put to sleep', async () => {
    await linked(cloudId, { ...refFor('k', 'https://old.modal.host'), power: 'always-on' });
    Object.assign(powerEntry(cloudId), { state: undefined, stateAt: 0 });
    mockAdapter.status.mockResolvedValue({ state: 'sleeping' });
    mockAdapter.wake.mockImplementation(async (_account: unknown, ref: FleetProviderMachineRef) => ({ ref: { ...ref, providerMachineId: 'sb-back' }, address }));
    expect(await restoreMachine(cloudId)).toBe(true);
    expect(mockAdapter.wake).toHaveBeenCalledTimes(1);
    expect(recentFleetEvents(500).some((event) => event.machineId === cloudId && event.text.includes('always on but was not running'))).toBe(true);

    await machineAction(cloudId, { action: 'sleep' });
    expect(await restoreMachine(cloudId)).toBe(false);
    expect(mockAdapter.wake).toHaveBeenCalledTimes(1);

    Object.assign(powerEntry(cloudId), { state: 'sleeping', stateAt: 0 });
    await ensureAwake(cloudId);
    expect(mockAdapter.wake).toHaveBeenCalledTimes(2);
    expect(await restoreMachine(cloudId)).toBe(true);
    expect(mockAdapter.wake).toHaveBeenCalledTimes(3);

    await machineAction(cloudId, { action: 'set-power', power: 'sleep-when-idle' });
    expect(await restoreMachine(cloudId)).toBe(false);
  });

  test('the record of a sleep survives a restart that finds an action left pending', async () => {
    await linked('m-slept', { ...refFor('k'), power: 'always-on' });
    type Journal = { before: (key: string) => Promise<void> };
    mockAdapter.sleep.mockImplementation(async (_account: unknown, _ref: unknown, options: { journal: Journal }) => { await options.journal.before('stop-pod'); });
    await machineAction('m-slept', { action: 'sleep' });
    const file = path.join(dataDir, 'fleet', 'machines-journal.json');
    const journal = JSON.parse(await fs.readFile(file, 'utf8'));
    journal.machines[0].pending = { action: 'sleep', calls: [{ key: 'stop-pod', state: 'pending', at: 'x' }], startedAt: 'x' };
    await fs.writeFile(file, JSON.stringify(journal), 'utf8');
    (globalThis as { __flujoFleetActionsResumed?: boolean }).__flujoFleetActionsResumed = false;
    await resumeCreations();
    expect(JSON.parse(await fs.readFile(file, 'utf8')).machines[0]).toMatchObject({ sleptAt: expect.any(String) });
    expect(JSON.parse(await fs.readFile(file, 'utf8')).machines[0].pending).toBeUndefined();
    mockAdapter.status.mockResolvedValue({ state: 'sleeping' });
    expect(await restoreMachine('m-slept')).toBe(false);
    expect(mockAdapter.wake).not.toHaveBeenCalled();
  });

  test('an action that waited behind a wake acts on the machine the wake made', async () => {
    await linked(cloudId, refFor('k', 'https://old.modal.host'));
    Object.assign(powerEntry(cloudId), { state: 'sleeping', stateAt: 0 });
    mockAdapter.status.mockResolvedValue({ state: 'sleeping' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockAdapter.wake.mockImplementation(async (_account: unknown, ref: FleetProviderMachineRef) => { await gate; return { ref: { ...ref, providerMachineId: 'sb-new' }, address }; });
    const waking = ensureAwake(cloudId);
    await waitUntil(() => mockAdapter.wake.mock.calls.length > 0, { waitingFor: 'the wake to reach the provider' });
    const sleeping = machineAction(cloudId, { action: 'sleep' });
    release();
    await waking;
    await sleeping;
    expect(mockAdapter.sleep.mock.calls[0][1]).toMatchObject({ providerMachineId: 'sb-new', url: address });
  });

  test('a failed action leaves nothing pending, so it can be tried again at once', async () => {
    await linked('m-retry', refFor('k'));
    const size = { cpus: 4, memoryGb: 8, diskGb: 20 };
    mockAdapter.status.mockResolvedValue({ state: 'sleeping' });
    type Journal = { before: (key: string) => Promise<void>; after: (key: string) => Promise<void> };
    mockAdapter.resize.mockImplementationOnce(async (_account: unknown, _ref: unknown, _size: unknown, _runtime: unknown, options: { journal: Journal }) => {
      await options.journal.before('update-container');
      throw FleetError.of('PROVIDER_UNAVAILABLE', 'Docker did not answer in time.');
    });
    await expect(machineAction('m-retry', { action: 'resize', size })).rejects.toMatchObject({ problem: { code: 'PROVIDER_UNAVAILABLE' } });
    mockAdapter.resize.mockImplementationOnce(async (_account: unknown, ref: FleetProviderMachineRef, next: typeof size, _runtime: unknown, options: { journal: Journal }) => {
      await options.journal.before('update-container');
      await options.journal.after('update-container');
      return { ref: { ...ref, size: next }, address: ref.url };
    });
    await expect(machineAction('m-retry', { action: 'resize', size })).resolves.toMatchObject({ state: 'sleeping' });
    const journal = JSON.parse(await fs.readFile(path.join(dataDir, 'fleet', 'machines-journal.json'), 'utf8'));
    expect(journal.machines[0].pending).toBeUndefined();
  });

  test('update starts the machine again on this FLUJO\'s image, keeps its data and stores the image it runs', async () => {
    await linked(cloudId, refFor('k'));
    mockOfficialImage.mockResolvedValue('ghcr.io/mario-andreschak/flujo:3.50.4@sha256:def');
    mockAdapter.update?.mockImplementation(async (_account: unknown, ref: FleetProviderMachineRef) => ({ ref: { ...ref, providerMachineId: 'pod-2' }, address }));
    expect(await machineAction(cloudId, { action: 'update' })).toEqual({ machineId: cloudId, state: 'online', address });
    expect(mockAdapter.update?.mock.calls[0][2]).toEqual({ image: 'ghcr.io/mario-andreschak/flujo:3.50.4@sha256:def', env: {}, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-'.repeat(9) } });
    expect(mockLinks.get(cloudId)?.managed).toMatchObject({ image: 'ghcr.io/mario-andreschak/flujo:3.50.4@sha256:def', providerMachineId: 'pod-2', resources: { volume: 'vol-1' } });
    expect(mockAdapter.restart).not.toHaveBeenCalled();
    expect(recentFleetEvents(500).some((event) => event.machineId === cloudId && event.text.includes('now runs FLUJO 3.50.4'))).toBe(true);
  });

  test('of several that are told to update, one that fails says so while another still works on it', async () => {
    for (const machineId of ['m-fails', 'm-slow']) await linked(machineId, { ...refFor('k'), providerMachineId: machineId });
    const slow = Promise.withResolvers<void>();
    mockAdapter.update?.mockImplementation(async (_account: unknown, ref: FleetProviderMachineRef) => {
      if (ref.providerMachineId === 'm-fails') throw FleetError.of('PROVIDER_UNAVAILABLE', 'Docker did not answer.');
      await slow.promise;
      throw FleetError.of('PROVIDER_REFUSED', 'Not this one either.');
    });
    const changes: string[] = [];
    const stop = followWorkspaceChanges((topic) => { changes.push(topic); });
    await startMachineAction('m-fails', { action: 'update' });
    await startMachineAction('m-slow', { action: 'update' });
    await waitUntil(() => toldOf('m-fails')?.problem !== undefined);
    expect(toldOf('m-fails')).toMatchObject({ action: 'update', problem: { code: 'PROVIDER_UNAVAILABLE' } });
    expect(toldOf('m-slow')).toEqual({ action: 'update' });
    expect(changes).toContain('fleet');

    forgetFailedAction('m-fails');
    forgetFailedAction('m-slow');
    expect([toldOf('m-fails'), toldOf('m-slow')]).toEqual([undefined, { action: 'update' }]);
    slow.resolve();
    await waitUntil(() => toldOf('m-slow')?.problem !== undefined);
    await machineAction('m-slow', { action: 'sleep' });
    expect(toldOf('m-slow')).toBeUndefined();
    stop();
  });

  test('a machine that FLUJO could not put to sleep by itself does not show that something the person told it did not work', async () => {
    await linked('m-idle', refFor('k'));
    mockAdapter.sleep.mockRejectedValueOnce(FleetError.of('PROVIDER_UNAVAILABLE', 'Docker did not answer.'));
    await expect(machineAction('m-idle', { action: 'sleep' }, { byItself: true })).rejects.toMatchObject({ problem: { code: 'PROVIDER_UNAVAILABLE' } });
    expect(toldOf('m-idle')).toBeUndefined();
  });

  test('update is refused before the machine is touched when this version has no published image', async () => {
    await linked('m-unpublished', refFor('k'));
    mockOfficialImage.mockRejectedValue(FleetError.of('IMAGE_NOT_PUBLISHED', 'FLUJO 3.50.4 has no published image yet, so a cloud machine cannot run this version.'));
    await expect(machineAction('m-unpublished', { action: 'update' })).rejects.toMatchObject({ problem: { code: 'IMAGE_NOT_PUBLISHED' } });
    expect(mockAdapter.update).not.toHaveBeenCalled();
    expect(mockAdapter.restart).not.toHaveBeenCalled();
  });

  test('a provider that cannot change a machine\'s image says so', async () => {
    await linked('m-fixed', refFor('k'));
    mockAdapter.update = undefined;
    await expect(machineAction('m-fixed', { action: 'update' })).rejects.toMatchObject({
      problem: { code: 'INVALID_REQUEST', message: expect.stringContaining('cannot change their FLUJO version'), action: expect.stringContaining('copy') },
    });
  });

  test('event lines name the machine as it was named here', async () => {
    await linked('m-named', refFor('k'));
    mockLinks.set('m-named', { ...(mockLinks.get('m-named') as FleetLinkRecord), localName: 'Studio box' });
    await machineAction('m-named', { action: 'sleep' });
    expect(recentFleetEvents(500).filter((event) => event.machineId === 'm-named').map((event) => event.text)).toContain('"Studio box" is asleep.');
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
