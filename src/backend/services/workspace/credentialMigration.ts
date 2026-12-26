import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, pbkdf2, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { CREDENTIAL_STORES, StorageKey } from '@/shared/types/storage';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { getDataDir } from '@/utils/paths';
import { readPlainFile } from '@/utils/readPlainFile';
import { credentialMigrationPath, isCredentialMigrationPending } from '@/utils/encryption/credentialMigrationState';
import { DEFAULT_PASSWORD, KDF_ITERATIONS, decryptLegacy, newKeyring, open, seal, unwrapKeyring, unwrapLegacyKey, wrapKeyring, type EncryptionMetadata, type Keyring } from '@/utils/encryption/format';
import { keepKeyFileCopy } from '@/utils/encryption/keyFileCopies';
import { openRecipientTransfer, sealRecipientTransfer } from '@/utils/encryption/recipientTransfer';
import { encodeOAuthValue, OAUTH_CREDENTIAL_FORMAT, readSourceOAuthValue } from '@/utils/encryption/oauthCredentialEnvelope';
import { readOperatorSecret } from '@/utils/encryption/operatorSecret';
import { getSystemSecret, normalizeRecoveryKey } from '@/utils/encryption/systemKey';
import { lockServer } from '@/utils/encryption/session';
import { transformCredentialValues, validateCredentialRecord } from './credentialTransfer';
import { assertLinkFreeFileParent, atomicWriteWithoutLinks } from './backupRestoreFs';
import { createLogger } from '@/utils/logger';
import { withWorkspaceRecoveryCapture, withWorkspaceRecoveryMutation, type WorkspaceRecoveryOperation } from './workspaceMutationGate';
import { isWorkerMode } from './workerMode';

