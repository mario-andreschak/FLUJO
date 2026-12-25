import escapeRegExp from 'lodash/escapeRegExp';
import isEqual from 'lodash/isEqual';
import isPlainObject from 'lodash/isPlainObject';
import { SECRET_PLACEHOLDER_REGEX } from '@/shared/types/package/constants';
import type { KeptSettings, SettingPath } from '@/shared/types/package/install';

export type Settings = Record<string, unknown>;

/** A setting of the person that stays although the package now says something else. */
export interface KeptSetting {
  path: SettingPath;
  /** Nobody knows how an earlier version of the package had set it, so nobody knows whether the person changed it. */
  unknown?: true;
}

const isSettings = (value: unknown): value is Settings => isPlainObject(value);
const plain = (value: unknown): unknown => isSettings(value) && 'value' in value ? value.value : value;
/** A text of the package with a key in it is written anew by each update, because the key is typed each time. */
export const holdsKey = (value: unknown): boolean => JSON.stringify(value ?? null).includes('{{secret.');
const fits = (text: unknown, template: string): boolean => typeof text === 'string' && new RegExp(`^${
  template.replace(SECRET_PLACEHOLDER_REGEX, '\0').split('\0').map(escapeRegExp).join('[^]*')
}$`).test(text);
const isBlank = (value: unknown): boolean => value === undefined || value === '';

/** Whether `here` has everything that `wanted` says. What was added to it does not count. */
function has(here: unknown, wanted: unknown): boolean {
  const [one, other] = [plain(here), plain(wanted)];
  if (isBlank(one) && isBlank(other)) return true;
  if (typeof other === 'string' && holdsKey(other)) return fits(one, other);
  if (isSettings(one) && isSettings(other)) return Object.keys(other).every((name) => has(one[name], other[name]));
  return isEqual(one, other);
}

const withoutGone = (settings: Settings): Settings => Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
const keysOf = (...all: unknown[]): string[] => [...new Set(all.flatMap((value) => isSettings(value) ? Object.keys(value) : []))];

/**
 * Brings what the package itself changed since its last version, and keeps what the
 * person changed since then: `before` is what the package had set, `now` what it sets,
 * `saved` what is there. Where both changed the same setting, that of the person stays.
 * A setting that is gone comes back as undefined, so that saving removes it.
 */
export function takeOver<Saved extends object>(before: Settings | undefined, now: Settings, saved: Saved): { settings: Partial<Saved>; kept: KeptSetting[] } {
  const here = saved as Settings;
  const kept: KeptSetting[] = [];
  const choose = (was: unknown, wanted: unknown, is: unknown, path: SettingPath): unknown => {
    if (has(is, wanted)) return holdsKey(wanted) ? wanted : is;
    const known = was !== undefined;
    if (known ? has(is, was) : isBlank(is)) return wanted;
    if (known && isEqual(plain(was), plain(wanted))) return is;
    kept.push({ path, ...(known ? {} : { unknown: true as const }) });
    return is;
  };
  const inside = (was: unknown, wanted: unknown, is: unknown, name: string): unknown => {
    if (isSettings(wanted) && isSettings(is) && wanted.type === is.type) {
      const own = isSettings(was) && was.type === wanted.type ? was : {};
      return withoutGone({ ...is, ...Object.fromEntries(keysOf(wanted, own).map((key) => [key, choose(own[key], wanted[key], is[key], [name, key])])) });
    }
    if (Array.isArray(wanted) && Array.isArray(is) && wanted.length === is.length && (!Array.isArray(was) || was.length === is.length)) {
      return is.map((value, index) => choose(Array.isArray(was) ? was[index] : undefined, wanted[index], value, [name, String(index)]));
    }
    return choose(was, wanted, is, [name]);
  };
  const settings = Object.fromEntries(Object.keys(now).map((name) => [name, inside(before?.[name], now[name], here[name], name)]));
  return { settings: settings as Partial<Saved>, kept };
}

export function settingAt(settings: Settings, [name, inner]: SettingPath): unknown {
  const value = settings[name];
  if (inner === undefined) return value;
  return Array.isArray(value) ? value[Number(inner)] : isSettings(value) ? value[inner] : undefined;
}

/** `settings` with these values, as the change to save: only what was touched, whole. */
export function withSettings(settings: Settings, values: ReadonlyArray<{ path: SettingPath; value: unknown }>): Settings {
  const changed: Settings = {};
  for (const { path: [name, inner], value } of values) {
    if (inner === undefined) {
      changed[name] = value;
      continue;
    }
    const whole = changed[name] ?? settings[name];
    changed[name] = Array.isArray(whole)
      ? whole.map((entry, index) => index === Number(inner) ? value : entry)
      : withoutGone({ ...whole as Settings, [inner]: value });
  }
  return changed;
}

type Part = Pick<KeptSettings, 'type' | 'id' | 'name'>;

export interface KeptChange {
  name: string;
  fields: Array<{ path: SettingPath; package?: unknown; mine?: unknown }>;
  /** The app still is the one of the version before. */
  oldApp?: true;
}

export const partKey = ({ type, id }: Pick<Part, 'type' | 'id'>): string => `${type}:${id}`;

/** What one install or update leaves in the record of the package, so that the next one can tell who changed what. */
export class PackageChanges {
  readonly packaged: Record<string, Settings>;
  readonly kept: Record<string, KeptChange> = {};
  readonly told: KeptSettings[] = [];

  constructor(packaged?: Record<string, Settings>) {
    this.packaged = { ...packaged };
  }

  before(part: Pick<Part, 'type' | 'id'>): Settings | undefined {
    return this.packaged[partKey(part)];
  }

  /** What the package sets now. A setting it no longer has goes too. */
  now(part: Pick<Part, 'type' | 'id'>, settings: Settings): Settings {
    return { ...Object.fromEntries(Object.keys(this.before(part) ?? {}).map((name) => [name, undefined])), ...settings };
  }

  remember(part: Part, now: Settings, kept: KeptSetting[] = [], values = now, oldApp = false): void {
    this.packaged[partKey(part)] = { ...this.before(part), ...now };
    if (kept.length === 0) return;
    const { type, id, name } = part;
    const fields = kept.map(({ path }) => ({ path, package: settingAt(values, path) }));
    const takeable = fields.filter((field) => !holdsKey(field.package));
    if (takeable.length > 0) this.kept[partKey(part)] = { name, fields: takeable, ...(oldApp ? { oldApp } : {}) };
    this.told.push({
      type, id, name, canTake: takeable.length > 0,
      changed: kept.filter(({ unknown }) => !unknown).map(({ path }) => path),
      unknown: kept.filter(({ unknown }) => unknown).map(({ path }) => path),
    });
  }
}
