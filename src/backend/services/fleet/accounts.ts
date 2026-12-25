import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FLEET_PROVIDERS, type FleetAccountRequest, type FleetAccountStatus, type FleetErrorCode, type FleetModalProfileOffer, type FleetProblem,
  type FleetProvider, type FleetProviderAccountView,
} from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { FleetError, isFleetError, problemFrom } from './errors';
import { lastingWords } from './lastingWords';
import { listLinks } from './links';
import { readFleetFile, updateFleetFile } from './machineFiles';
import { adapterFor } from './providers';
import type { ProviderAccount, ProviderCheckResult } from './providers/types';
import { openFleetSecret, sealFleetSecret } from './sealing';
import { installState } from './store';

/**
 * Provider accounts (#1886): installation-wide in `<data>/fleet/accounts.json`. Every secret is sealed
 * (`sealing.ts`) and never leaves the server; the browser only sees `FleetProviderAccountView`.
 */

const log = createLogger('backend/services/fleet/accounts');

const FILE = 'accounts.json';
const MAX_SECRET_LENGTH = 8_192;
const CHECK_TIMEOUT_MS = 45_000;

const SECRET_FIELDS: Record<FleetProvider, { required: string[]; optional: string[] }> = {
  docker: { required: [], optional: [] },
  modal: { required: ['tokenId', 'tokenSecret'], optional: [] },
  runpod: { required: ['apiKey'], optional: [] },
  fly: { required: ['token'], optional: ['org'] },
};

const PROVIDER_NAMES: Record<FleetProvider, string> = { docker: 'Docker', modal: 'Modal', runpod: 'RunPod', fly: 'Fly.io' };

/**
 * How long a reading stays current (#1976). Reading the Fleet overview after that asks the provider again, in the
 * background; a read that failed waits the same time before the next try. RunPod's balance moves with use and
 * top-ups; Modal and Fly only say whether the key still works; Docker is asked on this computer.
 */
const FRESH_FOR_MS: Record<FleetProvider, number> = { runpod: 5 * 60_000, modal: 15 * 60_000, fly: 15 * 60_000, docker: 2 * 60_000 };

interface StoredAccount {
  accountId: string;
  provider: FleetProvider;
  label: string;
  /** `sealFleetSecret(JSON.stringify(secret))`. */
  sealedSecret: string;
  status: FleetAccountStatus;
  identity?: string;
  balanceUsd?: number;
  /** When `balanceUsd` was read; older than `checkedAt` when the last answer came without a balance. */
  balanceReadAt?: string;
  checkedAt?: string;
  problem?: FleetProblem;
  /** The last read could not reach the provider: the values above are from `checkedAt`. Cleared by the next answer. */
  failedRead?: { at: string; problem: FleetProblem };
  createdAt: string;
  /** What this same account was called here before it was removed. Its machines still name it like that. */
  formerIds?: string[];
}

type KnownAccount = Pick<StoredAccount, 'accountId' | 'provider' | 'identity'>;

interface AccountsFile {
  version: 1;
  accounts: StoredAccount[];
  /** Removed while machines made with them exist. Connecting the same account again gives FLUJO those machines back. */
  removed?: KnownAccount[];
}

function isProvider(value: unknown): value is FleetProvider {
  return typeof value === 'string' && (FLEET_PROVIDERS as readonly string[]).includes(value);
}

function checkFile(value: unknown): AccountsFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<AccountsFile>;
  if (file.version !== 1 || !Array.isArray(file.accounts)) return null;
  const valid = file.accounts.every((account) => account && typeof account.accountId === 'string' && isProvider(account.provider)
    && typeof account.sealedSecret === 'string');
  return valid ? file as AccountsFile : null;
}

const emptyFile = (): AccountsFile => ({ version: 1, accounts: [] });

const accountIn = ({ accounts }: AccountsFile, id: string): StoredAccount | undefined =>
  accounts.find(({ accountId, formerIds }) => accountId === id || formerIds?.includes(id));

