/**
 * Fleet on a computer without a key store (#1936, #1937): a Linux server or desktop without a Secret Service, WSL or
 * a plain container. Fleet keeps its keys with basic protection, says so, and moves them under a key store by itself
 * once one appears. A protection Fleet already depends on (a system key, also with a damaged record, or the secret the
 * keys were moved to) is waited for, never replaced by basic protection, and the normal key-store path seals exactly
 * as before.
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/machines', () => ({ describeManaged: async () => undefined }));
jest.mock('@/backend/services/fleet/swarms', () => ({ listFleetSwarms: async () => [], isAnyUltrateamWorking: async () => false }));
jest.mock('@/backend/services/model/storedModels', () => ({ loadStoredModels: async () => ({ models: [] }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [] } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [], getAllServerStatuses: async () => ({}) } }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ listPersonas: async () => [] }));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({ knownConversationSummaries: async () => [] }));
jest.mock('@/backend/services/meetings/store', () => ({ listMeetingSummaries: async () => [] }));

import fs from 'node:fs/promises';
import path from 'node:path';
import { createDecipheriv, hkdfSync, randomUUID } from 'node:crypto';
import { DEFAULT_PASSWORD } from '@/utils/encryption/format';
import { setSystemKeyStoreForTests, SystemKeyStoreUnavailableError, type SystemKeyStore } from '@/utils/encryption/systemKeyStore';
import { forgetLoadedIdentity, getThisMachine } from '@/backend/services/fleet/identity';
import { flushFleetEvents, recordFleetEvent } from '@/backend/services/fleet/events';
import { createInvite } from '@/backend/services/fleet/invites';
import { getFleetOverview } from '@/backend/services/fleet/overview';
import { FleetKeysWaitingError, fleetSecretsView, lookAfterFleetKey, openFleetSecret, protectFleetKey, sealFleetSecret } from '@/backend/services/fleet/sealing';
import { waitUntil } from '../helpers/waitFor';
import { makeMachine, removeMachines, SEAL_SECRET, type TestMachine } from './fleetMachines';
import { pausesAreOverAtOnce } from '../helpers/shortPauses';

jest.setTimeout(60_000);

/** A keyring that can appear, stop answering or come back, like a Secret Service after a desktop login. */
function fakeKeyring() {
  const entries = new Map<string, string>();
  const state = { down: false };
  const store: SystemKeyStore = {
    kind: 'linux',
    async save(id, secret) {
      if (state.down) throw new SystemKeyStoreUnavailableError('linux', 'test keyring is locked');
      entries.set(id, secret);
      return undefined;
    },
    async load(id) {
      if (state.down) throw new SystemKeyStoreUnavailableError('linux', 'test keyring is locked');
      return entries.get(id) ?? null;
    },
  };
  return { store, entries, state };
}

/** Whether `secret` opens a `fleet-seal:*` value, the way sealing.ts seals it. */
function opensWith(secret: string, sealed: string): boolean {
  const [, salt, iv, tag, body] = sealed.split('.').map(part => Buffer.from(part, 'base64url'));
  try {
    const key = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, Buffer.from('flujo-fleet-seal:v1'), 32));
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    Buffer.concat([decipher.update(body), decipher.final()]);
    return true;
  } catch {
    return false;
  }
}

/** A FLUJO restart: nothing kept in memory, the files on disk stay. */
function restart(): void {
  forgetLoadedIdentity();
  (globalThis as { __flujoFleetStore?: { installs: Map<string, unknown> } }).__flujoFleetStore?.installs.clear();
  delete (globalThis as { __flujoFleetEvents?: unknown }).__flujoFleetEvents;
  global.__flujo_system_key = undefined;
  global.__flujo_system_key_store_detected = undefined;
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
}

const keyFile = (machine: TestMachine) => path.join(machine.dir, 'fleet', 'seal-key.json');
const savedEnvironment = { seal: process.env.FLUJO_FLEET_SEAL_SECRET, operator: process.env.FLUJO_ENCRYPTION_SECRET_FILE };

beforeEach(() => {
  delete process.env.FLUJO_FLEET_SEAL_SECRET;
  delete process.env.FLUJO_ENCRYPTION_SECRET_FILE;
  setSystemKeyStoreForTests(null);
  restart();
});

