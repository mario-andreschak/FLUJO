import { appsKeepingSharedValues } from '@/backend/services/mcp/launchChange';
import { startWaitingApps } from '@/backend/services/mcp/startWaitingApps';
import { stableStringify } from '@/backend/services/sharedItems/kinds';
import { valuesChanged } from '@/backend/services/sharedValues/agreedPlaces';
import { identityDigest } from '@/backend/utils/identityDigest';
import { MASKED_API_KEY, MASKED_STRING } from '@/shared/types/constants';
import { StorageKey } from '@/shared/types/storage';
import type { ShownValue, ShownValues } from '@/shared/types/storage/globalValues';
import { isRecord } from '@/shared/utils/records';
import {
  decryptWithPassword, encryptWithPassword, initializeDefaultEncryption, isEncryptionInitialized,
} from '@/utils/encryption/secure';
import { createLogger } from '@/utils/logger';
import { isSecretEnvVar } from '@/utils/shared/common';
import { inItemTurn, loadItem } from '@/utils/storage/backend';

const log = createLogger('backend/services/globalValues');

interface StoredValue {
  value: string;
  metadata: { isSecret: boolean };
}
type StoredValues = Record<string, StoredValue>;

export interface ValueChanges {
  /** New values by name, as `{ value, metadata: { isSecret } }` or just the text. A masked one changes nothing. */
  set?: Record<string, unknown>;
  remove?: readonly string[];
  /** A new name with the one its masked value is stored under. The old name stays, because agents and apps may use it. */
  renames?: Record<string, string>;
  /** The revision of each value the person saw, `null` for a name that was free. Only named ones are compared. */
  seen?: Record<string, unknown>;
}

export type ValuesOutcome =
  | { status: 'saved'; values: ShownValues }
  | { status: 'changed-meanwhile'; current: Record<string, ShownValue | null> }
  | { status: 'apps-start-with-it'; apps: string[] }
  | { status: 'nothing-to-rename'; from: string; to: string };

const isMask = (value: string) => value === MASKED_API_KEY || value === MASKED_STRING;
const isEncrypted = (value: string) => value.startsWith('encrypted:') || value.startsWith('encrypted_failed:');
const revisionOf = (stored: StoredValue) => identityDigest(stableStringify(stored)).slice(0, 32);

const isStored = (entry: unknown): entry is StoredValue =>
  isRecord(entry) && typeof entry.value === 'string' && isRecord(entry.metadata) && typeof entry.metadata.isSecret === 'boolean';

/** Values saved long ago are plain texts under their names. */
async function readStored(): Promise<StoredValues> {
  const saved = await loadItem<Record<string, unknown>>(StorageKey.GLOBAL_ENV_VARS, {});
  if (Object.values(saved).every(isStored)) return { ...saved } as StoredValues;
  return Object.fromEntries(Object.entries(saved).map(([name, value]) => [name, {
    value: value as string,
    metadata: { isSecret: isSecretEnvVar(name) || (typeof value === 'string' && isEncrypted(value)) },
  }]));
}

async function shown(stored: StoredValue, includeSecrets = false): Promise<ShownValue> {
  const { metadata: { isSecret } } = stored;
  const text = stored.value || '';
  const value = includeSecrets && text.startsWith('encrypted:')
    ? await decryptWithPassword(text.slice('encrypted:'.length)) || ''
    : isEncrypted(text) ? MASKED_API_KEY : text;
  return { value, metadata: { isSecret }, revision: revisionOf(stored) };
}

async function allShown(stored: StoredValues, includeSecrets = false): Promise<ShownValues> {
  return Object.fromEntries(await Promise.all(
    Object.entries(stored).map(async ([name, value]) => [name, await shown(value, includeSecrets)] as const),
  ));
}

export async function readGlobalValues(includeSecrets: boolean): Promise<ShownValues> {
  return allShown(await readStored(), includeSecrets);
}

