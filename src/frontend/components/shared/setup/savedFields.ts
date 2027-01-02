import isEqual from 'lodash/isEqual';
import isUndefined from 'lodash/isUndefined';
import omitBy from 'lodash/omitBy';
import type { TranslationKey } from '@/frontend/i18n/messages';

export type Editor = { label?: TranslationKey; help?: TranslationKey } & (
  | { as: 'words' | 'text' | 'number' | 'yesNo' | 'lines' | 'data' }
  | { as: 'choice'; options: Readonly<Record<string, TranslationKey>> }
);

/**
 * Where a person finds a saved field:
 * `own`: a form has a control made for it. While that form does not show it, a saved value is still listed.
 * `kept`: FLUJO writes it itself, so it can be read but not changed.
 * `secret`: only says that something is saved.
 * `inside`: it holds fields of its own. With `isOffered` they can be set before any of them is there.
 */
export type Place = 'own' | 'kept' | 'secret' | Editor | { inside: Places; isOffered?: true };
export type Places = Readonly<Record<string, Place>>;

type KeysOf<Saved> = Saved extends unknown ? keyof Saved & string : never;
/** Says it for every field of a type, so a new field cannot be added without a place. */
export type PlacesOf<Saved> = Readonly<Record<KeysOf<Saved>, Place>>;

export interface SavedField {
  /** The way to it: one name, or several for a field inside another one. */
  path: readonly string[];
  value: unknown;
  editor?: Editor;
  /** `idle`: FLUJO knows it, but it does nothing where it stands now. `unknown`: a file or a program wrote it. */
  kind: 'offered' | 'idle' | 'unknown' | 'kept' | 'secret';
}

export const pathText = (path: readonly string[]) => path.join('.');

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const saysNothing = (value: unknown) => value === undefined || value === null || value === '';

/** Every saved field without a control in the window, and the ones that can be set here. */
export function savedFieldsOf(saved: object, places: Places, shown: ReadonlySet<string>, before: readonly string[] = []): SavedField[] {
  const values = saved as Record<string, unknown>;
  const names = [...new Set([...Object.keys(places), ...Object.keys(values)])];
  return names.flatMap((name): SavedField[] => {
    const path = [...before, name];
    const value = values[name];
    const place = Object.hasOwn(places, name) ? places[name] : undefined;
    if (shown.has(pathText(path))) return [];
    if (place === undefined) return value === undefined ? [] : [{ path, value, kind: 'unknown' }];
    if (place === 'own') return saysNothing(value) ? [] : [{ path, value, kind: 'idle' }];
    if (place === 'kept' || place === 'secret') return saysNothing(value) ? [] : [{ path, value: place === 'kept' ? value : undefined, kind: place }];
    if ('as' in place) return [{ path, value, editor: place, kind: 'offered' }];
    if (value === undefined && place.isOffered) return savedFieldsOf({}, place.inside, shown, path);
    if (isRecord(value)) return savedFieldsOf(value, place.inside, shown, path);
    return saysNothing(value) ? [] : [{ path, value, kind: 'idle' }];
  });
}

export const valueAt = (saved: object, path: readonly string[]): unknown => path.reduce<unknown>((value, name) => isRecord(value) ? value[name] : undefined, saved);

/** The record a text describes, if it is one. */
export function recordIn(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const insideOf = (place: Place | undefined): Places | undefined => typeof place === 'object' && 'inside' in place ? place.inside : undefined;
const isHidden = (places: Places, name: string) => Object.hasOwn(places, name) && (places[name] === 'kept' || places[name] === 'secret');

/** What a person may read and change of it: without secrets, and without what FLUJO writes itself. */
export function openPart(saved: object, places: Places): Record<string, unknown> {
  return Object.fromEntries(Object.entries(saved).filter(([name, value]) => value !== undefined && !isHidden(places, name)).map(([name, value]) => {
    const inside = Object.hasOwn(places, name) ? insideOf(places[name]) : undefined;
    return [name, inside && isRecord(value) ? openPart(value, inside) : value];
  }));
}

/** What `next`, a changed `openPart`, changes in the whole. What was hidden stays as it is. */
export function changesOfOpenPart(saved: object, next: Readonly<Record<string, unknown>>, places: Places): Record<string, unknown> {
  const before = openPart(saved, places);
  const names = [...new Set([...Object.keys(before), ...Object.keys(next)])].filter(name => !isHidden(places, name) && !isEqual(before[name], next[name]));
  return Object.fromEntries(names.map(name => {
    const [old, value, inside] = [(saved as Record<string, unknown>)[name], next[name], Object.hasOwn(places, name) ? insideOf(places[name]) : undefined];
    return [name, inside && isRecord(old) && isRecord(value) ? omitBy({ ...old, ...changesOfOpenPart(old, value, inside) }, isUndefined) : value];
  }));
}

/** The same record with another value at the end of the path, or without it. */
export function withValueAt(saved: object, [name, ...rest]: readonly string[], value: unknown): Record<string, unknown> {
  const { [name]: old, ...others } = saved as Record<string, unknown>;
  const next = rest.length ? withValueAt(isRecord(old) ? old : {}, rest, value) : value;
  return next === undefined ? others : { ...(saved as Record<string, unknown>), [name]: next };
}

/** The control that fits a value nobody described. */
export function editorFor(value: unknown): Editor {
  if (typeof value === 'boolean') return { as: 'yesNo' };
  if (typeof value === 'number') return { as: 'number' };
  if (typeof value === 'string') return { as: value.includes('\n') || value.length > 80 ? 'text' : 'words' };
  if (Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string' && item.trim() === item && item !== '' && !item.includes('\n'))) return { as: 'lines' };
  return { as: 'data' };
}

/** What somebody typed for a new setting: a number, yes or no, a list and so on when it reads as one, else the text itself. */
export function valueIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