function viewOf(account: StoredAccount): FleetProviderAccountView {
  return {
    accountId: account.accountId, provider: account.provider, label: account.label, status: account.status,
    ...(account.identity ? { identity: account.identity } : {}),
    ...(account.balanceUsd !== undefined ? { balanceUsd: account.balanceUsd } : {}),
    ...(account.balanceReadAt ? { balanceReadAt: account.balanceReadAt } : {}),
    ...(account.checkedAt ? { checkedAt: account.checkedAt } : {}),
    ...(account.problem ? { problem: account.problem } : {}),
    ...(account.failedRead ? { failedRead: account.failedRead } : {}),
  };
}

export async function listAccountViews(): Promise<FleetProviderAccountView[]> {
  const file = await readFleetFile(FILE, checkFile, emptyFile);
  return file.accounts.map(viewOf);
}

// ---------- The machines of an account ----------

/** The machines made with each account, also those still being made or cleaned up. */
async function machinesByAccount() {
  const { unfinishedCreations } = await import('./machines');
  const linked = (await listLinks()).flatMap(({ managed, revokedAt, localName, card }) => (managed && !revokedAt
    ? [{ accountId: managed.accountId, name: localName || card.name, machineKey: managed.resources.machineKey ?? '', resources: managed.resources }]
    : []));
  return Map.groupBy([...linked, ...await unfinishedCreations()], ({ accountId }) => accountId);
}

/** A removed account that needs no place in the list any more: it is `same` as the one that was just read, or has no machine left. */
interface Settled { accountId: string; same: boolean }

/** Which removed accounts were this one: known by their name or, where the provider gives none, by the machines this one has. */
async function settleRemoved(account: ProviderAccount, identity: string | undefined): Promise<Settled[]> {
  const { removed = [] } = await readFleetFile(FILE, checkFile, emptyFile);
  const candidates = removed.filter(({ provider }) => provider === account.provider);
  if (candidates.length === 0) return [];
  const machines = await machinesByAccount();
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const hasOneOf = async (accountId: string) => {
    for (const { machineKey, resources } of machines.get(accountId) ?? []) {
      if (await adapterFor(account.provider).holds?.(account, machineKey, resources, { signal })) return true;
    }
    return false;
  };
  const settled: Settled[] = [];
  for (const before of candidates) {
    if (!machines.has(before.accountId)) {
      settled.push({ accountId: before.accountId, same: false });
      continue;
    }
    try {
      const same = before.identity && identity ? before.identity === identity : await hasOneOf(before.accountId);
      if (same) settled.push({ accountId: before.accountId, same });
    } catch (error) {
      log.warn(`Fleet: could not see whether ${PROVIDER_NAMES[account.provider]} account ${before.accountId} is connected again; the next reading asks again`, error);
    }
  }
  return settled;
}

function withSettled(file: AccountsFile, accountId: string, settled: readonly Settled[]): AccountsFile {
  if (settled.length === 0) return file;
  const former = settled.flatMap((before) => (before.same ? [before.accountId] : []));
  return {
    ...file,
    accounts: file.accounts.map((account) => (account.accountId === accountId ? { ...account, formerIds: [...(account.formerIds ?? []), ...former] } : account)),
    removed: file.removed?.filter((account) => !settled.some((before) => before.accountId === account.accountId)),
  };
}

// ---------- Reading accounts again (#1976) ----------

interface AccountReads {
  /** The read running per account; a second caller joins it. */
  running: Map<string, Promise<FleetProviderAccountView>>;
  /** One read queued behind the running one, after a machine was made or deleted while it ran. */
  queued: Map<string, Promise<FleetProviderAccountView>>;
  /** When each account was last asked in this process, so a read that could not even be stored still waits a window. */
  askedAt: Map<string, number>;
}

const reads = () => installState<AccountReads>('account-reads', () => ({ running: new Map(), queued: new Map(), askedAt: new Map() }));

function readOnce(accountId: string): Promise<FleetProviderAccountView> {
  const state = reads();
  const current = state.running.get(accountId);
  if (current) return current;
  state.askedAt.set(accountId, Date.now());
  const running = readAndStore(accountId).finally(() => {
    if (state.running.get(accountId) === running) state.running.delete(accountId);
  });
  state.running.set(accountId, running);
  return running;
}

