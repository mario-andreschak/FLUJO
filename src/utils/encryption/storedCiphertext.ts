import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { CREDENTIAL_STORES, StorageKey } from '@/shared/types/storage';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { decryptLegacy, open, SECRET_PURPOSE, type Keyring } from './format';

/**
 * Stored secrets are `encrypted:` values or bare v2 envelopes such as OAuth
 * tokens and MCP task payloads (see `seal` in ./format).
 */
const CIPHERTEXT = /"encrypted:|v2:[0-9a-f]{24}:[0-9a-f]{32}:/;
const VALUES = /"(?:encrypted:)?(v2:[0-9a-f]{24}:[0-9a-f]{32}:[A-Za-z0-9+/=]*)"|"encrypted:([0-9a-f]{32}:[A-Za-z0-9+/=]+)"/g;
/** Longer than the longest marker, so a marker split between two reads is still found. */
const CARRY = 96;
/** Lock checks run often; a fixed or removed file is noticed within this time. */
const RECHECK_MS = 30_000;

interface Check { checkedAt: number; result: Promise<string | null> }

declare global {
  var __flujo_stored_ciphertext_checks: Map<string, Check> | undefined;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function fileHoldsCiphertext(file: string): Promise<boolean> {
  let carry = '';
  try {
    for await (const chunk of createReadStream(file, { highWaterMark: 64 * 1024 })) {
      const text = carry + (chunk as Buffer).toString('latin1');
      if (CIPHERTEXT.test(text)) return true;
      carry = text.slice(-CARRY);
    }
    return false;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/** The key file, also a damaged or half-written one, holds a key and nothing the person saved. */
const isKeyFile = (name: string) => name.startsWith(`${StorageKey.ENCRYPTION_KEY}.json`);

/** Every file with an encrypted secret; those right in the folder, where the settings are, come before its subfolders. */
async function* filesWithCiphertext(directory: string): AsyncGenerator<string> {
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (missing(error)) return; throw error; }
  // Dirent types come from lstat, so links are neither files nor directories here.
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isFile() && !isKeyFile(entry.name) && await fileHoldsCiphertext(target)) yield target;
  }
  for (const entry of entries) if (entry.isDirectory()) yield* filesWithCiphertext(path.join(directory, entry.name));
}

async function search(db: string): Promise<string | null> {
  for await (const file of filesWithCiphertext(db)) return path.relative(path.dirname(db), file).split(path.sep).join('/');
  return null;
}

async function secretsIn(file: string): Promise<string[]> {
  const text = await fs.readFile(file, 'utf8').catch((error: unknown) => { if (missing(error)) return ''; throw error; });
  return [...text.matchAll(VALUES)].map(([, current, legacy]) => current ?? legacy);
}

function opened(secret: string, ring: Keyring): string | undefined {
  try {
    if (secret.startsWith('v2:')) return open(secret, ring.activeKey, SECRET_PURPOSE);
    return ring.legacyKey ? decryptLegacy(secret, ring.legacyKey) : undefined;
  } catch { return undefined; }
}

const opens = (secret: string, ring: Keyring) => opened(secret, ring) !== undefined;

/**
 * Whether these keys belong to what this workspace has saved. The old format proves nothing by one value that opens, so
 * where nothing newer is saved, all of them have to open.
 */
export async function opensStoredSecret(ring: Keyring): Promise<boolean> {
  let areAllOld = true;
  let doAllOpen = true;
  let isAnything = false;
  for await (const file of filesWithCiphertext(getWorkspaceDbDir())) {
    for (const secret of await secretsIn(file)) {
      const isOld = !secret.startsWith('v2:');
      const isOpen = opens(secret, ring);
      if (!isOld && isOpen) return true;
      isAnything = true;
      areAllOld &&= isOld;
      doAllOpen &&= isOpen;
    }
  }
  return isAnything && areAllOld && doAllOpen;
}

/** What stands in the place of a key for an AI on this computer, which takes any. */
const NO_REAL_KEY = 'ollama';

/** About the saved keys and passwords of AI models, apps and shared values, with these keys or with none. */
export async function lookAtSecrets(ring: Keyring | null): Promise<{ isAnyLost: boolean; isAnyReal: boolean }> {
  const stores = await Promise.all(CREDENTIAL_STORES.map(store => secretsIn(path.join(getWorkspaceDbDir(), `${store}.json`))));
  const values = stores.flat().map(secret => ring ? opened(secret, ring) : undefined);
  return {
    isAnyLost: values.includes(undefined),
    isAnyReal: values.some(value => value !== undefined && value !== NO_REAL_KEY),
  };
}

/**
 * The first file in the current workspace's db folder that holds an encrypted
 * secret (for example `db/models.json`), or null when nothing is encrypted.
 * Pass `fresh` before an irreversible step such as creating a new key.
 */
export function findStoredCiphertext(options: { fresh?: boolean } = {}): Promise<string | null> {
  const db = getWorkspaceDbDir();
  if (options.fresh) return search(db);
  const checks = global.__flujo_stored_ciphertext_checks ??= new Map();
  const now = Date.now();
  for (const [key, check] of checks) if (now - check.checkedAt >= RECHECK_MS) checks.delete(key);
  const cached = checks.get(db);
  if (cached) return cached.result;
  const check: Check = { checkedAt: now, result: search(db) };
  checks.set(db, check);
  check.result.catch(() => { if (checks.get(db) === check) checks.delete(db); });
  return check.result;
}