const log = createLogger('backend/services/workspace/credentialMigration');
const PURPOSE = 'flujo:secret:v2';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const derivePlanKey = promisify(pbkdf2);
type Protection = 'passphrase' | 'operator-file';
type Entry = { before: string; after: string; beforeHash: string; afterHash: string };
type JournalBase = { workspace: string; id: string; createdAt: number; protection: Protection; entries: Record<string, Entry> };
type InventoryEntry = { store: string; present: boolean };
type Journal = JournalBase & ({ version: 1 } | { version: 2; inventory: InventoryEntry[] });
const JOURNAL_STORES: readonly string[] = [...CREDENTIAL_STORES, StorageKey.ENCRYPTION_KEY];
/** Single AI models and apps kept outside their lists: deleted ones, and ones as they were before a linked machine changed them. */
const KEPT_COPY_FOLDERS = [StorageKey.TRASH, 'machine-changes'];
const isKeptCopy = (store: string) => KEPT_COPY_FOLDERS.some(folder => store.startsWith(`${folder}/`) && /^[A-Za-z0-9-]+$/.test(store.slice(folder.length + 1)));
const KEPT_COPY_KINDS: Record<string, typeof CREDENTIAL_STORES[number]> = {
  model: StorageKey.MODELS, 'mcp-server': StorageKey.MCP_SERVERS, app: StorageKey.MCP_SERVERS, 'outside-agent': StorageKey.A2A_AGENTS,
};
// Version 1's producer attempted every one of these stores and skipped only
// ENOENT. Its omissions witness absence only for this original inventory.
// A FLUJO from before outside agents wrote version 2 for these stores too.
const LEGACY_JOURNAL_STORES: readonly string[] = ['models', 'mcp_servers', 'global_env_vars', 'registry_account', 'encryption_key'];
export type CredentialMigrationCode = 'SOURCE_INVALID' | 'SOURCE_CHANGED' | 'RECOVERY_INVALID' | 'MIGRATION_PENDING' | 'PROFILE_UNAVAILABLE';
export class CredentialMigrationError extends Error {
  constructor(readonly code: CredentialMigrationCode, readonly store?: string) {
    super(code === 'MIGRATION_PENDING' ? 'Resume or roll back the pending migration with its recovery passphrase.'
      : code === 'SOURCE_CHANGED' ? 'Credential files changed. Restore matching files from backup before resuming or rolling back.'
        : code === 'SOURCE_INVALID' ? 'Preflight failed. Restore matching metadata or repair the indicated store from a trusted backup; no source files were changed.'
          : code === 'PROFILE_UNAVAILABLE' ? 'Provide a private recovery passphrase and the independent operator mount when that profile is selected.'
            : 'Recovery journal or passphrase is invalid. Preserve the journal and restore a matching trusted backup.');
    this.name = 'CredentialMigrationError';
  }
}
export interface CredentialMigrationOptions {
  sourcePassphrase?: string;
  recoveryPassphrase: string;
  protection?: Protection;
  /** Explicit retirement for keys that may have been publicly wrapped historically. */
  retireActiveKey?: boolean;
  signal?: AbortSignal;
  /** Fault injection only; never sourced from an HTTP request. */
  checkpoint?: (step: 'journal_written' | 'record_written' | 'before_commit', store?: string) => Promise<void>;
}
export interface CredentialMigrationInventory {
  planToken: string;
  stores: Array<{ store: string; credentials: number; plaintext: number; v1: number; v2: number; failedPlaintext: number }>;
  protection: Protection;
  retireActiveKey: boolean;
  activeKeyWillChange: boolean;
}
function fileFor(store: string) { return path.join(getWorkspaceDataDir(), 'db', `${store}.json`); }
async function readFile(file: string): Promise<Buffer> {
  return readPlainFile(file, { verifyPath: () => assertLinkFreeFileParent(getDataDir(), file) });
}
async function readKeptCopies(): Promise<string[]> {
  const names = await Promise.all(KEPT_COPY_FOLDERS.map(async folder => {
    const files = await fs.readdir(path.dirname(fileFor(`${folder}/any`))).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw new CredentialMigrationError('SOURCE_INVALID', folder);
    });
    return files.filter(name => name.endsWith('.json')).map(name => `${folder}/${name.slice(0, -'.json'.length)}`);
  }));
  return names.flat().filter(isKeptCopy).sort();
}
function validateOptions(options: CredentialMigrationOptions) {
  const value = options.recoveryPassphrase;
  if (typeof value !== 'string' || value.length < 16 || Buffer.byteLength(value) > 1024 || value === DEFAULT_PASSWORD
      || !['passphrase', 'operator-file'].includes(options.protection ?? 'passphrase')
      || (options.retireActiveKey !== undefined && typeof options.retireActiveKey !== 'boolean') || isWorkerMode()) throw new CredentialMigrationError('PROFILE_UNAVAILABLE');
}
async function prepare(options: CredentialMigrationOptions, planSalt = randomBytes(16)): Promise<{ journal: Journal; inventory: CredentialMigrationInventory }> {
  validateOptions(options);
  if (await isCredentialMigrationPending()) throw new CredentialMigrationError('MIGRATION_PENDING');
  const before = new Map<string, Buffer>();
  const after = new Map<string, Buffer>();
  try {
    let metadataBytes: Buffer;
    try { metadataBytes = await readFile(fileFor(StorageKey.ENCRYPTION_KEY)); }
    catch { throw new CredentialMigrationError('SOURCE_INVALID', StorageKey.ENCRYPTION_KEY); }
    before.set(StorageKey.ENCRYPTION_KEY, metadataBytes);
    let metadata: EncryptionMetadata;
    let ring: Keyring;
    let publiclyWrapped = false;
    try {
      metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metadataBytes));
      if (!metadata || ![1, 2].includes(metadata.encryption_version)
          || (metadata.encryption_type !== undefined && !['default', 'user'].includes(metadata.encryption_type))) throw new Error();
      // A key wrapped by the system key opens with it, or with its recovery key typed as the current password.
      const sourcePassword = metadata.key_protection === 'operator-file' ? await readOperatorSecret()
        : metadata.key_protection === 'os-store'
          ? options.sourcePassphrase ? normalizeRecoveryKey(options.sourcePassphrase) : await getSystemSecret().catch(() => null)
          : metadata.encryption_type === 'user' ? options.sourcePassphrase : DEFAULT_PASSWORD;
      if (!sourcePassword) throw new Error();
      publiclyWrapped = sourcePassword === DEFAULT_PASSWORD;
      ring = metadata.encryption_version === 2 ? await unwrapKeyring(metadata, sourcePassword)
        : newKeyring(await unwrapLegacyKey(metadata, sourcePassword));
    } catch { throw new CredentialMigrationError('SOURCE_INVALID', StorageKey.ENCRYPTION_KEY); }
    const protection = options.protection ?? 'passphrase';
    const targetPassword = protection === 'operator-file' ? await readOperatorSecret() : options.recoveryPassphrase;
    if (!targetPassword) throw new CredentialMigrationError('PROFILE_UNAVAILABLE');
    // A copied public-default wrapper already exposes its active DEK. Rewrapping
    // that key cannot protect future ciphertext; retire it for all live writes.
    // Retain the v1 read key only for the declared legacy compatibility contract.
    const activeKeyWillChange = publiclyWrapped || options.retireActiveKey === true;
    const targetRing = activeKeyWillChange ? newKeyring(ring.legacyKey) : ring;
    const targetMetadata = await wrapKeyring(targetRing, 'user', targetPassword, protection);
    after.set(StorageKey.ENCRYPTION_KEY, Buffer.from(JSON.stringify(targetMetadata)));
    const stores: CredentialMigrationInventory['stores'] = [];
    for (const store of [...CREDENTIAL_STORES, ...await readKeptCopies()]) {
      options.signal?.throwIfAborted();
      let bytes: Buffer;
      try { bytes = await readFile(fileFor(store)); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        if (!isKeptCopy(store)) throw new CredentialMigrationError('SOURCE_INVALID', store);
        log.warn(`${store} cannot be read and stays as it is`);
        continue;
      }
      const count = { store, credentials: 0, plaintext: 0, v1: 0, v2: 0, failedPlaintext: 0 };
      const keptCopy = isKeptCopy(store);
      try {
        const value = validateCredentialRecord(store, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
        if (keptCopy) {
          const list = KEPT_COPY_KINDS[String((value as { kind?: unknown }).kind)];
          if (!list) continue;
          count.store = list;
        }
        before.set(store, bytes);
        const convert = async (text: string, credential: boolean): Promise<string> => {
          const ciphertext = text.startsWith('encrypted:') ? text.slice('encrypted:'.length)
            : text.startsWith('v2:') || /^[a-f0-9]{32}:[A-Za-z0-9+/]+={0,2}$/.test(text) ? text : undefined;
          if (!text || /^\$\{global:[^}]+\}$/.test(text) || (!credential && ciphertext === undefined && !text.startsWith('encrypted_failed:'))) return text;
          let plaintext: string;
          if (text.startsWith('encrypted_failed:')) { plaintext = text.slice('encrypted_failed:'.length); count.failedPlaintext++; }
          else if (ciphertext !== undefined) {
            if (ciphertext.startsWith('v2:')) { plaintext = open(ciphertext, ring.activeKey, PURPOSE); count.v2++; }
            else { if (!ring.legacyKey) throw new Error(); plaintext = decryptLegacy(ciphertext, ring.legacyKey); count.v1++; }
          } else { plaintext = text; count.plaintext++; }
          const encrypted = seal(plaintext, targetRing.activeKey, PURPOSE);
          if (open(encrypted, targetRing.activeKey, PURPOSE) !== plaintext) throw new Error();
          count.credentials++;
          return `encrypted:${encrypted}`;
        };
        const migrated = store === StorageKey.GLOBAL_ENV_VARS
          ? Object.fromEntries(await Promise.all(Object.entries(value as Record<string, unknown>).map(async ([name, item]) => {
            const converted = await transformCredentialValues(item, convert, true, 0, true);
            if (typeof converted === 'string') return [name, { value: converted, metadata: { isSecret: true } }];
            if (!converted || typeof converted !== 'object' || typeof (converted as Record<string, unknown>).value !== 'string') throw new Error();
            return [name, { ...(converted as Record<string, unknown>), metadata: { isSecret: true } }];
          }))) : await transformCredentialValues(value, convert, false, 0, true, count.store === StorageKey.MCP_SERVERS ? async (kind, stored) => {
          const sdk = await readSourceOAuthValue(kind, stored, getCurrentWorkspace(), async ciphertext => {
            if (ciphertext.startsWith('v2:')) return open(ciphertext, ring.activeKey, PURPOSE);
            if (!ring.legacyKey) throw new Error(); return decryptLegacy(ciphertext, ring.legacyKey);
          });
          const serialized = encodeOAuthValue(kind, sdk, getCurrentWorkspace());
          const ciphertext = seal(serialized, targetRing.activeKey, PURPOSE);
          if (open(ciphertext, targetRing.activeKey, PURPOSE) !== serialized) throw new Error();
          count.credentials++;
          return { format: OAUTH_CREDENTIAL_FORMAT, ciphertext };
        } : undefined);
        after.set(store, Buffer.from(JSON.stringify(migrated)));
        const row = stores.find(item => item.store === count.store);
        if (row) for (const key of ['credentials', 'plaintext', 'v1', 'v2', 'failedPlaintext'] as const) row[key] += count[key];
        else stores.push(count);
      } catch {
        if (!keptCopy) throw new CredentialMigrationError('SOURCE_INVALID', store);
        before.delete(store);
        bytes.fill(0);
        log.warn(`${store} cannot be read with the current key and stays as it is`);
      }
    }
    const entries = Object.fromEntries([...before].map(([store, bytes]) => [store, {
      before: bytes.toString('base64'), after: after.get(store)!.toString('base64'), beforeHash: hash(bytes), afterHash: hash(after.get(store)!),
    }]));
    const inventory = [...JOURNAL_STORES, ...[...before.keys()].filter(isKeptCopy)].map(store => ({ store, present: before.has(store) }));
    // The browser receives a salted, recovery-authenticated plan, never a bare
    // deterministic fingerprint of potentially plaintext legacy credentials.
    const planKey = await derivePlanKey(options.recoveryPassphrase, planSalt, KDF_ITERATIONS, 32, 'sha256');
    let planToken: string;
    try {
      const mac = createHmac('sha256', planKey).update(JSON.stringify([
        'flujo:credential-migration:plan:v3', getCurrentWorkspace(), path.resolve(getWorkspaceDataDir()), protection, options.retireActiveKey === true, inventory,
        Object.entries(entries).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([store, entry]) => [store, entry.beforeHash]),
      ])).digest();
      planToken = planSalt.toString('hex') + mac.subarray(0, 16).toString('hex');
    } finally { planKey.fill(0); }
    const journal: Journal = { version: 2, workspace: getCurrentWorkspace(), id: randomUUID(), createdAt: Date.now(), protection, entries, inventory };
    return { journal, inventory: { planToken, stores, protection, retireActiveKey: options.retireActiveKey === true, activeKeyWillChange } };
  } finally { planSalt.fill(0); for (const bytes of [...before.values(), ...after.values()]) bytes.fill(0); }
}
export async function preflightCredentialMigration(options: CredentialMigrationOptions): Promise<CredentialMigrationInventory> {
  return withWorkspaceRecoveryCapture(async () => (await prepare(options)).inventory, { signal: options.signal });
}
async function syncParent() {
  if (process.platform === 'win32') return;
  const directory = path.dirname(credentialMigrationPath());
  await assertLinkFreeFileParent(getDataDir(), path.join(directory, 'probe'));
  const before = await fs.lstat(directory, { bigint: true });
  const parent = await fs.open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await parent.stat({ bigint: true });
    if (!opened.isDirectory() || opened.dev !== before.dev || opened.ino !== before.ino
        || opened.mode !== before.mode || opened.uid !== before.uid || opened.gid !== before.gid) throw new CredentialMigrationError('SOURCE_CHANGED');
    await assertLinkFreeFileParent(getDataDir(), path.join(directory, 'probe'));
    const current = await fs.lstat(directory, { bigint: true });
    if (current.isSymbolicLink() || current.dev !== opened.dev || current.ino !== opened.ino) throw new CredentialMigrationError('SOURCE_CHANGED');
    await parent.sync();
  } finally { await parent.close(); }
}
async function validateAbsent(journal: Journal) {
  const absent = journal.version === 2 ? journal.inventory.filter(item => !item.present).map(item => item.store)
    : LEGACY_JOURNAL_STORES.filter(store => !Object.hasOwn(journal.entries, store));
  for (const store of absent) {
    const file = fileFor(store);
    try {
      await assertLinkFreeFileParent(getDataDir(), file);
      try { await fs.lstat(file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
    } catch { throw new CredentialMigrationError('SOURCE_CHANGED', store); }
    throw new CredentialMigrationError('SOURCE_CHANGED', store);
  }
}
function inventoryGuard(journal: Journal, operation: WorkspaceRecoveryOperation) {
  return async () => {
    await operation.assertOwned();
    await validateAbsent(journal);
    await operation.assertOwned();
  };
}
/** A kept copy may be deleted for good while the migration waits to go on. */
function isDeletedCopy(store: string, error: unknown): boolean {
  return isKeptCopy(store) && (error as NodeJS.ErrnoException).code === 'ENOENT';
}
async function validateCurrent(journal: Journal, exactSide?: 'before' | 'after') {
  await validateAbsent(journal);
  for (const [store, entry] of Object.entries(journal.entries)) {
    let bytes: Buffer;
    try { bytes = await readFile(fileFor(store)); }
    catch (error) {
      if (isDeletedCopy(store, error)) continue;
      throw new CredentialMigrationError('SOURCE_CHANGED', store);
    }
    try { const digest = hash(bytes); if (exactSide ? digest !== entry[`${exactSide}Hash`] : digest !== entry.beforeHash && digest !== entry.afterHash) throw new CredentialMigrationError('SOURCE_CHANGED', store); }
    finally { bytes.fill(0); }
  }
}
async function readJournal(passphrase: string): Promise<Journal> {
  let bytes: Buffer | undefined;
  let plaintext: Buffer | undefined;
  try {
    bytes = await readFile(credentialMigrationPath());
    plaintext = await openRecipientTransfer(bytes, passphrase);
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)) as Journal;
    if (!value || ![1, 2].includes(value.version) || value.workspace !== getCurrentWorkspace() || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.id)
        || !Number.isSafeInteger(value.createdAt) || !['passphrase', 'operator-file'].includes(value.protection)
        || Object.keys(value).sort().join(',') !== (value.version === 2 ? 'createdAt,entries,id,inventory,protection,version,workspace' : 'createdAt,entries,id,protection,version,workspace')
        || !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)
        || !Object.hasOwn(value.entries, StorageKey.ENCRYPTION_KEY)
        || Object.keys(value.entries).some(store => value.version === 2 ? !JOURNAL_STORES.includes(store) && !isKeptCopy(store)
          : !LEGACY_JOURNAL_STORES.includes(store))) throw new Error();
    if (value.version === 2) {
      const stores = value.inventory?.length === LEGACY_JOURNAL_STORES.length ? LEGACY_JOURNAL_STORES : JOURNAL_STORES;
      if (!Array.isArray(value.inventory) || value.inventory.length < stores.length
          || new Set(value.inventory.map(item => item?.store)).size !== value.inventory.length
          || Object.keys(value.entries).some(store => !value.inventory.some(item => item?.store === store))
          || value.inventory.some((item, index) => !item || Object.keys(item).sort().join(',') !== 'present,store'
            || (index < stores.length ? item.store !== stores[index] : !isKeptCopy(item.store)) || typeof item.present !== 'boolean'
            || item.present !== Object.hasOwn(value.entries, item.store))
          || !value.inventory.find(item => item.store === StorageKey.ENCRYPTION_KEY)?.present) throw new Error();
    }
    for (const entry of Object.values(value.entries)) {
      if (!entry || Object.keys(entry).sort().join(',') !== 'after,afterHash,before,beforeHash'
          || typeof entry.before !== 'string' || typeof entry.after !== 'string'
          || !/^[a-f0-9]{64}$/.test(entry.beforeHash) || !/^[a-f0-9]{64}$/.test(entry.afterHash)) throw new Error();
      for (const side of ['before', 'after'] as const) {
        const decoded = Buffer.from(entry[side], 'base64');
        try { if (decoded.toString('base64') !== entry[side] || hash(decoded) !== entry[`${side}Hash`]) throw new Error(); }
        finally { decoded.fill(0); }
      }
    }
    return value;
  } catch { throw new CredentialMigrationError('RECOVERY_INVALID'); }
  finally { bytes?.fill(0); plaintext?.fill(0); }
}
async function applyJournal(journal: Journal, rollback: boolean, options: CredentialMigrationOptions, operation: WorkspaceRecoveryOperation) {
  const assertInventoryOwned = inventoryGuard(journal, operation);
  await operation.assertOwned();
  await validateCurrent(journal);
  await operation.assertOwned(); // Check the entire inventory before replacing any file.
  let committed: { metadata: EncryptionMetadata; ring: Keyring } | undefined;
  if (!rollback) {
    const target = Buffer.from(journal.entries[StorageKey.ENCRYPTION_KEY].after, 'base64');
    try {
      const password = journal.protection === 'operator-file' ? await readOperatorSecret() : options.recoveryPassphrase;
      if (!password) throw new Error();
      const metadata = JSON.parse(target.toString('utf8')) as EncryptionMetadata;
      committed = { metadata, ring: await unwrapKeyring(metadata, password) };
    } catch { throw new CredentialMigrationError('PROFILE_UNAVAILABLE'); }
    finally { target.fill(0); }
  }
  const side = rollback ? 'before' : 'after';
  const stores = Object.keys(journal.entries).filter(store => store !== StorageKey.ENCRYPTION_KEY);
  stores.push(StorageKey.ENCRYPTION_KEY); // Metadata changes only after all record replacements.
  for (const store of stores) {
    await operation.assertOwned();
    if (isKeptCopy(store) && !await fs.stat(fileFor(store)).catch((error: unknown) => { if (!isDeletedCopy(store, error)) throw error; })) continue;
    const bytes = Buffer.from(journal.entries[store][side], 'base64');
    try {
      await atomicWriteWithoutLinks(getDataDir(), fileFor(store), bytes, { mode: 0o600, assertOwned: assertInventoryOwned });
      await operation.assertOwned();
      const actual = await readFile(fileFor(store));
      try { if (!actual.equals(bytes)) throw new CredentialMigrationError('SOURCE_CHANGED', store); }
      finally { actual.fill(0); }
    } finally { bytes.fill(0); }
    await operation.assertOwned();
    await options.checkpoint?.('record_written', store);
    await operation.assertOwned();
  }
  await options.checkpoint?.('before_commit');
  await operation.assertOwned();
  await validateCurrent(journal, side);
  await operation.assertOwned();
  if (JSON.stringify(await readJournal(options.recoveryPassphrase)) !== JSON.stringify(journal)) throw new CredentialMigrationError('RECOVERY_INVALID');
  await operation.assertOwned();
  const pending = credentialMigrationPath();
  await assertLinkFreeFileParent(getDataDir(), pending);
  // This single rename publishes the logical transaction; pending readers and
  // writers remain denied until every record and metadata byte is verified.
  await assertInventoryOwned();
  await fs.rename(pending, path.join(path.dirname(pending), `.credential-migration.${journal.id}.${rollback ? 'rolled-back' : 'committed'}`));
  await operation.assertOwned();
  await syncParent();
  await operation.assertOwned();
  if (committed) await keepKeyFileCopy(committed.metadata, committed.ring);
  lockServer();
  const prior = JSON.parse(Buffer.from(journal.entries[StorageKey.ENCRYPTION_KEY].before, 'base64').toString('utf8')) as EncryptionMetadata;
  return { status: rollback ? 'rolled-back' : 'committed', protection: rollback
    ? prior.key_protection ?? (prior.encryption_type === 'user' ? 'passphrase' : 'legacy-default') : journal.protection, stores: stores.length } as const;
}
export async function migrateCredentials(options: CredentialMigrationOptions, expectedPlanToken: string) {
  const capturedOptions = { ...options };
  return withWorkspaceRecoveryMutation(async operation => {
    options = capturedOptions;
    if (typeof expectedPlanToken !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPlanToken)) throw new CredentialMigrationError('SOURCE_CHANGED');
    const { journal, inventory } = await prepare(options, Buffer.from(expectedPlanToken.slice(0, 32), 'hex'));
    await operation.assertOwned();
    if (!timingSafeEqual(Buffer.from(inventory.planToken, 'hex'), Buffer.from(expectedPlanToken, 'hex'))) throw new CredentialMigrationError('SOURCE_CHANGED');
    const plaintext = Buffer.from(JSON.stringify(journal));
    let envelope: Buffer;
    try { envelope = await sealRecipientTransfer(plaintext, options.recoveryPassphrase); }
    finally { plaintext.fill(0); }
    const pending = credentialMigrationPath();
    try {
      // Coherent capture serializes registered writers across OS processes.
      if (await isCredentialMigrationPending()) throw new CredentialMigrationError('MIGRATION_PENDING');
      await atomicWriteWithoutLinks(getDataDir(), pending, envelope, { mode: 0o600, assertOwned: inventoryGuard(journal, operation) });
      await operation.assertOwned();
      await syncParent();
      await operation.assertOwned();
      const written = await readJournal(options.recoveryPassphrase);
      await operation.assertOwned();
      if (written.id !== journal.id) throw new CredentialMigrationError('RECOVERY_INVALID');
    } finally { envelope.fill(0); }
    lockServer();
    await operation.assertOwned();
    await options.checkpoint?.('journal_written');
    await operation.assertOwned();
    return applyJournal(journal, false, options, operation);
  }, { signal: options.signal });
}
/** Locks every saved key anew with this password, where the one every FLUJO starts with had them until now. */
export async function replaceDefaultPassword(password: string): Promise<void> {
  const options = { recoveryPassphrase: password };
  const { planToken } = await preflightCredentialMigration(options);
  await migrateCredentials(options, planToken);
}

export async function recoverCredentialMigration(options: CredentialMigrationOptions, rollback = false) {
  validateOptions(options);
  const capturedOptions = { ...options };
  return withWorkspaceRecoveryMutation(async operation => {
    const journal = await readJournal(capturedOptions.recoveryPassphrase);
    await operation.assertOwned();
    return applyJournal(journal, rollback, capturedOptions, operation);
  }, { signal: capturedOptions.signal });
}
