import cloneDeep from 'lodash/cloneDeep';
import escapeRegExp from 'lodash/escapeRegExp';
import get from 'lodash/get';
import isEqual from 'lodash/isEqual';
import isPlainObject from 'lodash/isPlainObject';
import omit from 'lodash/omit';
import pick from 'lodash/pick';
import set from 'lodash/set';
import unset from 'lodash/unset';
import { keyDestinationName, type KeyDestination } from '@/shared/types/model/keyDestination';
import { SECRET_PLACEHOLDER_REGEX } from '@/shared/types/package/constants';
import type { KeptAgent, KeptSettings, SettingPath } from '@/shared/types/package/install';

export type Settings = Record<string, unknown>;

/** A setting of the person that stays although the package now says something else. */
export interface KeptSetting {
  path: SettingPath;
  /** Nobody knows how an earlier version of the package had set it, so nobody knows whether the person changed it. */
  unknown?: true;
}

const isSettings = (value: unknown): value is Settings => isPlainObject(value);
/** A value of an app that is saved with whether it is a secret. It is one setting. */
const isMarked = (value: unknown): value is Settings => isSettings(value) && 'value' in value && isSettings(value.metadata);
const isGroup = (value: unknown): value is Settings => isSettings(value) && !isMarked(value);
const plain = (value: unknown): unknown => isMarked(value) ? value.value : value;
/** What decides where an app or AI sends its key. */
const DESTINATION: readonly string[] = ['serverUrl', 'websocketUrl', 'provider', 'adapter', 'baseUrl'];
/** A text of the package with a key in it is written anew by each update, because the key is typed each time. */
export const holdsKey = (value: unknown): boolean => JSON.stringify(value ?? null).includes('{{secret.');
const fits = (text: unknown, template: string): boolean => typeof text === 'string' && new RegExp(`^${
  template.replace(SECRET_PLACEHOLDER_REGEX, '\0').split('\0').map(escapeRegExp).join('[^]*')
}$`).test(text);
const isBlank = (value: unknown): boolean => value === undefined || value === '';

/** Whether `here` has everything that `wanted` says. What was added to it does not count. */
export function has(here: unknown, wanted: unknown): boolean {
  const [one, other] = [plain(here), plain(wanted)];
  if (isBlank(one) && isBlank(other)) return true;
  if (typeof other === 'string' && holdsKey(other)) return fits(one, other);
  if (isSettings(one) && isSettings(other)) return Object.keys(other).every((name) => has(one[name], other[name]));
  return isEqual(one, other);
}

const withoutGone = (settings: Settings): Settings => Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
const keysOf = (...all: unknown[]): string[] => [...new Set(all.flatMap((value) => isSettings(value) ? Object.keys(value) : []))];

/** Settings that only work together. */
export interface Together {
  /** When one of them stays as the person had it, all of them do. */
  decide: readonly string[];
  /** They describe what the others decide. Those of the package say nothing about what the person chose instead. */
  follow?: readonly string[];
  /** They also stay when the person changed one of them and the package another. */
  asOne?: true;
}

/** What an update leaves behind: the settings to save, and what stays as the person had it. */
export interface TakenOver<Saved extends object = Settings> {
  settings: Partial<Saved>;
  kept: KeptSetting[];
  /** Of the settings that only work together, those the package has otherwise. All of them stay when one of them does. */
  stays: string[];
}

/**
 * Brings what the package itself changed since its last version, and keeps what the
 * person changed since then: `before` is what the package had set, `now` what it sets,
 * `saved` what is there. Where both changed the same setting, that of the person stays,
 * and what only works `together` with it. A setting that is gone comes back as
 * undefined, so that saving removes it.
 */
export function takeOver<Saved extends object>(before: Settings | undefined, now: Settings, saved: Saved, { decide, follow = [], asOne }: Together = { decide: [] }): TakenOver<Saved> {
  const here = saved as Settings;
  const kept: KeptSetting[] = [];
  const merge = (was: unknown, wanted: unknown, is: unknown, path: SettingPath): unknown => {
    const isSameKind = (other: Settings) => path.length > 1 || (wanted as Settings).type === other.type;
    if (isGroup(wanted) && isGroup(is) && isSameKind(is)) {
      const own = isGroup(was) && isSameKind(was) ? was : {};
      return withoutGone({ ...is, ...Object.fromEntries(keysOf(wanted, own).map((key) => [key, merge(own[key], wanted[key], is[key], [...path, key])])) });
    }
    if (Array.isArray(wanted) && Array.isArray(is) && wanted.length === is.length && (!Array.isArray(was) || was.length === is.length)) {
      return is.map((value, index) => merge(Array.isArray(was) ? was[index] : undefined, wanted[index], value, [...path, String(index)]));
    }
    if (has(is, wanted)) return holdsKey(wanted) ? wanted : is;
    const known = was !== undefined;
    if (known ? has(is, was) : isBlank(is)) return wanted;
    if (known && isEqual(plain(was), plain(wanted))) return is;
    kept.push({ path, ...(known ? {} : { unknown: true as const }) });
    return is;
  };
  const settings = Object.fromEntries(Object.keys(now).map((name) => [name, merge(before?.[name], now[name], here[name], [name])]));
  const differs = (name: string) => name in now && !has(here[name], now[name]);
  const isKept = (name: string) => kept.some(({ path: [first] }) => first === name);
  if (asOne && before && decide.some((name) => differs(name) && !isEqual(before[name], now[name]))) {
    kept.push(...decide.filter((name) => differs(name) && !has(here[name], before[name]) && !isKept(name)).map((name) => ({ path: [name] as SettingPath })));
  }
  if (!decide.some((name) => name in now && !has(settings[name], now[name]))) return { settings: settings as Partial<Saved>, kept, stays: [] };
  const isWholeKept = decide.some(isKept);
  return {
    settings: omit(settings, isWholeKept ? [...decide, ...follow] : follow) as Partial<Saved>,
    kept: kept.filter(({ path: [name] }) => !follow.includes(name)),
    stays: isWholeKept ? [...decide, ...follow].filter(differs) : [],
  };
}