function lastAskedAt(account: StoredAccount): number {
  const times = [account.checkedAt, account.failedRead?.at].map((at) => (at ? Date.parse(at) : NaN)).filter(Number.isFinite);
  return Math.max(0, reads().askedAt.get(account.accountId) ?? 0, ...times);
}

function inBackground(accountId: string, read: Promise<unknown>): void {
  read.catch((error: unknown) => log.warn(`Fleet: account ${accountId} could not be read again`, error));
}

/**
 * The accounts for the Fleet overview. A reading older than its provider's window is read again in the background
 * (one read per account at a time); the answer never waits for it and says `reading` until the next overview read.
 */
export async function accountViewsKeptFresh(now = Date.now()): Promise<FleetProviderAccountView[]> {
  const { accounts } = await readFleetFile(FILE, checkFile, emptyFile);
  if (accounts.length === 0) return [];
  const machines = await machinesByAccount();
  return accounts.map((account) => {
    const state = reads();
    const names = [account.accountId, ...(account.formerIds ?? [])].flatMap((id) => machines.get(id) ?? []).map(({ name }) => name);
    const view = { ...viewOf(account), ...(names.length > 0 ? { machines: names } : {}) };
    if (!state.running.has(account.accountId) && now - lastAskedAt(account) >= FRESH_FOR_MS[account.provider]) {
      inBackground(account.accountId, readOnce(account.accountId));
    }
    return state.running.has(account.accountId) ? { ...view, reading: true } : view;
  });
}

/**
 * Reads an account again after a machine was made or deleted with it: at once, or right after a read already
 * running (which may have started before the change). Several changes during one read share the read queued after it.
 */
export function readAccountAfterChange(accountId: string): Promise<FleetProviderAccountView> {
  const state = reads();
  const current = state.running.get(accountId);
  if (!current) return readOnce(accountId);
  const queued = state.queued.get(accountId);
  if (queued) return queued;
  const next = current.catch(() => undefined).then(() => {
    state.queued.delete(accountId);
    return readOnce(accountId);
  });
  state.queued.set(accountId, next);
  return next;
}

/** Starts `readAccountAfterChange` without waiting for it; a failure is logged and kept on the account. */
export function readAccountSoon(accountId: string): void {
  inBackground(accountId, readAccountAfterChange(accountId));
}

/** The account with its secret opened, and what it was opened from. */
async function openStored(accountId: string): Promise<{ account: ProviderAccount; stored: StoredAccount }> {
  const stored = accountIn(await readFleetFile(FILE, checkFile, emptyFile), accountId);
  if (!stored) {
    throw FleetError.of('ACCOUNT_NOT_LINKED', 'This provider account is not connected here any more.', { action: 'Connect the account again: Machines, “…”, Cloud accounts.' });
  }
  const secret = JSON.parse(await openFleetSecret(stored.sealedSecret)) as Record<string, string>;
  return { account: { accountId: stored.accountId, provider: stored.provider, secret }, stored };
}

/** The account with its secret opened, for one provider call. Never sent to the browser. */
export async function openAccount(accountId: string): Promise<ProviderAccount> {
  return (await openStored(accountId)).account;
}

/** Checks a request's shape; returns the cleaned secret. */
export function cleanAccountRequest(value: unknown): { provider: FleetProvider; label?: string; secret: Record<string, string> } {
  if (!value || typeof value !== 'object') throw FleetError.of('INVALID_REQUEST', 'Send the provider and its key.');
  const request = value as Partial<FleetAccountRequest>;
  if (!isProvider(request.provider)) throw FleetError.of('INVALID_REQUEST', 'Pick Docker, Modal, RunPod or Fly.io.');
  const fields = SECRET_FIELDS[request.provider];
  const given = request.secret && typeof request.secret === 'object' ? request.secret : {};
  const secret: Record<string, string> = {};
  for (const name of [...fields.required, ...fields.optional]) {
    const raw = (given as Record<string, unknown>)[name];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string' || raw.length > MAX_SECRET_LENGTH) throw FleetError.of('INVALID_REQUEST', `The ${name} field is not valid.`);
    secret[name] = raw.trim();
  }
  const missing = fields.required.filter((name) => !secret[name]);
  if (missing.length > 0) {
    throw FleetError.of('INVALID_REQUEST', `${PROVIDER_NAMES[request.provider]} needs: ${missing.join(', ')}.`);
  }
  const label = typeof request.label === 'string' ? request.label.trim().slice(0, 80) : undefined;
  return { provider: request.provider, label: label || undefined, secret };
}

