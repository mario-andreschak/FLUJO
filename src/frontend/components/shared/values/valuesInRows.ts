import { MASKED_API_KEY, MASKED_STRING } from '@/shared/types/constants';
import type { EnvVarValue } from '@/shared/types/mcp';
import { isSecretEnvVar } from '@/utils/shared/common';
import { isSecretHeaderKey } from '@/utils/shared/common';

export type Values = Record<string, EnvVarValue>;
export type SavedValues = Record<string, { value: string; metadata: { isSecret: boolean } }>;

/** Where the values go: into the program an app runs as, or along with every request to its address. */
export type ValuePlace = 'env' | 'headers';

export interface ValueRow {
  id: string;
  name: string;
  value: string;
  isSecret: boolean;
  /** The name it is stored under. A new row has none. */
  storedName?: string;
  /** Stands for a stored secret nobody is shown. It stays until another value is typed. */
  kept?: string;
  /** The secret was made readable, so its value has to be typed again. */
  isLost?: boolean;
}

/** What a save changes besides the values: names that are gone, and new names with the one each was stored under. */
export interface ValueChanges {
  removed: string[];
  renames: Record<string, string>;
}

export type RowProblem = 'invalidName' | 'nameNeeded' | 'duplicateName';

const SHARED = /^\$\{global:([A-Za-z0-9_.-]+)\}$/;
const NAMES: Record<ValuePlace, RegExp> = { env: /^[A-Za-z0-9_]+$/, headers: /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/ };
const LOOKS_SECRET: Record<ValuePlace, (name: string) => boolean> = { env: isSecretEnvVar, headers: isSecretHeaderKey };

export const sharedValue = (name: string): string => `\${global:${name}}`;
/** The shared value a row uses instead of one of its own. */
export const sharedNameIn = (value: string): string | undefined => SHARED.exec(value)?.[1];

function maskOf(value: string): string | undefined {
  if (value === MASKED_API_KEY || value === MASKED_STRING) return value;
  return value.startsWith('encrypted:') || value.startsWith('encrypted_failed:') ? MASKED_STRING : undefined;
}

export function rowsOf(values: Values, place: ValuePlace): ValueRow[] {
  return Object.entries(values).map(([name, raw]) => {
    const { value, isSecret } = typeof raw === 'string'
      ? { value: raw, isSecret: LOOKS_SECRET[place](name) }
      : { value: raw.value, isSecret: raw.metadata.isSecret };
    const kept = maskOf(value);
    return { id: name, name, value: kept ? '' : value, isSecret, storedName: name, ...(kept ? { kept } : {}) };
  });
}

export function named(row: ValueRow, name: string, place: ValuePlace): ValueRow {
  return { ...row, name, isSecret: row.isSecret || LOOKS_SECRET[place](name) };
}

export function withSecrecy({ kept, ...row }: ValueRow, isSecret: boolean): ValueRow {
  if (isSecret) return { ...row, ...(kept ? { kept } : {}), isSecret, isLost: false };
  return { ...row, isSecret, isLost: kept !== undefined && !row.value };
}

/** Rows become one object by name, so a value without a name or a second one with the same name would be lost. */
export function problemOf(rows: readonly ValueRow[], row: ValueRow, place: ValuePlace): RowProblem | undefined {
  const { name, value } = row;
  if (!name) return value ? 'nameNeeded' : undefined;
  if (!NAMES[place].test(name)) return 'invalidName';
  return rows.some(other => other !== row && other.name === name) ? 'duplicateName' : undefined;
}

export function valuesOf(rows: readonly ValueRow[]): SavedValues {
  return Object.fromEntries(rows.filter(({ name }) => name)
    .map(({ name, value, kept, isSecret }) => [name, { value: value || kept || '', metadata: { isSecret } }]));
}

export function changesBetween(stored: Values, rows: readonly ValueRow[]): ValueChanges {
  const isStillThere = new Set(rows.flatMap(({ name, storedName }) => [name, storedName ?? '']));
  return {
    removed: Object.keys(stored).filter(name => !isStillThere.has(name)),
    renames: Object.fromEntries(rows
      .filter(({ name, storedName }) => name && storedName && name !== storedName)
      .map(({ name, storedName }) => [name, storedName!])),
  };
}