afterEach(() => {
  setSystemKeyStoreForTests(undefined);
  restart();
  if (savedEnvironment.seal === undefined) delete process.env.FLUJO_FLEET_SEAL_SECRET;
  else process.env.FLUJO_FLEET_SEAL_SECRET = savedEnvironment.seal;
  if (savedEnvironment.operator === undefined) delete process.env.FLUJO_ENCRYPTION_SECRET_FILE;
  else process.env.FLUJO_ENCRYPTION_SECRET_FILE = savedEnvironment.operator;
});

afterAll(async () => {
  await removeMachines();
});

describe('a computer without a key store', () => {
  it('waits for saved activity before returning the first Fleet overview after a restart', async () => {
    const machine = await makeMachine('activity-startup');
    const file = path.join(machine.dir, 'fleet', 'events.json');
    const saved = {
      id: 'saved-before-startup', at: '2026-12-23T12:00:00.000Z', kind: 'machine.linked',
      machineId: 'machine-a', text: 'Machine A was linked.',
    };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ version: 1, events: [saved] }), 'utf8');
    const readFile = fs.readFile.bind(fs);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const reads = jest.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
      if (String(args[0]) === file) await held;
      return readFile(...args);
    });
    let settled = false;
    try {
      const pending = machine.run(() => getFleetOverview()).then(overview => { settled = true; return overview; });
      await waitUntil(() => reads.mock.calls.some(([read]) => String(read) === file), {
        timeoutMs: 1_000, waitingFor: 'the Fleet overview to start loading saved activity',
      });
      expect(settled).toBe(false);
      release();
      expect((await pending).events.map(event => event.id)).toContain(saved.id);
    } finally {
      release();
      reads.mockRestore();
    }
  });

  it('opens Fleet while the saved activity cannot be read, and brings the saved lines back once it can', async () => {
    pausesAreOverAtOnce();
    restart();
    const machine = await makeMachine('activity-unreadable');
    const file = path.join(machine.dir, 'fleet', 'events.json');
    await fs.mkdir(file, { recursive: true });
    const now = machine.run(() => recordFleetEvent({ kind: 'machine.named', machineId: 'machine-a', text: 'Machine A was named.' }));
    const shown = async () => (await machine.run(() => getFleetOverview())).events.map(event => event.id);
    expect(await shown()).toEqual([now.id]);

    await fs.rmdir(file);
    const saved = { id: 'saved-earlier', at: '2026-12-23T12:00:00.000Z', kind: 'machine.linked', machineId: 'machine-a', text: 'Machine A was linked.' };
    await fs.writeFile(file, JSON.stringify({ version: 1, events: [saved] }), 'utf8');
    await waitUntil(async () => (await shown()).includes(saved.id), { waitingFor: 'the saved activity to come back' });
    expect(await shown()).toEqual([saved.id, now.id]);
    await machine.run(() => flushFleetEvents());
    expect(JSON.parse(await fs.readFile(file, 'utf8')).events.map((event: { id: string }) => event.id)).toEqual([saved.id, now.id]);
  });

  it('gets a fleet identity and invites, with basic protection that the Fleet page names', async () => {
    const machine = await makeMachine('no-key-store');
    const signed = await machine.run(getThisMachine);
    expect(signed.card.machineId).toMatch(/^m_[a-z2-7]{26}$/);
    const invite = await machine.run(() => createInvite());
    expect(invite.code).toMatch(/^[a-z2-7]{26}$/);

    const identity = await readJson(path.join(machine.dir, 'fleet', 'machine.json'));
    expect(identity.privateKey).toEqual(expect.stringMatching(/^fleet-seal:key-file:v1\./));
    expect(await fs.readFile(path.join(machine.dir, 'fleet', 'invites.json'), 'utf8')).not.toContain(invite.code);
    const kept = await readJson(keyFile(machine));
    expect(kept).toMatchObject({ version: 1, protection: 'basic' });
    expect(opensWith(DEFAULT_PASSWORD, String(kept.sealedKey))).toBe(true);
    if (process.platform !== 'win32') expect((await fs.stat(keyFile(machine))).mode & 0o777).toBe(0o600);

    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'basic', keyStore: 'none' });
    const overview = await machine.run(() => getFleetOverview());
    expect(overview.thisMachine.machineId).toBe(signed.card.machineId);
    expect(overview.secrets).toEqual({ protection: 'basic', keyStore: 'none' });
  });

  it('keeps every sealed value readable after a restart', async () => {
    const machine = await makeMachine('no-key-store-restart');
    const before = (await machine.run(getThisMachine)).card.machineId;
    const sealed = await machine.run(() => sealFleetSecret('cloud-account-key'));
    restart();
    expect((await machine.run(getThisMachine)).card.machineId).toBe(before);
    expect(await machine.run(() => openFleetSecret(sealed))).toBe('cloud-account-key');
  });

  it('moves the keys under a key store that appears later, by itself, without sealing anything again', async () => {
    const machine = await makeMachine('key-store-later');
    const before = (await machine.run(getThisMachine)).card.machineId;
    const sealedBefore = await machine.run(() => sealFleetSecret('runpod-key'));
    const basicKey = String((await readJson(keyFile(machine))).sealedKey);

    const keyring = fakeKeyring();
    setSystemKeyStoreForTests(keyring.store);
    expect(await machine.run(protectFleetKey)).toBe('system-key');
    const moved = await readJson(keyFile(machine));
    const copy = await readJson(`${keyFile(machine)}.bak`);
    expect(moved).toMatchObject({ protection: 'system-key' });
    expect(copy).toEqual(moved);
    expect(opensWith(DEFAULT_PASSWORD, String(moved.sealedKey))).toBe(false);
    expect(opensWith([...keyring.entries.values()][0], String(moved.sealedKey))).toBe(true);
    expect(JSON.stringify(moved)).not.toContain(basicKey);
    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'system-key' });
    expect((await machine.run(() => getFleetOverview())).secrets).toEqual({ protection: 'system-key' });

    restart();
    expect((await machine.run(getThisMachine)).card.machineId).toBe(before);
    expect(await machine.run(() => openFleetSecret(sealedBefore))).toBe('runpod-key');
    const sealedAfter = await machine.run(() => sealFleetSecret('fly-token'));
    expect(sealedAfter).toMatch(/^fleet-seal:v1\./);
    expect(await machine.run(() => openFleetSecret(sealedAfter))).toBe('fly-token');

    // Without the keyring the moved key no longer opens: the basic password is gone from it.
    restart();
    setSystemKeyStoreForTests(null);
    await expect(machine.run(getThisMachine)).rejects.toBeInstanceOf(FleetKeysWaitingError);
  });

  it('tries the move again later when the key store does not answer yet', async () => {
    const machine = await makeMachine('key-store-slow');
    await machine.run(getThisMachine);
    const keyring = fakeKeyring();
    keyring.state.down = true;
    setSystemKeyStoreForTests(keyring.store);
    expect(await machine.run(protectFleetKey)).toBe('basic');
    // The page names the locked keyring instead of saying this computer has no key store.
    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'basic', keyStore: 'not-answering' });
    expect(await readJson(keyFile(machine))).toMatchObject({ protection: 'basic' });

    keyring.state.down = false;
    restart();
    expect(await machine.run(protectFleetKey)).toBe('system-key');
    expect(await readJson(keyFile(machine))).toMatchObject({ protection: 'system-key' });
  });

  it('tries a move that failed again a minute later, not before', async () => {
    const machine = await makeMachine('move-retry');
    await machine.run(getThisMachine);
    const good = await fs.readFile(keyFile(machine), 'utf8');
    const parsed = JSON.parse(good) as { sealedKey: string };
    const parts = parsed.sealedKey.split('.');
    parts[3] = Buffer.alloc(16).toString('base64url');
    await fs.writeFile(keyFile(machine), JSON.stringify({ ...parsed, sealedKey: parts.join('.') }));

    const keyring = fakeKeyring();
    setSystemKeyStoreForTests(keyring.store);
    expect(await machine.run(protectFleetKey)).toBe('basic');
    await fs.writeFile(keyFile(machine), good);
    expect(await machine.run(protectFleetKey)).toBe('basic');
    expect(await readJson(keyFile(machine))).toMatchObject({ protection: 'basic' });

    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    try {
      expect(await machine.run(protectFleetKey)).toBe('system-key');
    } finally {
      clock.mockRestore();
    }
    expect(await readJson(keyFile(machine))).toMatchObject({ protection: 'system-key' });
  });

  it('looks again until the key file can be read and every copy an interrupted write left is gone', async () => {
    const machine = await makeMachine('looks-again');
    await machine.run(getThisMachine);
    const good = await fs.readFile(keyFile(machine), 'utf8');
    const copy = path.join(machine.dir, 'fleet', `seal-key.json.new.${randomUUID()}`);
    const damaged = async (text: string) => {
      for (const file of [keyFile(machine), `${keyFile(machine)}.bak`]) await fs.writeFile(file, text);
    };
    await fs.writeFile(copy, good);
    await damaged('{');
    restart();
    setSystemKeyStoreForTests(fakeKeyring().store);
    await expect(machine.run(lookAfterFleetKey)).rejects.toThrow();
    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'system-key' });

    await damaged(good);
    expect(await machine.run(lookAfterFleetKey)).toBe('something');
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
    try {
      expect(await machine.run(lookAfterFleetKey)).toBe('nothing');
    } finally {
      clock.mockRestore();
    }
    await expect(fs.stat(copy)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removes copies of the fleet key that an interrupted write left behind, and keeps one still being written', async () => {
    const machine = await makeMachine('leftovers');
    await machine.run(getThisMachine);
    const dir = path.join(machine.dir, 'fleet');
    const weak = await fs.readFile(keyFile(machine), 'utf8');
    const staged = path.join(dir, `seal-key.json.new.${randomUUID()}`);
    const unfinished = path.join(dir, `seal-key.json.new.${randomUUID()}.tmp.${randomUUID()}`);
    const writing = path.join(dir, `seal-key.json.new.${randomUUID()}`);
    for (const file of [staged, unfinished, writing]) await fs.writeFile(file, weak);
    const longAgo = new Date(Date.now() - 11 * 60_000);
    for (const file of [staged, unfinished]) await fs.utimes(file, longAgo, longAgo);

    restart();
    setSystemKeyStoreForTests(fakeKeyring().store);
    expect(await machine.run(lookAfterFleetKey)).toBe('something');
    await expect(fs.stat(staged)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(unfinished)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await fs.stat(writing)).isFile()).toBe(true);
    expect(await readJson(keyFile(machine))).toMatchObject({ protection: 'system-key' });
    expect(await readJson(path.join(dir, 'machine.json'))).toMatchObject({ version: 1 });
  });
});

