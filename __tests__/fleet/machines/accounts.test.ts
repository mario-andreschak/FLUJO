import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FleetLinkRecord } from '@/shared/types/fleet';

const mockCheck = jest.fn();
const mockLinks: FleetLinkRecord[] = [];

jest.mock('@/backend/services/fleet/providers', () => ({
  adapterFor: () => ({ check: (...args: unknown[]) => mockCheck(...args) }),
  allSizes: () => ({ docker: [], modal: [], runpod: [], fly: [] }),
}));
jest.mock('@/backend/services/fleet/links', () => ({
  listLinks: async () => mockLinks,
  getLink: async () => null,
}));

import {
  checkAccount, deleteAccount, importModalProfile, listAccountViews, modalProfileOffer, openAccount, parseModalToml, saveAccount,
} from '@/backend/services/fleet/accounts';
import { FleetError, isFleetError } from '@/backend/services/fleet/errors';

const KEY = 'rpa_SECRETKEY_never_in_files_0123456789';
let dataDir: string;
const saved = { ...process.env };

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-accounts-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  process.env.FLUJO_FLEET_SEAL_SECRET = 'test-seal-secret-with-more-than-32-characters';
  delete process.env.MODAL_TOKEN_ID;
  delete process.env.MODAL_TOKEN_SECRET;
  delete process.env.MODAL_PROFILE;
  mockCheck.mockReset();
  mockLinks.length = 0;
});

afterEach(async () => {
  process.env = { ...saved };
  await fs.rm(dataDir, { recursive: true, force: true });
});

const accountsFile = () => path.join(dataDir, 'fleet', 'accounts.json');

test('a checked key is saved sealed; the browser view has identity and balance but no secret', async () => {
  mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 4.5 });
  const view = await saveAccount({ provider: 'runpod', secret: { apiKey: KEY } });
  expect(view).toEqual({
    accountId: expect.stringMatching(/^acct_/), provider: 'runpod', label: 'RunPod (owner@example.com)', status: 'linked',
    identity: 'owner@example.com', balanceUsd: 4.5, checkedAt: expect.any(String),
  });
  const onDisk = await fs.readFile(accountsFile(), 'utf8');
  expect(onDisk).not.toContain(KEY);
  expect(JSON.stringify(await listAccountViews())).not.toContain(KEY);
  expect((await openAccount(view.accountId)).secret).toEqual({ apiKey: KEY });
});

test('a refused key is not saved, and the refusal keeps the provider\'s words', async () => {
  mockCheck.mockRejectedValue(FleetError.of('PROVIDER_PERMISSION', 'RunPod refused the key: it may not make machines (it is read-only or limited).', {
    detail: 'this token does not grant pods:write (HTTP 403)', action: 'Create a key with Read/Write access.',
  }));
  const error = await saveAccount({ provider: 'runpod', secret: { apiKey: KEY } }).catch((caught: unknown) => caught);
  expect(isFleetError(error) && error.problem).toMatchObject({ code: 'PROVIDER_PERMISSION', detail: expect.stringContaining('pods:write') });
  expect(await listAccountViews()).toEqual([]);
});

test('when the provider cannot be reached the account is kept as not checked yet', async () => {
  mockCheck.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'api.runpod.io did not answer in time.', { detail: 'fetch failed ETIMEDOUT' }));
  const view = await saveAccount({ provider: 'runpod', label: 'Work', secret: { apiKey: KEY } });
  expect(view).toMatchObject({ label: 'Work', status: 'unchecked', problem: { code: 'PROVIDER_UNAVAILABLE' } });
  mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 0.4, problem: { code: 'PROVIDER_BALANCE_LOW', message: 'low', at: 'x' } });
  const checked = await checkAccount(view.accountId);
  expect(checked).toMatchObject({ status: 'linked', identity: 'owner@example.com', balanceUsd: 0.4, problem: { code: 'PROVIDER_BALANCE_LOW' } });
  mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 20 });
  expect(await checkAccount(view.accountId)).not.toHaveProperty('problem');
});

test('the same account saved twice is updated, not doubled', async () => {
  mockCheck.mockResolvedValue({ identity: 'workspace flujo-app' });
  const first = await saveAccount({ provider: 'modal', secret: { tokenId: 'ak-1', tokenSecret: 'as-1' } });
  const second = await saveAccount({ provider: 'modal', secret: { tokenId: 'ak-2', tokenSecret: 'as-2' } });
  expect(second.accountId).toBe(first.accountId);
  expect(await listAccountViews()).toHaveLength(1);
  expect((await openAccount(first.accountId)).secret).toEqual({ tokenId: 'ak-2', tokenSecret: 'as-2' });
});

