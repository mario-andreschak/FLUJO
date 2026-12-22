/**
 * Fleet on a computer without a key store (#1936, #1937): a Linux server or desktop without a Secret Service, WSL or
 * a plain container. Fleet keeps its keys with the basic protection FLUJO gives every saved key there, says so, and
 * moves them under a key store by itself once one appears. A key the system store already keeps is waited for, never
 * replaced by basic protection, and the normal key-store path seals exactly as before.
 */

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/machines', () => ({ describeManaged: async () => undefined }));
jest.mock('@/backend/services/fleet/swarms', () => ({ listFleetSwarms: async () => [] }));
jest.mock('@/backend/services/model/storedModels', () => ({ loadStoredModels: async () => ({ models: [] }) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [] } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [] } }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ listPersonas: async () => [] }));
jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({ listConversationSummaries: async () => [] }));
jest.mock('@/backend/services/meetings/store', () => ({ listMeetingSummaries: async () => [] }));

import fs from 'node:fs/promises';
import path from 'node:path';
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { DEFAULT_PASSWORD } from '@/utils/encryption/format';
import { setSystemKeyStoreForTests, SystemKeyStoreUnavailableError, type SystemKeyStore } from '@/utils/encryption/systemKeyStore';
import { forgetLoadedIdentity, getThisMachine } from '@/backend/services/fleet/identity';
import { createInvite } from '@/backend/services/fleet/invites';
import { getFleetOverview } from '@/backend/services/fleet/overview';
import { FleetKeysWaitingError, fleetSecretsView, openFleetSecret, protectFleetKey, sealFleetSecret } from '@/backend/services/fleet/sealing';
import { makeMachine, removeMachines, type TestMachine } from './fleetMachines';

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

    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'basic' });
    const overview = await machine.run(() => getFleetOverview());
    expect(overview.thisMachine.machineId).toBe(signed.card.machineId);
    expect(overview.secrets).toEqual({ protection: 'basic' });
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
    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'basic' });
    expect(await readJson(keyFile(machine))).toMatchObject({ protection: 'basic' });

    keyring.state.down = false;
    restart();
    expect(await machine.run(protectFleetKey)).toBe('system-key');
    expect(await readJson(keyFile(machine))).toMatchObject({ protection: 'system-key' });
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
    expect(view).toMatchObject({ protection: 'system-key', problem: { code: 'INTERNAL' } });
    await expect(machine.run(getThisMachine)).rejects.toBeInstanceOf(FleetKeysWaitingError);
    await expect(fs.stat(keyFile(machine))).rejects.toMatchObject({ code: 'ENOENT' });

    keyring.state.down = false;
    restart();
    expect((await machine.run(getThisMachine)).card.machineId).toBe(before);
    expect(await machine.run(fleetSecretsView)).toEqual({ protection: 'system-key' });
  });
});

it('says the private secret file cannot be read, instead of using basic protection, when the operator manages keys', async () => {
  const machine = await makeMachine('operator-file');
  process.env.FLUJO_ENCRYPTION_SECRET_FILE = path.join(machine.dir, '..', `missing-${path.basename(machine.dir)}.key`);
  const refused = await machine.run(() => sealFleetSecret('x')).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(FleetKeysWaitingError);
  expect((refused as FleetKeysWaitingError).problem.message).toBe('Fleet cannot read the private secret file FLUJO was started with.');
  expect(await machine.run(fleetSecretsView)).toMatchObject({ protection: 'operator-file', problem: { code: 'INTERNAL' } });
  await expect(fs.stat(keyFile(machine))).rejects.toMatchObject({ code: 'ENOENT' });
});
