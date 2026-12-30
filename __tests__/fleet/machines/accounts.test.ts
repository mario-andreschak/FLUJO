import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FleetLinkRecord } from '@/shared/types/fleet';

const mockCheck = jest.fn();
const mockHolds = jest.fn();
const mockLinks: FleetLinkRecord[] = [];

jest.mock('@/backend/services/fleet/providers', () => ({
  adapterFor: () => ({ check: (...args: unknown[]) => mockCheck(...args), holds: (...args: unknown[]) => mockHolds(...args) }),
  allSizes: () => ({ docker: [], modal: [], runpod: [], fly: [] }),
}));
jest.mock('@/backend/services/fleet/links', () => ({
  listLinks: async () => mockLinks,
  getLink: async () => null,
}));

import {
  accountViewsKeptFresh, checkAccount, deleteAccount, importModalProfile, listAccountViews, modalProfileOffer, openAccount, parseModalToml,
  readAccountAfterChange, saveAccount,
} from '@/backend/services/fleet/accounts';
import { FleetError, isFleetError } from '@/backend/services/fleet/errors';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { waitUntil } from '../../helpers/waitFor';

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
  mockHolds.mockReset();
  mockLinks.length = 0;
});

afterEach(async () => {
  process.env = { ...saved };
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const accountsFile = () => path.join(dataDir, 'fleet', 'accounts.json');

/** A provider answer the test hands out when it wants: a read stays running until then. */
function heldAnswer<T>() {
  let answer: (value: T) => void = () => undefined;
  let refuse: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => { answer = resolve; refuse = reject; });
  return { promise, answer, refuse };
}

const providerAsked = (times: number) => waitUntil(() => mockCheck.mock.calls.length === times, { waitingFor: `the provider to be asked ${times} time(s)` });

/** Moves the stored reading of every account back in time, as if it was read `minutes` ago. */
async function readingFrom(minutes: number): Promise<string> {
  const at = new Date(Date.now() - minutes * 60_000).toISOString();
  const file = JSON.parse(await fs.readFile(accountsFile(), 'utf8')) as { accounts: Array<Record<string, unknown>> };
  for (const account of file.accounts) {
    account.checkedAt = at;
    if (account.failedRead) (account.failedRead as { at: string }).at = at;
  }
  await fs.writeFile(accountsFile(), JSON.stringify(file), 'utf8');
  return at;
}

test('a checked key is saved sealed; the browser view has identity and balance but no secret', async () => {
  mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 4.5 });
  const view = await saveAccount({ provider: 'runpod', secret: { apiKey: KEY } });
  expect(view).toEqual({
    accountId: expect.stringMatching(/^acct_/), provider: 'runpod', label: 'RunPod (owner@example.com)', status: 'linked',
    identity: 'owner@example.com', balanceUsd: 4.5, balanceReadAt: expect.any(String), checkedAt: expect.any(String),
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

test('open Fleet pages hear of an account that is added, says something new, or is removed', async () => {
  const told = jest.fn();
  const stop = followWorkspaceChanges(told);
  const tellsAfter = async (change: () => Promise<unknown>) => {
    told.mockClear();
    await change();
    return told.mock.calls;
  };
  mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 4.5 });
  let accountId = '';
  expect(await tellsAfter(async () => { ({ accountId } = await saveAccount({ provider: 'runpod', secret: { apiKey: KEY } })); })).toEqual([['fleet']]);
  expect(await tellsAfter(() => checkAccount(accountId))).toEqual([]);
  mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 0.5 });
  expect(await tellsAfter(() => checkAccount(accountId))).toEqual([['fleet']]);
  mockCheck.mockImplementation(async () => { throw FleetError.of('PROVIDER_UNAVAILABLE', 'RunPod did not answer.'); });
  expect(await tellsAfter(() => checkAccount(accountId))).toEqual([['fleet']]);
  expect(await tellsAfter(() => checkAccount(accountId))).toEqual([]);
  expect(await tellsAfter(() => deleteAccount(accountId))).toEqual([['fleet']]);
  stop();
});