test('missing fields are refused before the provider is asked', async () => {
  await expect(saveAccount({ provider: 'modal', secret: { tokenId: 'ak-1' } })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST', message: expect.stringContaining('tokenSecret') } });
  await expect(saveAccount({ provider: 'nope' as never, secret: {} })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
  expect(mockCheck).not.toHaveBeenCalled();
});

test('an account that still runs machines cannot be removed, and the machines are named', async () => {
  mockCheck.mockResolvedValue({ identity: 'Mario (personal)' });
  const view = await saveAccount({ provider: 'fly', secret: { token: 'fo1_x' } });
  mockLinks.push({
    machineId: 'm1', card: { protocol: 1, machineId: 'm1', publicKey: 'k', name: 'Night shift', kind: 'fly', flujoVersion: '3.50.3', platform: 'linux', addresses: [], issuedAt: 'x' },
    scopesGranted: [], scopesHeld: [], pairedAt: 'x',
    managed: { provider: 'fly', accountId: view.accountId, providerMachineId: 'f1', resources: {}, size: { cpus: 1, memoryGb: 2, diskGb: 10 }, power: 'always-on', idleMinutes: 30, image: 'i', createdAt: 'x' },
  });
  await expect(deleteAccount(view.accountId)).rejects.toMatchObject({ problem: { code: 'ACCOUNT_IN_USE', message: expect.stringContaining('Night shift') } });
  mockLinks.length = 0;
  await deleteAccount(view.accountId);
  expect(await listAccountViews()).toEqual([]);
});

test('a damaged accounts file is never read as empty: the last good copy is used', async () => {
  mockCheck.mockResolvedValue({ identity: 'one' });
  await saveAccount({ provider: 'runpod', secret: { apiKey: 'k1' } });
  mockCheck.mockResolvedValue({ identity: 'two' });
  await saveAccount({ provider: 'runpod', secret: { apiKey: 'k2' } });
  await fs.writeFile(accountsFile(), '{"version":1,"accounts":[', 'utf8');
  expect((await listAccountViews()).map((view) => view.identity)).toEqual(['one']);
  await fs.writeFile(`${accountsFile()}.bak`, 'broken', 'utf8');
  await expect(listAccountViews()).rejects.toMatchObject({ problem: { code: 'INTERNAL', action: expect.stringContaining('backup') } });
});

describe('the local Modal login', () => {
  const toml = [
    '[flujo-app]', 'token_id = "ak-local"', 'token_secret = "as-local"', 'active = true', '',
    '[other]', 'token_id = \'ak-other\'', 'token_secret = \'as-other\'',
  ].join('\n');

  test('the active profile of ~/.modal.toml is read', () => {
    expect(parseModalToml(toml)).toEqual({
      'flujo-app': { token_id: 'ak-local', token_secret: 'as-local', active: true },
      other: { token_id: 'ak-other', token_secret: 'as-other' },
    });
  });

  test('the offer shows only the workspace; importing needs the explicit call', async () => {
    const file = path.join(dataDir, 'modal.toml');
    await fs.writeFile(file, toml, 'utf8');
    process.env.MODAL_CONFIG_PATH = file;
    mockCheck.mockResolvedValue({ identity: 'workspace flujo-app' });
    const offer = await modalProfileOffer();
    expect(offer).toEqual({ available: true, source: 'profile', profile: 'flujo-app', workspace: 'flujo-app' });
    expect(JSON.stringify(offer)).not.toContain('as-local');
    expect(await listAccountViews()).toEqual([]);
    const imported = await importModalProfile();
    expect((await openAccount(imported.accountId)).secret).toEqual({ tokenId: 'ak-local', tokenSecret: 'as-local' });
  });

  test('MODAL_TOKEN_ID and MODAL_TOKEN_SECRET come first; no login means no offer', async () => {
    process.env.MODAL_CONFIG_PATH = path.join(dataDir, 'missing.toml');
    expect(await modalProfileOffer()).toEqual({ available: false });
    process.env.MODAL_TOKEN_ID = 'ak-env';
    process.env.MODAL_TOKEN_SECRET = 'as-env';
    mockCheck.mockResolvedValue({ identity: 'workspace team' });
    expect(await modalProfileOffer()).toMatchObject({ available: true, source: 'environment', workspace: 'team' });
  });
});
