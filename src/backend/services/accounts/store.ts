import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  ACCOUNTS_BACKUP_FILE, ACCOUNTS_DIRECTORY, ACCOUNTS_FILE, ACCOUNTS_SCHEMA_VERSION, AUDIT_FILE, AUDIT_ROTATE_BYTES,
  SESSIONS_FILE, accountsFileSchema, auditEventSchema, sessionsFileSchema,
  type AccountsFile, type AuditEvent, type PeopleListProblem, type SessionsFile,
} from '@/shared/types/accounts';
import { getDataDir } from '@/utils/paths';
import { getWorkspacesDir } from '@/utils/workspace';
import { createLogger } from '@/utils/logger';
import { fileErrorCode, isNotThere, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import {
  SIGN_IN_NOTE_FILE, nextRevision, noteFits, parseSignInNote, peopleListProblem, signInNoteFor, type SignInNote,
} from '../../../../scripts/sign-in-note.mjs';

const log = createLogger('backend/services/accounts/store');

/**
 * Reads and writes `<data>/accounts/` (#574). The formats are fixed in
 * `src/shared/types/accounts.ts`; the rules in
 * `docs/architecture/multi-user-contracts.md`.
 *
 * Multi-user mode is opt-in. While it was never on, the only thing this module
 * does is look for three files that are not there: it reads, creates and
 * writes nothing.
 *
 * Every read checks the files' identity again, so a change made by the server
 * command line (`node bin/flujo.mjs users …`) or a restored file counts from
 * the next request on, without a restart. Writes go through one in-process
 * queue per file and replace the file atomically; `accounts.json.bak` holds
 * the last good copy and is used when the main file is missing or damaged.
 *
 * That sign-in is on is also noted beside the workspaces, see
 * `scripts/sign-in-note.mjs`. While that note says so and its list of people is
 * not there, nobody gets in, and it heals by itself once the list is back.
 */

export type AccountsState =
  /** Never turned on: a FLUJO for one person. */
  | { readonly mode: 'off'; readonly accounts: null }
  /** A valid file that says `"enabled": false`. Kept for turning the mode on again. */
  | { readonly mode: 'off'; readonly accounts: AccountsFile }
  | { readonly mode: 'on'; readonly accounts: AccountsFile }
  /** Sign-in is on, but the list of people is not there or is not the one it was turned on with. Nobody can sign in until it is back. */
  | { readonly mode: 'damaged'; readonly accounts: null; readonly problem: PeopleListProblem };

const PROBLEM_TEXTS: Readonly<Record<PeopleListProblem, string>> = {
  missing: 'The list of people of this FLUJO is missing. Until it is back, nobody can sign in.',
  damaged: 'The list of people of this FLUJO cannot be read. Until it is back, nobody can sign in.',
  other: 'The list of people that lies here is not the one sign-in was turned on with. Until the right one is back, nobody can sign in.',
};

export class AccountsDamagedError extends Error {
  readonly status = 503;
  constructor(readonly problem: PeopleListProblem) {
    super(PROBLEM_TEXTS[problem]);
    this.name = 'AccountsDamagedError';
  }
}

export class AccountsConflictError extends Error {
  readonly status = 409;
  constructor() {
    super('Someone else changed the accounts in the meantime. Reload the page and try again.');
    this.name = 'AccountsConflictError';
  }
}

export function accountsDirectory(): string {
  return path.join(getDataDir(), ACCOUNTS_DIRECTORY);
}

export function accountsFilePath(): string {
  return path.join(accountsDirectory(), ACCOUNTS_FILE);
}

function backupFilePath(): string {
  return path.join(accountsDirectory(), ACCOUNTS_BACKUP_FILE);
}

function signInNotePath(): string {
  return path.join(getWorkspacesDir(), SIGN_IN_NOTE_FILE);
}

function sessionsFilePath(): string {
  return path.join(accountsDirectory(), SESSIONS_FILE);
}

function auditFilePath(): string {
  return path.join(accountsDirectory(), AUDIT_FILE);
}

interface CachedFile<T> {
  readonly file: string;
  readonly signature: string;
  readonly value: T;
}

interface StoreGlobals {
  accounts?: CachedFile<AccountsState>;
  sessions?: CachedFile<SessionsFile>;
  chains: Map<string, Promise<unknown>>;
  /** What the log already says about these files, so that every request does not say it again. */
  reported: Set<string>;
  /** The last list that let people sign in: what runs goes on with it while the list is gone. */
  lastEnabled?: { readonly file: string; readonly accounts: AccountsFile };
  noteRepair?: Promise<void>;
}

declare global {
  var __flujo_accounts_store: StoreGlobals | undefined;
}

/** Shared by every bundle in the process (Next.js may load this module more than once, for example in the proxy). */
function globals(): StoreGlobals {
  global.__flujo_accounts_store ??= { chains: new Map(), reported: new Set() };
  return global.__flujo_accounts_store;
}

function signatureOf(stat: { ino: number; size: number; mtimeMs: number; ctimeMs: number }): string {
  return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

async function statOrNull(file: string): Promise<string | null> {
  try {
    const stat = await retryTransientFileOperation(() => fs.stat(file), { label: 'accounts-stat' });
    return stat.isFile() ? signatureOf(stat) : 'no file';
  } catch (error) {
    if (isNotThere(error)) return null;
    return `unreadable ${fileErrorCode(error)}`;
  }
}

interface WaitingFile {
  putInPlace(): Promise<void>;
  discard(): Promise<void>;
}

/** Writes a private file beside its place and flushes it, so that a full disk is met before anything has changed. */
async function writeBeside(file: string, text: string): Promise<WaitingFile> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp.${randomUUID()}`;
  const discard = () => fs.unlink(temporary).catch(() => undefined);
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await discard();
    throw error;
  }
  await handle.close();
  return {
    discard,
    putInPlace: async () => {
      try {
        await replaceFileWithRetry(temporary, file, { label: 'accounts-replace' });
      } catch (error) {
        await discard();
        throw error;
      }
    },
  };
}

/** Write a private file atomically: a temporary file next to it, flushed, then renamed over the target. */
export async function writePrivateFileAtomic(file: string, text: string): Promise<void> {
  await (await writeBeside(file, text)).putInPlace();
}

async function readText(file: string): Promise<string> {
  return retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'accounts-read' });
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readText(file));
}

async function parseAccounts(file: string): Promise<AccountsFile | 'missing' | 'unreadable'> {
  try {
    return accountsFileSchema.parse(await readJson(file));
  } catch (error) {
    if (isNotThere(error)) return 'missing';
    reportOnce(`${file} ${await statOrNull(file)}`, () => log.warn(`Could not use ${path.basename(file)}`, error));
    return 'unreadable';
  }
}

async function readSignInNote(): Promise<SignInNote | null> {
  const text = await readText(signInNotePath()).catch(error => isNotThere(error) ? null : '');
  return parseSignInNote(text);
}

const writeSignInNote = async (accounts: AccountsFile | null): Promise<WaitingFile> =>
  writeBeside(signInNotePath(), `${JSON.stringify(signInNoteFor(accounts, Date.now()))}\n`);

function stateOf(accounts: AccountsFile): AccountsState {
  return accounts.enabled ? { mode: 'on', accounts } : { mode: 'off', accounts };
}

/** The last list that let people sign in here since FLUJO started. */
function lastEnabledAccounts(): AccountsFile | undefined {
  const last = globals().lastEnabled;
  return last?.file === accountsFilePath() ? last.accounts : undefined;
}

interface PeopleOnDisk {
  readonly state: AccountsState;
  /** The list that lies there, also when it is not the one sign-in was turned on with. */
  readonly list: AccountsFile | null;
  readonly note: SignInNote | null;
}

async function readPeople(): Promise<PeopleOnDisk> {
  const [main, backup, note] = await Promise.all([parseAccounts(accountsFilePath()), parseAccounts(backupFilePath()), readSignInNote()]);
  const list = typeof main === 'object' ? main : typeof backup === 'object' ? backup : null;
  const hasAllVanished = !list && !note && lastEnabledAccounts() !== undefined;
  const problem = peopleListProblem(list, main === 'unreadable' || backup === 'unreadable', note) ?? (hasAllVanished ? 'missing' : null);
  if (problem) {
    reportOnce(`${accountsFilePath()} ${problem}`, () => log.error(`${PROBLEM_TEXTS[problem]} It belongs at ${accountsFilePath()}.`));
    return { state: { mode: 'damaged', accounts: null, problem }, list, note };
  }
  if (list && list !== main) {
    reportOnce(`${accountsFilePath()} ${list.revision}`,
      () => log.error('accounts.json is missing or damaged; using the last good copy accounts.json.bak until it is fixed.'));
  }
  return { state: list ? stateOf(list) : { mode: 'off', accounts: null }, list, note };
}

function reportOnce(what: string, say: () => void): void {
  const { reported } = globals();
  if (reported.has(what)) return;
  reported.add(what);
  say();
}

const lookForFiles = (): Promise<Array<string | null>> =>
  Promise.all([accountsFilePath(), backupFilePath(), signInNotePath()].map(statOrNull));

/** Whether anything here says that sign-in is on or was turned off on purpose. */
export async function hasSignInFiles(): Promise<boolean> {
  return (await lookForFiles()).some(signature => signature !== null);
}

/**
 * The current accounts state. A FLUJO where sign-in was never turned on costs
 * one look for three missing files and nothing else. Otherwise the parsed list
 * is reused until a file changes. A list that is not there is looked for again every time.
 * When the whole data folder is gone for a while (a drive or a network share), sign-in stays on.
 */
export async function loadAccountsState(): Promise<AccountsState> {
  const file = accountsFilePath();
  const signatures = await lookForFiles();
  if (signatures.every(signature => signature === null) && !lastEnabledAccounts()) return { mode: 'off', accounts: null };
  const signature = signatures.join('|');
  const shared = globals();
  if (shared.accounts?.file === file && shared.accounts.signature === signature) return shared.accounts.value;
  const { state, note } = await readPeople();
  if (state.mode === 'damaged') return state;
  shared.lastEnabled = state.mode === 'on' ? { file, accounts: state.accounts } : undefined;
  if (state.accounts && !noteFits(note, state.accounts)) {
    await (shared.noteRepair ??= repairSignInNote(state.accounts).finally(() => { shared.noteRepair = undefined; }));
  } else {
    shared.reported.clear();
    shared.accounts = { file, signature, value: state };
  }
  return state;
}

/** An older FLUJO kept no note, and FLUJO may have ended between the list and its note. */
async function repairSignInNote(accounts: AccountsFile): Promise<void> {
  try {
    await (await writeSignInNote(accounts)).putInPlace();
  } catch (error) {
    reportOnce(`note ${fileErrorCode(error)}`,
      () => log.warn('Could not note beside the workspaces whether sign-in is on; the next request tries again.', error));
  }
}

/** The list of a FLUJO where people sign in, `null` where they do not. Throws {@link AccountsDamagedError}. */
export function enabledAccountsOf(state: AccountsState): AccountsFile | null {
  if (state.mode === 'damaged') throw new AccountsDamagedError(state.problem);
  return state.mode === 'on' ? state.accounts : null;
}

/** The parsed file when multi-user mode is on, `null` when it is off. Throws {@link AccountsDamagedError}. */
export async function loadEnabledAccounts(): Promise<AccountsFile | null> {
  return enabledAccountsOf(await loadAccountsState());
}

/**
 * The accounts for work that runs without anybody signed in. While the list of
 * people is gone, what this FLUJO already runs goes on with exactly the rights
 * of the last list it read.
 */
export async function loadAccountsForWork(): Promise<AccountsState> {
  const state = await loadAccountsState();
  const last = lastEnabledAccounts();
  return state.mode === 'damaged' && last ? { mode: 'on', accounts: last } : state;
}

/** Run writes to one file one after another inside this process. */
const inChain = <T>(key: string, task: () => Promise<T>): Promise<T> => oneAfterTheOther(globals().chains, key, task);

export interface AccountsMutation {
  /** Refuse the write when the file has moved on from this revision (another admin page saved first). */
  readonly expectedRevision?: number;
  /** Ends the time in which nobody can sign in: goes on with the list that lies here, or starts a new one and keeps the old files. */
  readonly goOnWith?: 'the-list-here' | 'a-new-list';
}

/** What cannot be used any more stays beside it: nothing is deleted. */
async function setOldListAside(): Promise<void> {
  const moment = Date.now();
  for (const file of [accountsFilePath(), backupFilePath()]) {
    await replaceFileWithRetry(file, `${file}.old-${moment}`, { label: 'accounts-set-aside' })
      .catch(error => { if (!isNotThere(error)) throw error; });
  }
}

/**
 * Change `accounts.json`. `change` gets a copy of the current file (`null`
 * when there is none) and returns the next one. The revision goes up by one;
 * the result must pass `accountsFileSchema`, so a change can never leave a
 * file the server would refuse.
 *
 * The note beside the workspaces is written first and put in its place right
 * after the list, so a full disk changes nothing. What a sudden end in between
 * leaves, the next look repairs.
 */
export function mutateAccounts(change: (current: AccountsFile | null) => AccountsFile | Promise<AccountsFile>,
  options: AccountsMutation = {}): Promise<AccountsFile> {
  return inChain(`accounts:${accountsFilePath()}`, async () => {
    const { state, list, note } = await readPeople();
    const isLocked = state.mode === 'damaged';
    if (isLocked && !options.goOnWith) throw new AccountsDamagedError(state.problem);
    if (!isLocked && options.goOnWith) throw new AccountsConflictError();
    const current = isLocked && options.goOnWith === 'a-new-list' ? null : list;
    if (options.expectedRevision !== undefined && (current?.revision ?? 0) !== options.expectedRevision) {
      throw new AccountsConflictError();
    }
    const draft = await change(current ? structuredClone(current) : null);
    const next = accountsFileSchema.parse({ ...draft, schemaVersion: ACCOUNTS_SCHEMA_VERSION, revision: nextRevision(current, note) });
    const text = `${JSON.stringify(next, null, 2)}\n`;
    const newNote = noteFits(note, next) ? null : await writeSignInNote(next);
    let newList: WaitingFile | undefined;
    try {
      newList = await writeBeside(accountsFilePath(), text);
      if (isLocked && !current) await setOldListAside();
      await newList.putInPlace();
    } catch (error) {
      await Promise.all([newNote?.discard(), newList?.discard()]);
      throw error;
    }
    await newNote?.putInPlace().catch(error => log.warn('The next request notes beside the workspaces whether sign-in is on.', error));
    await writePrivateFileAtomic(backupFilePath(), text)
      .catch(error => log.warn('The list of people is saved, but not its copy. The next change writes both again.', error));
    return next;
  });
}

/** Notes that sign-in is meant to be off here, so that nobody is asked about it again. */
export async function noteSignInIsOff(): Promise<void> {
  await inChain(`accounts:${accountsFilePath()}`, async () => {
    const { state } = await readPeople();
    if (state.mode === 'off') await (await writeSignInNote(state.accounts)).putInPlace();
  });
}

const EMPTY_SESSIONS: SessionsFile = Object.freeze({ schemaVersion: ACCOUNTS_SCHEMA_VERSION, sessions: [] });

async function readSessionsFile(file: string): Promise<SessionsFile> {
  try {
    return sessionsFileSchema.parse(await readJson(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Losing sessions only means signing in again; the next write repairs the file.
      log.warn('sessions.json could not be read; everyone signs in again.', error);
    }
    return EMPTY_SESSIONS;
  }
}

/** The signed-in browser sessions. Reused until the file changes. */
export async function loadSessions(): Promise<SessionsFile> {
  const file = sessionsFilePath();
  const signature = await statOrNull(file);
  if (signature === null) return EMPTY_SESSIONS;
  const shared = globals();
  if (shared.sessions?.file === file && shared.sessions.signature === signature) return shared.sessions.value;
  const value = await readSessionsFile(file);
  shared.sessions = { file, signature, value };
  return value;
}

/** Change `sessions.json`. Expired sessions are dropped on every write. */
export function mutateSessions(change: (current: SessionsFile) => SessionsFile, now = Date.now()): Promise<SessionsFile> {
  return inChain(`sessions:${sessionsFilePath()}`, async () => {
    const file = sessionsFilePath();
    const current = await readSessionsFile(file);
    const changed = change(structuredClone(current));
    const next = sessionsFileSchema.parse({
      schemaVersion: ACCOUNTS_SCHEMA_VERSION,
      sessions: changed.sessions.filter(session => session.expiresAt > now),
    });
    await writePrivateFileAtomic(file, `${JSON.stringify(next)}\n`);
    const signature = await statOrNull(file);
    if (signature) globals().sessions = { file, signature, value: next };
    return next;
  });
}

/**
 * Add one line to `audit.jsonl`. Never throws and never refuses because the
 * log is big: past 10 MiB the file moves to `audit.1.jsonl` and a new one starts.
 */
export function appendAudit(event: Omit<AuditEvent, 'at'> & { at?: number }): Promise<void> {
  return inChain(`audit:${auditFilePath()}`, async () => {
    try {
      const line = `${JSON.stringify(auditEventSchema.parse({ ...event, at: event.at ?? Date.now() }))}\n`;
      const file = auditFilePath();
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const size = await fs.stat(file).then(stat => stat.size, () => 0);
      if (size + line.length > AUDIT_ROTATE_BYTES) {
        await replaceFileWithRetry(file, path.join(path.dirname(file), 'audit.1.jsonl'), { label: 'accounts-audit-rotate' });
      }
      await retryTransientFileOperation(() => fs.appendFile(file, line, { encoding: 'utf8', mode: 0o600 }), { label: 'accounts-audit-append' });
    } catch (error) {
      log.warn('Could not write the accounts audit log', error);
    }
  });
}

/** Forget cached files (tests, and after the data folder changes). */
export function resetAccountsStoreCache(): void {
  const shared = globals();
  shared.accounts = undefined;
  shared.sessions = undefined;
  shared.reported.clear();
  shared.lastEnabled = undefined;
}
