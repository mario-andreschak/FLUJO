import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FLEET_PROVIDERS, type FleetAccountRequest, type FleetAccountStatus, type FleetModalProfileOffer, type FleetProblem,
  type FleetProvider, type FleetProviderAccountView,
} from '@/shared/types/fleet';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { FleetError, isFleetError, problemFrom } from './errors';
import { listLinks } from './links';
import { readFleetFile, updateFleetFile } from './machineFiles';
import { adapterFor } from './providers';
import type { ProviderAccount, ProviderCheckResult } from './providers/types';
import { openFleetSecret, sealFleetSecret } from './sealing';

/**
 * Provider accounts (#1886): installation-wide in `<data>/fleet/accounts.json`. Every secret is sealed
 * (`sealing.ts`) and never leaves the server; the browser only sees `FleetProviderAccountView`.
 */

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

interface StoredAccount {
  accountId: string;
  provider: FleetProvider;
  label: string;
  /** `sealFleetSecret(JSON.stringify(secret))`. */
  sealedSecret: string;
  status: FleetAccountStatus;
  identity?: string;
  balanceUsd?: number;
  checkedAt?: string;
  problem?: FleetProblem;
  createdAt: string;
}

interface AccountsFile {
  version: 1;
  accounts: StoredAccount[];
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

function viewOf(account: StoredAccount): FleetProviderAccountView {
  return {
    accountId: account.accountId, provider: account.provider, label: account.label, status: account.status,
    ...(account.identity ? { identity: account.identity } : {}),
    ...(account.balanceUsd !== undefined ? { balanceUsd: account.balanceUsd } : {}),
    ...(account.checkedAt ? { checkedAt: account.checkedAt } : {}),
    ...(account.problem ? { problem: account.problem } : {}),
  };
}

export async function listAccountViews(): Promise<FleetProviderAccountView[]> {
  const file = await readFleetFile(FILE, checkFile, emptyFile);
  return file.accounts.map(viewOf);
}

/** The account with its secret opened, for one provider call. Never sent to the browser. */
export async function openAccount(accountId: string): Promise<ProviderAccount> {
  const file = await readFleetFile(FILE, checkFile, emptyFile);
  const account = file.accounts.find((candidate) => candidate.accountId === accountId);
  if (!account) {
    throw FleetError.of('ACCOUNT_NOT_LINKED', 'This provider account is not linked here any more.', { action: 'Link the account again under Fleet → Accounts.' });
  }
  const secret = JSON.parse(await openFleetSecret(account.sealedSecret)) as Record<string, string>;
  return { accountId: account.accountId, provider: account.provider, secret };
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

/** True when the provider could not be asked at all (offline, timeout), as opposed to a refusal. */
function couldNotAsk(error: unknown): boolean {
  return isFleetError(error) && error.problem.code === 'PROVIDER_UNAVAILABLE';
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
  const outcome = await runCheck({ accountId, provider: clean.provider, secret: clean.secret });
  if (outcome.status === 'invalid' && outcome.problem) throw new FleetError(outcome.problem);
  const sealedSecret = await sealFleetSecret(JSON.stringify(clean.secret));
  const now = new Date().toISOString();
  const view = await updateFleetFile(FILE, checkFile, emptyFile, (file) => {
    const sameIdentity = file.accounts.find((account) => account.provider === clean.provider
      && (clean.provider === 'docker' || (outcome.result?.identity && account.identity === outcome.result.identity)));
    const stored: StoredAccount = {
      accountId: sameIdentity?.accountId ?? accountId,
      provider: clean.provider,
      label: clean.label ?? sameIdentity?.label ?? defaultLabel(clean.provider, outcome.result?.identity),
      sealedSecret,
      status: outcome.status,
      ...(outcome.result?.identity ? { identity: outcome.result.identity } : {}),
      ...(outcome.result?.balanceUsd !== undefined ? { balanceUsd: outcome.result.balanceUsd } : {}),
      checkedAt: now,
      ...(outcome.problem ? { problem: outcome.problem } : {}),
      createdAt: sameIdentity?.createdAt ?? now,
    };
    const accounts = sameIdentity
      ? file.accounts.map((account) => (account.accountId === sameIdentity.accountId ? stored : account))
      : [...file.accounts, stored];
    return { value: { ...file, accounts }, result: viewOf(stored) };
  });
  return view;
}

/** Checks a saved account again and stores what the provider said. */
export async function checkAccount(accountId: string): Promise<FleetProviderAccountView> {
  const account = await openAccount(accountId);
  const outcome = await runCheck(account);
  const now = new Date().toISOString();
  return updateFleetFile(FILE, checkFile, emptyFile, (file) => {
    const stored = file.accounts.find((candidate) => candidate.accountId === accountId);
    if (!stored) throw FleetError.of('ACCOUNT_NOT_LINKED', 'This provider account is not linked here any more.');
    const next: StoredAccount = {
      ...stored,
      status: outcome.status,
      ...(outcome.result?.identity ? { identity: outcome.result.identity } : {}),
      ...(outcome.result?.balanceUsd !== undefined ? { balanceUsd: outcome.result.balanceUsd } : {}),
      checkedAt: now,
      problem: outcome.problem,
    };
    if (!next.problem) delete next.problem;
    return { value: { ...file, accounts: file.accounts.map((candidate) => (candidate.accountId === accountId ? next : candidate)) }, result: viewOf(next) };
  });
}

async function machinesUsing(accountId: string): Promise<string[]> {
  const links = await listLinks();
  const linked = links.filter((link) => !link.revokedAt && link.managed?.accountId === accountId).map((link) => link.card.name);
  const { creationsUsingAccount } = await import('./machines');
  const inProgress = await creationsUsingAccount(accountId);
  return [...new Set([...linked, ...inProgress])];
}

/** Forgets an account. Refused while machines made with it still exist, naming them. */
export async function deleteAccount(accountId: string): Promise<void> {
  const users = await machinesUsing(accountId);
  if (users.length > 0) {
    throw FleetError.of('ACCOUNT_IN_USE', `This account still runs ${users.length === 1 ? 'a machine' : `${users.length} machines`}: ${users.join(', ')}.`, {
      action: 'Delete those machines first (Fleet → the machine → Delete), then remove the account.',
    });
  }
  const removed = await updateFleetFile(FILE, checkFile, emptyFile, (file) => {
    const accounts = file.accounts.filter((account) => account.accountId !== accountId);
    return accounts.length === file.accounts.length ? { value: file, result: false } : { value: { ...file, accounts }, result: true };
  });
  if (!removed) throw FleetError.of('ACCOUNT_NOT_LINKED', 'This provider account is not linked here.');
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