describe('a computer with a key store', () => {
  it('seals with the system key exactly as before and keeps no fleet key file', async () => {
    const keyring = fakeKeyring();
    setSystemKeyStoreForTests(keyring.store);
    const machine = await makeMachine('key-store');
    await machine.run(getThisMachine);
    const identity = await readJson(path.join(machine.dir, 'fleet', 'machine.json'));
    expect(identity.privateKey).toEqual(expect.stringMatching(/^fleet-seal:v1\./));
    expect(opensWith([...keyring.entries.values()][0], String(identity.privateKey))).toBe(true);
    await expect(fs.stat(keyFile(machine))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'system-key' });
  });

  it('waits for a key the store already keeps instead of falling back to basic protection', async () => {
    const keyring = fakeKeyring();
    setSystemKeyStoreForTests(keyring.store);
    const machine = await makeMachine('key-store-locked');
    const before = (await machine.run(getThisMachine)).card.machineId;

    restart();
    keyring.state.down = true;
    const refused = await machine.run(() => sealFleetSecret('later')).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(FleetKeysWaitingError);
    expect((refused as FleetKeysWaitingError).problem.message).toMatch(/system key store, which did not answer/);
    const view = await machine.run(fleetSecretsView);
    expect(view).toMatchObject({ protection: 'system-key', problem: { code: 'KEY_STORE_LOCKED' } });
    await expect(machine.run(getThisMachine)).rejects.toBeInstanceOf(FleetKeysWaitingError);
    await expect(fs.stat(keyFile(machine))).rejects.toMatchObject({ code: 'ENOENT' });

    keyring.state.down = false;
    restart();
    expect((await machine.run(getThisMachine)).card.machineId).toBe(before);
    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'system-key' });
  });

  it('waits for the key store when the record of where its key is kept is damaged, instead of using basic protection', async () => {
    const keyring = fakeKeyring();
    setSystemKeyStoreForTests(keyring.store);
    const machine = await makeMachine('key-store-damaged-record');
    await machine.run(getThisMachine);

    restart();
    await fs.writeFile(path.join(machine.dir, 'keys', 'system-key.json'), '{ "version": 1, "id": ');
    const refused = await machine.run(() => sealFleetSecret('later')).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(FleetKeysWaitingError);
    expect((refused as FleetKeysWaitingError).problem).toMatchObject({
      code: 'KEY_STORE_LOCKED', message: expect.stringMatching(/system key store, which cannot hand them over here/),
    });
    const identity = await machine.run(getThisMachine).catch((error: unknown) => error);
    expect(identity).toBeInstanceOf(FleetKeysWaitingError);
    expect((identity as FleetKeysWaitingError).problem.action).not.toMatch(/machine\.json/);
    expect(await machine.run(fleetSecretsView)).toMatchObject({ protection: 'system-key', problem: { code: 'KEY_STORE_LOCKED' } });
    await expect(fs.stat(keyFile(machine))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

it('says the private secret file cannot be read, instead of using basic protection, when the operator manages keys', async () => {
  const machine = await makeMachine('operator-file');
  process.env.FLUJO_ENCRYPTION_SECRET_FILE = path.join(machine.dir, '..', `missing-${path.basename(machine.dir)}.key`);
  const refused = await machine.run(() => sealFleetSecret('x')).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(FleetKeysWaitingError);
  expect((refused as FleetKeysWaitingError).problem).toMatchObject({
    code: 'KEY_SECRET_MISSING', message: 'FLUJO cannot read the private secret file it was started with.',
  });
  expect(await machine.run(fleetSecretsView)).toMatchObject({ protection: 'operator-file', problem: { code: 'KEY_SECRET_MISSING' } });
  await expect(fs.stat(keyFile(machine))).rejects.toMatchObject({ code: 'ENOENT' });
});

describe('keys moved to a secret FLUJO was later started without', () => {
  it('waits for the sealing secret the keys were moved to, and opens everything again once it is back', async () => {
    const machine = await makeMachine('moved-to-environment');
    const before = (await machine.run(getThisMachine)).card.machineId;
    const sealedBefore = await machine.run(() => sealFleetSecret('runpod-key'));
    process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
    expect(await machine.run(protectFleetKey)).toBe('environment');
    const sealedAfter = await machine.run(() => sealFleetSecret('fly-token'));
    expect(sealedAfter).toMatch(/^fleet-seal:v1\./);

    restart();
    delete process.env.FLUJO_FLEET_SEAL_SECRET;
    const refused = await machine.run(getThisMachine).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(FleetKeysWaitingError);
    expect((refused as FleetKeysWaitingError).problem).toMatchObject({
      code: 'KEY_SECRET_MISSING', action: expect.stringContaining('FLUJO_FLEET_SEAL_SECRET'),
    });
    expect((refused as FleetKeysWaitingError).problem.action).not.toMatch(/machine\.json/);
    await expect(machine.run(() => openFleetSecret(sealedAfter))).rejects.toBeInstanceOf(FleetKeysWaitingError);
    expect(await machine.run(fleetSecretsView)).toMatchObject({ protection: 'environment', problem: { code: 'KEY_SECRET_MISSING' } });
    expect(await readJson(keyFile(machine))).toMatchObject({ protection: 'environment' });

    process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
    restart();
    expect((await machine.run(getThisMachine)).card.machineId).toBe(before);
    expect(await machine.run(() => openFleetSecret(sealedBefore))).toBe('runpod-key');
    expect(await machine.run(() => openFleetSecret(sealedAfter))).toBe('fly-token');
    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'environment' });
  });

  it('waits for the private secret file the keys were moved to, and opens them with it again', async () => {
    const machine = await makeMachine('moved-to-operator-file');
    const operatorFile = `${machine.dir}-operator.key`;
    await fs.writeFile(operatorFile, `${SEAL_SECRET}\n`, { mode: 0o600 });
    try {
      const before = (await machine.run(getThisMachine)).card.machineId;
      process.env.FLUJO_ENCRYPTION_SECRET_FILE = operatorFile;
      expect(await machine.run(protectFleetKey)).toBe('operator-file');

      restart();
      delete process.env.FLUJO_ENCRYPTION_SECRET_FILE;
      const refused = await machine.run(getThisMachine).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(FleetKeysWaitingError);
      expect((refused as FleetKeysWaitingError).problem).toMatchObject({
        code: 'KEY_SECRET_MISSING', message: expect.stringMatching(/private secret file, and FLUJO was started without it/),
      });
      expect(await machine.run(fleetSecretsView)).toMatchObject({ protection: 'operator-file', problem: { code: 'KEY_SECRET_MISSING' } });

      process.env.FLUJO_ENCRYPTION_SECRET_FILE = operatorFile;
      restart();
      expect((await machine.run(getThisMachine)).card.machineId).toBe(before);
      expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'operator-file' });
    } finally {
      await fs.rm(operatorFile, { force: true });
    }
  });
});