test('missing fields are refused before the provider is asked', async () => {
  await expect(saveAccount({ provider: 'modal', secret: { tokenId: 'ak-1' } })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST', message: expect.stringContaining('tokenSecret') } });
  await expect(saveAccount({ provider: 'nope' as never, secret: {} })).rejects.toMatchObject({ problem: { code: 'INVALID_REQUEST' } });
  expect(mockCheck).not.toHaveBeenCalled();
});

describe('an account that machines were made with', () => {
  const link = (machineId: string, accountId: string, machineKey = `key-${machineId}`): FleetLinkRecord => ({
    machineId, card: { protocol: 1, machineId, publicKey: 'k', name: `Machine ${machineId}`, kind: 'runpod', flujoVersion: '3.50.3', platform: 'linux', addresses: [], issuedAt: 'x' },
    scopesGranted: [], scopesHeld: [], pairedAt: 'x',
    managed: { provider: 'runpod', accountId, providerMachineId: `pod-${machineId}`, resources: { machineKey }, size: { cpus: 1, memoryGb: 2, diskGb: 10 }, power: 'always-on', idleMinutes: 30, image: 'i', createdAt: 'x' },
  });
  const connect = (apiKey: string) => saveAccount({ provider: 'runpod', secret: { apiKey } });
  const secretFor = async (accountId: string) => (await openAccount(accountId)).secret;
  const machinesOf = async (accountId: string) => (await accountViewsKeptFresh()).find((view) => view.accountId === accountId)?.machines;
  const removedAccounts = async () => (JSON.parse(await fs.readFile(accountsFile(), 'utf8')) as { removed?: unknown[] }).removed ?? [];

  async function connectedAndRemoved(identity?: string): Promise<string> {
    mockCheck.mockResolvedValue({ identity });
    const { accountId } = await connect('first');
    mockLinks.push(link('m1', accountId));
    await deleteAccount(accountId);
    return accountId;
  }

  test('can be removed, and connecting the same one again gives them back', async () => {
    const before = await connectedAndRemoved('owner@example.com');
    expect(await listAccountViews()).toEqual([]);
    await expect(openAccount(before)).rejects.toMatchObject({ problem: { code: 'ACCOUNT_NOT_LINKED' } });
    expect(await fs.readFile(accountsFile(), 'utf8')).not.toContain('sealedSecret');

    mockCheck.mockResolvedValue({ identity: 'other@example.com' });
    const other = await connect('other');
    expect(await machinesOf(other.accountId)).toBeUndefined();
    await expect(openAccount(before)).rejects.toMatchObject({ problem: { code: 'ACCOUNT_NOT_LINKED' } });

    mockCheck.mockResolvedValue({ identity: 'owner@example.com' });
    const again = await connect('second');
    expect(await secretFor(before)).toEqual({ apiKey: 'second' });
    expect(await machinesOf(again.accountId)).toEqual(['Machine m1']);
    expect(mockHolds).not.toHaveBeenCalled();
    expect(await removedAccounts()).toEqual([]);
  });

  test('gives them back again after it was removed twice', async () => {
    const first = await connectedAndRemoved('owner@example.com');
    const second = await connect('second');
    mockLinks.push(link('m2', second.accountId));
    await deleteAccount(second.accountId);
    const third = await connect('third');
    expect(await secretFor(first)).toEqual({ apiKey: 'third' });
    expect(await secretFor(second.accountId)).toEqual({ apiKey: 'third' });
    expect(await machinesOf(third.accountId)).toEqual(['Machine m2', 'Machine m1']);
  });

  test('is known again by its name as soon as the provider tells it', async () => {
    const before = await connectedAndRemoved('owner@example.com');
    mockCheck.mockResolvedValue({});
    mockHolds.mockResolvedValue(false);
    const again = await connect('second');
    await expect(openAccount(before)).rejects.toMatchObject({ problem: { code: 'ACCOUNT_NOT_LINKED' } });
    mockCheck.mockResolvedValue({ identity: 'owner@example.com' });
    await checkAccount(again.accountId);
    expect(await secretFor(before)).toEqual({ apiKey: 'second' });
  });

  test('is known by its machines when the provider never tells its name, and never mixed up with another account', async () => {
    const before = await connectedAndRemoved();
    mockHolds.mockResolvedValue(false);
    await connect('somebody else');
    await expect(openAccount(before)).rejects.toMatchObject({ problem: { code: 'ACCOUNT_NOT_LINKED' } });
    mockHolds.mockResolvedValue(true);
    await connect('second');
    expect(mockHolds).toHaveBeenLastCalledWith(expect.objectContaining({ secret: { apiKey: 'second' } }), 'key-m1', { machineKey: 'key-m1' }, expect.anything());
    expect(await secretFor(before)).toEqual({ apiKey: 'second' });
  });

  test('that could not be asked while it was connected gives them back at the next reading, and open pages hear of it', async () => {
    const before = await connectedAndRemoved('owner@example.com');
    mockCheck.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'RunPod did not answer.'));
    const again = await connect('second');
    expect(again.status).toBe('unchecked');
    await expect(openAccount(before)).rejects.toMatchObject({ problem: { code: 'ACCOUNT_NOT_LINKED' } });

    mockCheck.mockResolvedValue({ identity: 'owner@example.com' });
    await checkAccount(again.accountId);
    expect(await secretFor(before)).toEqual({ apiKey: 'second' });
    expect(await machinesOf(again.accountId)).toEqual(['Machine m1']);
  });

  test('is asked again when the provider could not say whether it has the machines', async () => {
    const before = await connectedAndRemoved();
    mockHolds.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'RunPod did not answer.'));
    const again = await connect('second');
    expect(again.status).toBe('linked');
    expect(await removedAccounts()).toHaveLength(1);
    mockHolds.mockResolvedValue(true);
    await checkAccount(again.accountId);
    expect(await secretFor(before)).toEqual({ apiKey: 'second' });
  });

  test('is forgotten for good once none of them is left', async () => {
    await connectedAndRemoved('owner@example.com');
    expect(await removedAccounts()).toHaveLength(1);
    mockLinks.length = 0;
    mockCheck.mockResolvedValue({ identity: 'other@example.com' });
    await connect('other');
    expect(await removedAccounts()).toEqual([]);
  });

  test('names also the machines still being made or cleaned up', async () => {
    mockCheck.mockResolvedValue({ identity: 'owner@example.com' });
    const { accountId } = await connect('first');
    mockLinks.push(link('m1', accountId));
    const creation = (name: string, state: string, machineId?: string) => ({ creationId: name, accountId, name, machineKey: name, state, resources: {}, calls: [], ...(machineId ? { machineId } : {}) });
    await fs.writeFile(path.join(dataDir, 'fleet', 'machines-journal.json'), JSON.stringify({
      version: 1, machines: [], creations: [creation('Being made', 'running'), creation('Cleaned up', 'cleaning-up'), creation('Machine m1', 'running', 'm1'), creation('Gone', 'cleaned-up')],
    }), 'utf8');
    expect(await machinesOf(accountId)).toEqual(['Machine m1', 'Being made', 'Cleaned up']);
  });
});