function withTimeout<T>(promise: Promise<T>, ms: number, provider: FleetProvider): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(FleetError.of('PROVIDER_UNAVAILABLE', `${PROVIDER_NAMES[provider]} did not answer the key check in time.`, {
      action: 'Check the internet connection and press "Check again" in a minute.',
    })), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** True when the provider could not be asked at all (offline, timeout, its rate limit), as opposed to a refusal. */
function couldNotAsk(error: unknown): boolean {
  return isFleetError(error) && (error.problem.code === 'PROVIDER_UNAVAILABLE' || error.problem.code === 'PROVIDER_QUOTA');
}

interface CheckOutcome { status: FleetAccountStatus; result?: ProviderCheckResult; problem?: FleetProblem }

async function runCheck(account: ProviderAccount): Promise<CheckOutcome> {
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  try {
    const result = await withTimeout(adapterFor(account.provider).check(account, { signal }), CHECK_TIMEOUT_MS + 2_000, account.provider);
    return { status: 'linked', result, problem: result.problem };
  } catch (error) {
    if (couldNotAsk(error)) return { status: 'unchecked', problem: problemFrom(error) };
    if (isFleetError(error)) return { status: 'invalid', problem: error.problem };
    return { status: 'unchecked', problem: problemFrom(error, 'PROVIDER_UNAVAILABLE') };
  }
}

function defaultLabel(provider: FleetProvider, identity?: string): string {
  return identity ? `${PROVIDER_NAMES[provider]} (${identity})` : PROVIDER_NAMES[provider];
}

/**
 * Checks the key with the provider, then saves it. A refusal is thrown with the provider's words and is not saved;
 * when the provider cannot be reached the account is saved as `unchecked` with the problem.
 */
export async function saveAccount(request: FleetAccountRequest): Promise<FleetProviderAccountView> {
  const clean = cleanAccountRequest(request);
  const accountId = clean.provider === 'docker' ? 'docker' : `acct_${randomUUID()}`;
  const account: ProviderAccount = { accountId, provider: clean.provider, secret: clean.secret };
  const outcome = await runCheck(account);
  if (outcome.status === 'invalid' && outcome.problem) throw new FleetError(outcome.problem);
  const settled = outcome.status === 'linked' ? await settleRemoved(account, outcome.result?.identity) : [];
  const sealedSecret = await sealFleetSecret(JSON.stringify(clean.secret));
  const now = new Date().toISOString();
  const view = await updateFleetFile(FILE, checkFile, emptyFile, (file) => {
    const sameIdentity = file.accounts.find(({ provider, identity }) => provider === clean.provider
      && (clean.provider === 'docker' || (outcome.result?.identity !== undefined && identity === outcome.result.identity)));
    const stored: StoredAccount = {
      accountId: sameIdentity?.accountId ?? accountId,
      provider: clean.provider,
      label: clean.label ?? sameIdentity?.label ?? defaultLabel(clean.provider, outcome.result?.identity),
      sealedSecret,
      status: outcome.status,
      ...(outcome.result?.identity ? { identity: outcome.result.identity } : {}),
      ...(outcome.result?.balanceUsd !== undefined ? { balanceUsd: outcome.result.balanceUsd, balanceReadAt: now } : {}),
      checkedAt: now,
      ...(outcome.problem ? { problem: outcome.problem } : {}),
      createdAt: sameIdentity?.createdAt ?? now,
      ...(sameIdentity?.formerIds ? { formerIds: sameIdentity.formerIds } : {}),
    };
    const accounts = sameIdentity
      ? file.accounts.map((account) => (account.accountId === sameIdentity.accountId ? stored : account))
      : [...file.accounts, stored];
    return { value: withSettled({ ...file, accounts }, stored.accountId, settled), result: viewOf(stored) };
  });
  tellChangeEverywhere('fleet');
  return view;
}