export const settingAt = (settings: Settings, path: SettingPath): unknown => get(settings, path);

/** `settings` with these values, as the change to save: only what was touched, whole. */
export function withSettings(settings: Settings, values: ReadonlyArray<{ path: SettingPath; value: unknown }>): Settings {
  const changed = cloneDeep(pick(settings, values.map(({ path: [name] }) => name)));
  for (const { path, value } of values) {
    if (value === undefined && path.length > 1) unset(changed, path);
    else set(changed, path, value);
  }
  return changed;
}

type Part = Pick<KeptSettings, 'type' | 'id' | 'name'>;
type StoredPart = { type: Part['type'] | 'flow'; id: string };

export interface KeptChange {
  name: string;
  /** `mine` is what the person had when the package's was taken. */
  fields: Array<{ path: SettingPath; package?: unknown; mine?: { value?: unknown } }>;
  /** The key an AI had before it got the address of the package. A saved key goes to no other address. */
  key?: unknown;
  /** The app still is the one of the version before. */
  oldApp?: true;
  /** What the record said while the app was the one of the version before. */
  before?: { version: string; packaged?: Settings };
}

export const partKey = ({ type, id }: StoredPart): string => `${type}:${id}`;

/** The address the settings of the package lead to, when taking them changes it. */
function newAddress(type: Part['type'], changed: readonly string[], { serverUrl, websocketUrl, ...ai }: Settings): string | undefined {
  if (!changed.some((name) => DESTINATION.includes(name))) return undefined;
  const url = serverUrl ?? websocketUrl;
  if (type === 'server') return typeof url === 'string' ? keyDestinationName({ baseUrl: url }) : undefined;
  return keyDestinationName(ai as KeyDestination) || undefined;
}

/** What one install or update leaves in the record of the package, so that the next one can tell who changed what. */
export class PackageChanges {
  readonly packaged: Record<string, Settings>;
  readonly kept: Record<string, KeptChange> = {};
  readonly told: KeptSettings[] = [];
  readonly agentsSavedAt: Record<string, number>;
  readonly agents: KeptAgent[] = [];

  constructor(packaged?: Record<string, Settings>, agentsSavedAt?: Record<string, number>) {
    this.packaged = { ...packaged };
    this.agentsSavedAt = { ...agentsSavedAt };
  }

  before(part: StoredPart): Settings | undefined {
    return this.packaged[partKey(part)];
  }

  /** What the package sets now. A setting it no longer has goes too. */
  now(part: StoredPart, settings: Settings): Settings {
    return { ...Object.fromEntries(Object.keys(this.before(part) ?? {}).map((name) => [name, undefined])), ...settings };
  }

  remember(part: StoredPart & { name: string }, now: Settings): void;
  remember(part: Part, now: Settings, taken?: Pick<TakenOver, 'kept' | 'stays'>, values?: Settings, oldApp?: boolean): void;
  remember(part: StoredPart & { name: string }, now: Settings, { kept, stays }: Pick<TakenOver, 'kept' | 'stays'> = { kept: [], stays: [] }, values = now, oldApp = false): void {
    this.packaged[partKey(part)] = { ...this.before(part), ...now };
    if (kept.length === 0 || part.type === 'flow') return;
    const { type, id, name } = part;
    const paths: SettingPath[] = [...kept.map(({ path }) => path).filter(([first]) => !stays.includes(first)), ...stays.map((first): SettingPath => [first])];
    const fields = paths.map((path) => ({ path, package: settingAt(values, path) }));
    const isWholeTakeable = !holdsKey(pick(values, stays));
    const takeable = fields.filter((field) => !holdsKey(field.package) && (isWholeTakeable || !stays.includes(field.path[0])));
    if (takeable.length > 0 || oldApp) this.kept[partKey(part)] = { name, fields: takeable, ...(oldApp ? { oldApp } : {}) };
    const address = newAddress(type, takeable.map(({ path: [first] }) => first), values);
    this.told.push({
      type, id, name, canTake: takeable.length > 0,
      ...(address ? { address } : {}),
      changed: kept.filter(({ unknown }) => !unknown).map(({ path }) => path),
      unknown: kept.filter(({ unknown }) => unknown).map(({ path }) => path),
    });
  }
}
