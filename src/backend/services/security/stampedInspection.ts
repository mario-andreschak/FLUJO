import fs from 'node:fs';
import { isTooYoungToTell } from '@/utils/youngFile';

/**
 * Reuses the result of an expensive file inspection (a dependency walk, a
 * source fingerprint) while everything it read is provably unchanged.
 *
 * The inspection records what its result was computed from: the identity of
 * every file and folder it read (device, inode, size, modification and change
 * times, mode, link count) and the answer of every path lookup it made. A later
 * request repeats only those metadata calls. Any difference, or any error while
 * repeating them, discards the result and runs the inspection again, so a later
 * request sees every change the inspection itself would see. Failed inspections
 * are never kept, and neither is one that read a file which had only just
 * changed: such a file can change again and keep its times.
 *
 * Requests for the same key while an inspection runs share it. A request that
 * joined a running inspection repeats the metadata calls once it settles,
 * because that inspection started before the request was made.
 */
export interface InspectionRecorder {
  /** A file or folder as the inspection read it (`lstat` with `bigint`). */
  observed(filename: string, stat: fs.BigIntStats): void;
  /** A path lookup and its answer, `null` when the path did not exist. */
  looked(filename: string, answer: string | null, lookup: (filename: string) => Promise<string>): void;
}

type Identity = Pick<fs.BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs' | 'mode' | 'nlink'>;
type Witness =
  | { readonly kind: 'identity'; readonly filename: string; readonly identity: Identity }
  | { readonly kind: 'lookup'; readonly filename: string; readonly answer: string | null; readonly lookup: (filename: string) => Promise<string> };
interface Entry<T> { readonly value: T; readonly witnesses: readonly Witness[]; readonly isYoung: boolean }
interface Store<T> { readonly results: Map<string, Entry<T>>; readonly inspections: Map<string, Promise<Entry<T>>> }

/** Metadata calls in flight at once while a stamp is repeated. */
const STAMP_BATCH = 64;

function sameIdentity(before: Identity, after: fs.BigIntStats): boolean {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs
    && before.mode === after.mode && before.nlink === after.nlink;
}

async function answerOf(lookup: (filename: string) => Promise<string>, filename: string): Promise<string | null> {
  try { return await lookup(filename); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function holds(witness: Witness): Promise<boolean> {
  try {
    if (witness.kind === 'identity') return sameIdentity(witness.identity, await fs.promises.lstat(witness.filename, { bigint: true }));
    return witness.answer === await answerOf(witness.lookup, witness.filename);
  } catch { return false; }
}

async function unchanged({ witnesses, isYoung }: Entry<unknown>): Promise<boolean> {
  if (isYoung) return false;
  for (let offset = 0; offset < witnesses.length; offset += STAMP_BATCH) {
    const results = await Promise.all(witnesses.slice(offset, offset + STAMP_BATCH).map(holds));
    if (results.includes(false)) return false;
  }
  return true;
}

function joinedUntil<T>(inspection: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return inspection;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    void inspection.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function processStore<T>(name: string): Store<T> {
  const key = Symbol.for(`FLUJO:stamped-inspection:${name}:v1`);
  const existing = Object.getOwnPropertyDescriptor(globalThis, key);
  if (existing) {
    const value: unknown = existing.value;
    if (!('value' in existing) || existing.configurable || existing.writable || typeof value !== 'object' || value === null
        || !(Reflect.get(value, 'results') instanceof Map) || !(Reflect.get(value, 'inspections') instanceof Map)) {
      throw new Error('Stamped inspection store refused.');
    }
    return value as Store<T>;
  }
  const store: Store<T> = Object.freeze({ results: new Map(), inspections: new Map() });
  Object.defineProperty(globalThis, key, { value: store, writable: false, configurable: false, enumerable: false });
  return store;
}

export interface StampedInspections<T> {
  /**
   * The result of `inspect` for `key`, from an earlier run while its stamp
   * still holds, from a run already in progress, or from a new run.
   * `signal` ends this request only; a shared run goes on for the others.
   */
  inspect(key: string, inspect: (recorder: InspectionRecorder) => Promise<T>, signal?: AbortSignal): Promise<T>;
}

/** One process-wide store per inspection kind, shared by every copy of this module. */
export function stampedInspections<T>(name: string): StampedInspections<T> {
  const store = processStore<T>(name);
  const begin = (key: string, inspect: (recorder: InspectionRecorder) => Promise<T>): Promise<Entry<T>> => {
    const began = Date.now();
    const witnesses: Witness[] = [];
    const recorder: InspectionRecorder = {
      observed: (filename, stat) => {
        witnesses.push({ kind: 'identity', filename, identity: {
          dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, mode: stat.mode, nlink: stat.nlink,
        } });
      },
      looked: (filename, answer, lookup) => { witnesses.push({ kind: 'lookup', filename, answer, lookup }); },
    };
    const inspection = inspect(recorder).then(value => {
      const until = Date.now();
      const isYoung = witnesses.some(witness => witness.kind === 'identity' && isTooYoungToTell(witness.identity, began, until));
      const entry: Entry<T> = Object.freeze({ value: structuredClone(value), witnesses: Object.freeze([...witnesses]), isYoung });
      store.results.set(key, entry);
      return entry;
    });
    store.inspections.set(key, inspection);
    void inspection.then(() => undefined, () => undefined).then(() => {
      if (store.inspections.get(key) === inspection) store.inspections.delete(key);
    });
    return inspection;
  };
  return {
    async inspect(key, inspect, signal) {
      signal?.throwIfAborted();
      const kept = store.results.get(key);
      if (kept) {
        if (await unchanged(kept)) return structuredClone(kept.value);
        if (store.results.get(key) === kept) store.results.delete(key);
      }
      const running = store.inspections.get(key);
      if (running) {
        try {
          const shared = await joinedUntil(running, signal);
          if (await unchanged(shared)) return structuredClone(shared.value);
        } catch (error) {
          if (signal?.aborted) throw error;
        }
      }
      return structuredClone((await joinedUntil(begin(key, inspect), signal)).value);
    },
  };
}