/**
 * Checks a saved account again and stores what the provider said: a read that starts after the click, right after
 * one already running. When the provider cannot be asked, the last reading (status, balance, `checkedAt`) stays and
 * `failedRead` says so.
 */
export function checkAccount(accountId: string): Promise<FleetProviderAccountView> {
  return readAccountAfterChange(accountId);
}

/** Only these answers say the saved key itself no longer works; every other failure of a read keeps the last status. */
const KEY_REFUSALS: ReadonlySet<FleetErrorCode> = new Set(['PROVIDER_AUTH_REJECTED', 'PROVIDER_PERMISSION']);

function failedReadOf(stored: StoredAccount, outcome: CheckOutcome, now: string): StoredAccount | null {
  const refusedKey = outcome.status === 'invalid' && outcome.problem && KEY_REFUSALS.has(outcome.problem.code);
  if (outcome.status === 'linked' || refusedKey) return null;
  const problem = outcome.problem ?? FleetError.of('PROVIDER_UNAVAILABLE', `${PROVIDER_NAMES[stored.provider]} could not be asked.`).problem;
  return { ...stored, failedRead: { at: now, problem } };
}

function afterRead(stored: StoredAccount, outcome: CheckOutcome, now: string): StoredAccount {
  const failed = failedReadOf(stored, outcome, now);
  if (failed) return failed;
  const { failedRead: _answered, problem: previous, ...rest } = stored;
  const balance = outcome.result?.balanceUsd;
  const keptBalanceProblem = balance === undefined && !outcome.problem && previous?.code === 'PROVIDER_BALANCE_LOW' ? previous : undefined;
  const problem = outcome.problem ?? keptBalanceProblem;
  return {
    ...rest,
    status: outcome.status,
    ...(outcome.result?.identity ? { identity: outcome.result.identity } : {}),
    ...(balance !== undefined ? { balanceUsd: balance, balanceReadAt: now } : {}),
    checkedAt: now,
    ...(problem ? { problem } : {}),
  };
}

async function readAndStore(accountId: string): Promise<FleetProviderAccountView> {
  const { account, stored: before } = await openStored(accountId);
  const outcome = await runCheck(account);
  const settled = outcome.status === 'linked' ? await settleRemoved(account, outcome.result?.identity ?? before.identity) : [];
  const now = new Date().toISOString();
  let different = false;
  const view = await updateFleetFile(FILE, checkFile, emptyFile, (file) => {
    const stored = accountIn(file, accountId);
    if (!stored) throw FleetError.of('ACCOUNT_NOT_LINKED', 'This provider account is not connected here any more.');
    if (stored.sealedSecret !== before.sealedSecret) return { value: file, result: viewOf(stored) };
    const next = afterRead(stored, outcome, now);
    different = settled.some(({ same }) => same) || lastingWords(viewOf(next)) !== lastingWords(viewOf(stored));
    const accounts = file.accounts.map((candidate) => (candidate === stored ? next : candidate));
    return { value: withSettled({ ...file, accounts }, stored.accountId, settled), result: viewOf(next) };
  });
  if (different) tellChangeEverywhere('fleet');
  return view;
}

/** Forgets an account and its key. Machines made with it stay. There is only one Docker, so nothing has to be found again. */
export async function deleteAccount(accountId: string): Promise<void> {
  const machines = await machinesByAccount();
  const isRemoved = await updateFleetFile(FILE, checkFile, emptyFile, (file) => {
    const account = file.accounts.find((candidate) => candidate.accountId === accountId);
    if (!account) return { value: file, result: false };
    const { provider, identity, formerIds = [] } = account;
    const needed = provider === 'docker' ? [] : [accountId, ...formerIds].filter((id) => machines.has(id));
    return {
      value: {
        ...file,
        accounts: file.accounts.filter((candidate) => candidate !== account),
        removed: [...(file.removed ?? []), ...needed.map((id) => ({ accountId: id, provider, identity }))],
      },
      result: true,
    };
  });
  if (!isRemoved) throw FleetError.of('ACCOUNT_NOT_LINKED', 'This provider account is not connected here.');
  tellChangeEverywhere('fleet');
}