test('a damaged accounts file is never read as empty: its copy is used', async () => {
  mockCheck.mockResolvedValue({ identity: 'one' });
  await saveAccount({ provider: 'runpod', secret: { apiKey: 'k1' } });
  mockCheck.mockResolvedValue({ identity: 'two' });
  await saveAccount({ provider: 'runpod', secret: { apiKey: 'k2' } });
  await fs.writeFile(accountsFile(), '{"version":1,"accounts":[', 'utf8');
  expect((await listAccountViews()).map((view) => view.identity)).toEqual(['one', 'two']);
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

describe('readings follow the provider (#1976)', () => {
  const lowBalance = { code: 'PROVIDER_BALANCE_LOW' as const, message: 'Your RunPod balance is $0.69.', at: 'x' };

  async function linkedRunpod() {
    mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 0.69, problem: lowBalance });
    const view = await saveAccount({ provider: 'runpod', secret: { apiKey: KEY } });
    mockCheck.mockReset();
    return view;
  }

  test('an old reading is read again in the background, and the overview never waits for it', async () => {
    const view = await linkedRunpod();
    const oldAt = await readingFrom(30);
    const topUp = heldAnswer<{ identity: string; balanceUsd: number }>();
    mockCheck.mockReturnValue(topUp.promise);

    const shown = await accountViewsKeptFresh();
    expect(shown).toEqual([expect.objectContaining({ accountId: view.accountId, balanceUsd: 0.69, checkedAt: oldAt, reading: true })]);
    await providerAsked(1);

    topUp.answer({ identity: 'owner@example.com', balanceUsd: 10.53 });
    await waitUntil(async () => !(await accountViewsKeptFresh())[0].reading, { waitingFor: 'the new reading to be stored' });
    const [fresh] = await accountViewsKeptFresh();
    expect(fresh).toMatchObject({ status: 'linked', balanceUsd: 10.53 });
    expect(fresh).not.toHaveProperty('problem');
    expect(fresh).not.toHaveProperty('reading');
    expect(Date.parse(fresh.checkedAt ?? '')).toBeGreaterThan(Date.parse(oldAt));
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  test('a reading inside its window is not asked again', async () => {
    await linkedRunpod();
    await readingFrom(2);
    expect(await accountViewsKeptFresh()).toEqual([expect.not.objectContaining({ reading: true })]);
    expect(mockCheck).not.toHaveBeenCalled();
  });

  test('one read per account at a time: overview reads share it, "Check again" reads once more after it', async () => {
    const view = await linkedRunpod();
    await readingFrom(30);
    const answer = heldAnswer<{ balanceUsd: number }>();
    mockCheck.mockReturnValueOnce(answer.promise).mockResolvedValue({ balanceUsd: 9 });
    await Promise.all([accountViewsKeptFresh(), accountViewsKeptFresh(), accountViewsKeptFresh()]);
    await providerAsked(1);
    const checked = checkAccount(view.accountId);
    const clickedTwice = checkAccount(view.accountId);
    answer.answer({ balanceUsd: 7 });
    expect(await checked).toMatchObject({ balanceUsd: 9 });
    expect(await clickedTwice).toMatchObject({ balanceUsd: 9 });
    expect(mockCheck).toHaveBeenCalledTimes(2);
  });

  test('Docker being closed or an unexpected provider answer is a failed read, never "Not working"', async () => {
    mockCheck.mockResolvedValue({ identity: 'Docker 27.1' });
    const docker = await saveAccount({ provider: 'docker', secret: {} });
    await readingFrom(30);
    mockCheck.mockRejectedValue(FleetError.of('DOCKER_NOT_RUNNING', 'Docker is not running on this computer.'));
    await accountViewsKeptFresh();
    await waitUntil(async () => Boolean((await listAccountViews())[0].failedRead), { waitingFor: 'the failed Docker read to be stored' });
    expect((await listAccountViews())[0]).toMatchObject({ accountId: docker.accountId, status: 'linked', failedRead: { problem: { code: 'DOCKER_NOT_RUNNING' } } });

    mockCheck.mockRejectedValue(FleetError.of('PROVIDER_REFUSED', 'Modal refused to check the token.'));
    expect(await checkAccount(docker.accountId)).toMatchObject({ status: 'linked', failedRead: { problem: { code: 'PROVIDER_REFUSED' } } });
  });

  test('a refused key marks the account "Not working"', async () => {
    const view = await linkedRunpod();
    mockCheck.mockRejectedValue(FleetError.of('PROVIDER_AUTH_REJECTED', 'RunPod refused the API key.'));
    const checked = await checkAccount(view.accountId);
    expect(checked).toMatchObject({ status: 'invalid', problem: { code: 'PROVIDER_AUTH_REJECTED' } });
    expect(checked).not.toHaveProperty('failedRead');
  });

  test('a read started with the old key never overwrites a key linked meanwhile', async () => {
    mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 3 });
    const view = await saveAccount({ provider: 'runpod', secret: { apiKey: 'rpa_old_key' } });
    await readingFrom(30);
    mockCheck.mockReset();
    const oldKeyAnswer = heldAnswer<never>();
    mockCheck.mockReturnValueOnce(oldKeyAnswer.promise).mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 3 });
    await accountViewsKeptFresh();
    await providerAsked(1);

    const relinked = await saveAccount({ provider: 'runpod', secret: { apiKey: 'rpa_new_key' } });
    expect(relinked).toMatchObject({ accountId: view.accountId, status: 'linked' });
    oldKeyAnswer.refuse(FleetError.of('PROVIDER_AUTH_REJECTED', 'RunPod refused the API key.'));
    await waitUntil(async () => !(await accountViewsKeptFresh())[0].reading, { waitingFor: 'the old read to finish' });

    const [kept] = await listAccountViews();
    expect(kept).toMatchObject({ accountId: view.accountId, status: 'linked', checkedAt: relinked.checkedAt });
    expect(kept).not.toHaveProperty('problem');
    expect((await openAccount(view.accountId)).secret).toEqual({ apiKey: 'rpa_new_key' });
  });

  test('an answer without a balance keeps the last balance with its own time and the low-balance warning', async () => {
    const view = await linkedRunpod();
    const [before] = await listAccountViews();
    mockCheck.mockResolvedValue({ identity: 'owner@example.com' });
    const checked = await checkAccount(view.accountId);
    expect(checked).toMatchObject({ status: 'linked', balanceUsd: 0.69, balanceReadAt: before.balanceReadAt, problem: { code: 'PROVIDER_BALANCE_LOW' } });
    expect(Date.parse(checked.checkedAt ?? '')).toBeGreaterThanOrEqual(Date.parse(before.balanceReadAt ?? ''));
  });

  test('a failed read keeps the last reading and its time, says so, and waits a window before the next try', async () => {
    const view = await linkedRunpod();
    const oldAt = await readingFrom(30);
    mockCheck.mockRejectedValue(FleetError.of('PROVIDER_QUOTA', 'RunPod\'s limits do not allow this right now.'));
    await accountViewsKeptFresh();
    await waitUntil(async () => Boolean((await listAccountViews())[0].failedRead), { waitingFor: 'the failed read to be stored' });

    const [kept] = await accountViewsKeptFresh();
    expect(kept).toMatchObject({
      accountId: view.accountId, status: 'linked', balanceUsd: 0.69, checkedAt: oldAt, problem: { code: 'PROVIDER_BALANCE_LOW' },
      failedRead: { at: expect.any(String), problem: { code: 'PROVIDER_QUOTA' } },
    });
    expect(mockCheck).toHaveBeenCalledTimes(1);

    mockCheck.mockResolvedValue({ identity: 'owner@example.com', balanceUsd: 10.53 });
    const answered = await checkAccount(view.accountId);
    expect(answered).toMatchObject({ status: 'linked', balanceUsd: 10.53 });
    expect(answered).not.toHaveProperty('failedRead');
    expect(answered).not.toHaveProperty('problem');
  });

  test('a provider that cannot be reached by "Check again" keeps the account working with its last balance', async () => {
    const view = await linkedRunpod();
    mockCheck.mockRejectedValue(FleetError.of('PROVIDER_UNAVAILABLE', 'api.runpod.io did not answer in time.'));
    expect(await checkAccount(view.accountId)).toMatchObject({ status: 'linked', balanceUsd: 0.69, failedRead: { problem: { code: 'PROVIDER_UNAVAILABLE' } } });
  });

  test('after a machine is made or deleted the account is read again, once more after a read already running', async () => {
    const view = await linkedRunpod();
    const first = heldAnswer<{ balanceUsd: number }>();
    mockCheck.mockReturnValueOnce(first.promise).mockResolvedValue({ balanceUsd: 4.2 });
    const running = readAccountAfterChange(view.accountId);
    const afterMade = readAccountAfterChange(view.accountId);
    const afterDeleted = readAccountAfterChange(view.accountId);
    expect(afterDeleted).toBe(afterMade);
    await providerAsked(1);
    first.answer({ balanceUsd: 3 });
    expect(await running).toMatchObject({ balanceUsd: 3 });
    expect(await afterMade).toMatchObject({ balanceUsd: 4.2 });
    expect(mockCheck).toHaveBeenCalledTimes(2);
    expect((await listAccountViews())[0]).toMatchObject({ balanceUsd: 4.2 });
  });
});