export async function readGlobalValue(name: string, includeSecrets: boolean): Promise<ShownValue | undefined> {
  const stored = await readStored();
  return Object.hasOwn(stored, name) ? shown(stored[name], includeSecrets) : undefined;
}

async function encrypted(value: string): Promise<string> {
  try {
    if (!await isEncryptionInitialized() && !await initializeDefaultEncryption()) throw new Error('Encryption initialization failed');
    const text = await encryptWithPassword(value);
    if (!text) throw new Error('Encryption failed');
    return `encrypted:${text}`;
  } catch {
    // Crypto errors may include their input. Keep both responses and logs free of it.
    throw new Error('Environment variable encryption failed. Unlock this workspace and retry; no variables were saved.');
  }
}

function typed(name: string, data: unknown): StoredValue {
  const { value, metadata } = isRecord(data) && 'value' in data ? data : { value: data, metadata: undefined };
  return {
    value: String(value || ''),
    metadata: { isSecret: isRecord(metadata) && typeof metadata.isSecret === 'boolean' ? metadata.isSecret : isSecretEnvVar(name) },
  };
}

/**
 * Changes some values and leaves all others as they are saved by then. Whoever saves at the same moment waits. When
 * something the person changed looks different by now than they saw it, nothing is saved and they are asked.
 */
export async function changeGlobalValues({ set = {}, remove = [], renames = {}, seen = {} }: ValueChanges): Promise<ValuesOutcome> {
  const values = new Map<string, StoredValue>();
  const copies = new Map<string, { from: string; isSecret: boolean }>();
  for (const [name, data] of Object.entries(set)) {
    const { value, metadata } = typed(name, data);
    const from = renames[name];
    if (!isMask(value)) {
      const isOwnSecret = metadata.isSecret && value && !value.startsWith('${global:');
      values.set(name, { value: isOwnSecret ? await encrypted(value) : value, metadata });
    } else if (typeof from === 'string' && from && from !== name) {
      copies.set(name, { from, isSecret: metadata.isSecret });
    }
  }

  return inItemTurn(StorageKey.GLOBAL_ENV_VARS, async (save): Promise<ValuesOutcome> => {
    const stored = await readStored();
    const next = { ...stored };
    for (const name of remove) if (!Object.hasOwn(set, name)) delete next[name];
    for (const [name, { from, isSecret }] of copies) {
      if (!Object.hasOwn(stored, from)) return { status: 'nothing-to-rename', from, to: name };
      const original = stored[from];
      next[name] = { ...original, metadata: { isSecret: isSecret || original.metadata.isSecret || isEncrypted(original.value) } };
    }
    for (const [name, value] of values) next[name] = value;

    const isAsItWas = (name: string) => (Object.hasOwn(stored, name) ? revisionOf(stored[name]) : null) === seen[name];
    const isSameNow = (name: string) => stableStringify(stored[name]) === stableStringify(next[name]);
    const changedMeanwhile = Object.keys(seen).filter(name => !isSameNow(name) && !isAsItWas(name));
    if (changedMeanwhile.length > 0) {
      const current = changedMeanwhile.map(async name =>
        [name, Object.hasOwn(stored, name) ? await shown(stored[name]) : null] as const);
      return { status: 'changed-meanwhile', current: Object.fromEntries(await Promise.all(current)) };
    }
    if (stableStringify(stored) !== stableStringify(next)) {
      const apps = await appsKeepingSharedValues(stored, next);
      if (apps.length > 0) return { status: 'apps-start-with-it', apps };
      await valuesChanged({
        typed: Object.keys(next).filter(name => next[name].value !== stored[name]?.value),
        renamed: new Map([...copies].map(([name, { from }]) => [name, from])),
        removed: Object.keys(stored).filter(name => !Object.hasOwn(next, name)),
      });
      await save(next);
      void startWaitingApps(stored, next).catch(error => log.warn('Apps that waited for a value start with their next use', error));
    }
    return { status: 'saved', values: await allShown(next) };
  });
}