// ---------- The local Modal login (offered for import, never sent to the browser) ----------

interface ModalLogin { tokenId: string; tokenSecret: string; source: 'environment' | 'profile'; profile?: string }

/** The few TOML forms `~/.modal.toml` uses: `[profile]` sections with `key = "value"` and `active = true`. */
export function parseModalToml(text: string): Record<string, Record<string, string | boolean>> {
  const sections: Record<string, Record<string, string | boolean>> = {};
  let current: Record<string, string | boolean> | undefined;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const section = /^\[\s*["']?([^"'\]]+?)["']?\s*\]$/.exec(line);
    if (section) {
      current = sections[section[1]] ??= {};
      continue;
    }
    const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!pair || !current) continue;
    const value = pair[2].replace(/\s+#.*$/, '').trim();
    if (value === 'true' || value === 'false') current[pair[1]] = value === 'true';
    else current[pair[1]] = value.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  return sections;
}

function modalConfigPath(): string {
  return process.env.MODAL_CONFIG_PATH?.trim() || path.join(os.homedir(), '.modal.toml');
}

async function findModalLogin(): Promise<ModalLogin | null> {
  const tokenId = process.env.MODAL_TOKEN_ID?.trim();
  const tokenSecret = process.env.MODAL_TOKEN_SECRET?.trim();
  if (tokenId && tokenSecret) return { tokenId, tokenSecret, source: 'environment' };
  let text: string;
  try {
    text = await retryTransientFileOperation(() => fs.readFile(modalConfigPath(), 'utf8'), { label: 'fleet-modal-profile' });
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return null;
    throw FleetError.of('INTERNAL', 'The local Modal login could not be read.', { detail: error instanceof Error ? error.message : String(error) });
  }
  const profiles = parseModalToml(text);
  const wanted = process.env.MODAL_PROFILE?.trim();
  const name = wanted && profiles[wanted] ? wanted
    : Object.keys(profiles).find((candidate) => profiles[candidate].active === true)
      ?? (profiles.default ? 'default' : Object.keys(profiles).length === 1 ? Object.keys(profiles)[0] : undefined);
  const profile = name ? profiles[name] : undefined;
  if (!profile || typeof profile.token_id !== 'string' || typeof profile.token_secret !== 'string') return null;
  return { tokenId: profile.token_id, tokenSecret: profile.token_secret, source: 'profile', profile: name };
}

/** Whether this computer has a Modal login FLUJO can import, and its workspace. Never returns the token. */
export async function modalProfileOffer(): Promise<FleetModalProfileOffer> {
  const login = await findModalLogin();
  if (!login) return { available: false };
  const outcome = await runCheck({ accountId: 'modal-profile', provider: 'modal', secret: { tokenId: login.tokenId, tokenSecret: login.tokenSecret } });
  const workspace = outcome.result?.identity?.replace(/^workspace /, '');
  return {
    available: outcome.status !== 'invalid',
    source: login.source,
    ...(login.profile ? { profile: login.profile } : {}),
    ...(workspace ? { workspace } : {}),
    ...(outcome.problem ? { problem: outcome.problem } : {}),
  };
}

/** Imports the local Modal login as an account, only when the person asked for it (an explicit POST). */
export async function importModalProfile(): Promise<FleetProviderAccountView> {
  const login = await findModalLogin();
  if (!login) {
    throw FleetError.of('INVALID_REQUEST', 'No Modal login was found on this computer.', {
      action: 'Run `modal token new` in a terminal, or paste a token ID and secret from Modal\'s settings.',
      href: 'https://modal.com/settings/tokens',
    });
  }
  return saveAccount({ provider: 'modal', secret: { tokenId: login.tokenId, tokenSecret: login.tokenSecret } });
}
