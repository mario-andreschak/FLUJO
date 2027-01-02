import { constants, promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { aSave } from '@/utils/savesUnderWay';
import { runInWriteChain, writeFileAtomic } from '@/utils/storage/backend';
import { eraOf, pieceHere, type PartOfPiece } from '@/utils/storage/lockedFiles';
import { inShortTurns } from '@/utils/shortTurn';
import { isNotThere, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { noteFileChanged, noteFileOfAnswer } from '@/utils/unchangedAnswer';
import { workspaceCacheKey } from '@/utils/workspace';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';
import { personaIndexFile } from './filesOfPersona';
import { advancePersonaRecordCache, invalidatePersonaRecordCache } from './personaRecordCache';

const log = createLogger('backend/services/enduringAgents/personaIndex');

const VERSION = 1;
/** A file with fewer changes than this is never written anew for them. */
const FEW_CHANGES = 100;

export interface Entry { id: string; updatedAt: number }
export interface List<T extends Entry = Entry> {
  collection: string;
  /** Another number in this process whenever the entries or their records are others. */
  revision: number;
  entries: readonly T[];
}
export interface Change { collection: string; saved: readonly Entry[]; removed: readonly string[] }
type Line = readonly Change[] | { collection: string; all: readonly Entry[] };

/** How the records themselves are read. */
interface Records {
  /** Throws when this says too little or is not of this Persona. */
  entryOf(collection: string, personaId: string, value: unknown): Entry;
  read(collection: string, personaId: string, id: string): Promise<Entry | null>;
  readAll(collection: string, personaId: string): Promise<Entry[]>;
}

interface Known {
  /** Tells the file from any other that takes its place; missing when there is none. */
  name?: string;
  size: number;
  lists: Map<string, List>;
  /** Whether a line can be added to the file. Otherwise the next change writes it anew. */
  isWhole: boolean;
  /** How many changes the lines tell of. */
  changes: number;
  /** The last change, while its records may be others than it says, and what they said instead. */
  unsettled: readonly Change[];
  corrections: Change[];
  /** The time under a lock in which nobody else can have changed the file. */
  era?: object;
  isBeingSaved?: boolean;
}

const host = globalThis as typeof globalThis & { __flujoPersonaIndexes?: Map<string, Known>; __flujoPersonaIndexRevision?: number };
const indexes = host.__flujoPersonaIndexes ??= new Map();
registerWorkspaceCache(indexes);

const nextRevision = () => host.__flujoPersonaIndexRevision = (host.__flujoPersonaIndexRevision ?? 0) + 1;
const keyOf = (personaId: string) => workspaceCacheKey('persona-index', personaId);
const chainOf = (personaId: string) => `persona-index/${personaId}`;
const nameOf = ({ dev, ino, birthtimeNs }: BigIntStats) => `${dev}:${ino}:${birthtimeNs}`;
/** Whether the file still is as it was when this was known. */
const isOf = ({ name, size }: Known, seen?: BigIntStats) => name === (seen && nameOf(seen)) && size === Number(seen?.size ?? 0);
const idsOf = ({ saved, removed }: Change) => [...saved.map(({ id }) => id), ...removed];
const listOf = (collection: string, entries: Iterable<Entry>): List => ({
  collection, revision: nextRevision(), entries: [...entries].sort((left, right) => left.id.localeCompare(right.id)),
});

/** Where this id is among the entries, or belongs. */
function placeOf(entries: readonly Entry[], id: string): { at: number; isThere: boolean } {
  let from = 0;
  let to = entries.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (entries[middle].id.localeCompare(id) < 0) from = middle + 1;
    else to = middle;
  }
  return { at: from, isThere: entries[from]?.id === id };
}

function changed(entries: readonly Entry[], { saved, removed }: Change): Entry[] {
  const next = [...entries];
  for (const id of removed) {
    const { at, isThere } = placeOf(next, id);
    if (isThere) next.splice(at, 1);
  }
  for (const entry of saved) {
    const { at, isThere } = placeOf(next, entry.id);
    next.splice(at, isThere ? 1 : 0, entry);
  }
  return next;
}

function apply(lists: Map<string, List>, change: Change): void {
  const { collection } = change;
  lists.set(collection, { collection, revision: nextRevision(), entries: changed(lists.get(collection)?.entries ?? [], change) });
}

function textOf(lists: Iterable<List>, line?: Line): string {
  const first = { version: VERSION, collections: Object.fromEntries([...lists].map(({ collection, entries }) => [collection, entries])) };
  return [first, ...line ? [line] : []].map(one => `${JSON.stringify(one)}\n`).join('');
}

/** The changes of a piece of work that is not saved yet. */
class PendingChanges implements PartOfPiece {
  readonly changes: Change[] = [];

  constructor(private readonly index: PersonaIndex, private readonly personaId: string) {}

  save(publish: (before: () => Promise<void>) => Promise<void>): Promise<void> {
    return this.index.commit(this.personaId, this.changes, publish);
  }

  forget(): void {
    this.changes.forEach(({ collection }) => invalidatePersonaRecordCache(collection, this.personaId));
  }

  over(list: List): List {
    const own = this.changes.filter(({ collection }) => collection === list.collection);
    if (!own.length) return list;
    advancePersonaRecordCache(list.collection, this.personaId, own.flatMap(idsOf), list.revision, list.revision);
    return { ...list, entries: own.reduce<readonly Entry[]>(changed, list.entries) };
  }
}

/**
 * One file for each Persona lists what there is of it, so nobody opens all records to find a few. Its first line holds
 * the lists as they were when it was written, every further line what changed since: saving a record adds one line,
 * whether there are 10 others or 10,000 (#2132).
 *
 * A line is on the disk before the records it tells of. So only the last one can be ahead of them, after a kill or while
 * another FLUJO saves them right now: its few records are read before anybody believes it.
 */
export class PersonaIndex {
  constructor(private readonly records: Records) {}

  async list<T extends Entry>(collection: string, personaId: string): Promise<List<T>> {
    const list = (await this.look(personaId)).lists.get(collection) ?? await this.make(collection, personaId);
    const pending = pieceHere()?.parts.get(keyOf(personaId)) as PendingChanges | undefined;
    return (pending?.over(list) ?? list) as List<T>;
  }

  /** Lists what the piece of work that runs here is going to save. */
  add(personaId: string, change: Change): void {
    const parts = pieceHere()!.parts;
    const key = keyOf(personaId);
    const pending = parts.get(key) as PendingChanges | undefined ?? new PendingChanges(this, personaId);
    pending.changes.push(change);
    parts.set(key, pending);
  }

  /** `publish` changes the records, and before that calls what it is given. */
  async commit(personaId: string, changes: readonly Change[], publish: (before: () => Promise<void>) => Promise<void>): Promise<void> {
    await runInWriteChain(chainOf(personaId), async () => {
      const known = await this.look(personaId);
      await this.addMissing(personaId, known, changes);
      known.isBeingSaved = true;
      try {
        await publish(() => this.write(personaId, known, changes));
        Object.assign(known, { unsettled: [], corrections: [] });
        for (const change of changes) {
          const before = known.lists.get(change.collection)!.revision;
          apply(known.lists, change);
          advancePersonaRecordCache(change.collection, personaId, idsOf(change), before, known.lists.get(change.collection)!.revision);
        }
        indexes.set(keyOf(personaId), known);
      } catch (error) {
        // What was saved before it failed is not known. The next look finds out.
        indexes.delete(keyOf(personaId));
        changes.forEach(({ collection }) => invalidatePersonaRecordCache(collection, personaId));
        throw error;
      } finally {
        known.isBeingSaved = false;
      }
    });
  }

  /** Removes a list with its records. Until all of them are gone nothing is listed, so a retry finds what is left. */
  async drop(collection: string, personaId: string, removeRecords: () => Promise<void>): Promise<void> {
    await runInWriteChain(chainOf(personaId), async () => {
      try {
        const known = await this.look(personaId);
        if (!isOf(known, await this.statOf(personaIndexFile(personaId)))) await this.readAgain(personaId, known);
        const { lists } = known;
        const others = [...lists.values()].filter(list => list.collection !== collection);
        if (!others.length) await this.remove(personaId);
        else if (others.length < lists.size) await writeFileAtomic(personaIndexFile(personaId), textOf(others));
        await removeRecords();
      } finally {
        indexes.delete(keyOf(personaId));
        invalidatePersonaRecordCache(collection, personaId);
      }
    });
  }

  /** Writes the lists somebody already has. */
  async begin(personaId: string, lists: ReadonlyMap<string, readonly Entry[]>): Promise<void> {
    await writeFileAtomic(personaIndexFile(personaId), textOf([...lists].map(([collection, entries]) => listOf(collection, entries))));
  }

  private async remove(personaId: string): Promise<void> {
    const file = personaIndexFile(personaId);
    await retryTransientFileOperation(() => fs.rm(file, { force: true }), { label: 'persona-index-remove' }).finally(() => noteFileChanged(file));
  }

  private async look(personaId: string): Promise<Known> {
    const file = personaIndexFile(personaId);
    const key = keyOf(personaId);
    noteFileOfAnswer(file);
    const era = eraOf(file);
    const last = indexes.get(key);
    if (last?.isBeingSaved || (last && era && last.era === era)) return last;
    const seen = await this.statOf(file);
    const isSame = last && isOf(last, seen);
    const known = isSame ? last : await this.read(personaId, file);
    if (!isSame && !indexes.get(key)?.isBeingSaved) indexes.set(key, known);
    await this.settle(personaId, known);
    if (era) Object.assign(known, { era, unsettled: [] });
    return known;
  }

  private statOf(file: string): Promise<BigIntStats | undefined> {
    return retryTransientFileOperation(() => fs.stat(file, { bigint: true }), { label: 'persona-index-look' })
      .catch(error => { if (isNotThere(error)) return undefined; throw error; });
  }

  private async read(personaId: string, file: string): Promise<Known> {
    const known: Known = { name: undefined, size: 0, lists: new Map(), isWhole: false, changes: 0, unsettled: [], corrections: [] };
    let bytes: Buffer;
    try {
      const handle = await retryTransientFileOperation(() => fs.open(file, 'r'), { label: 'persona-index-read' });
      try {
        known.name = nameOf(await handle.stat({ bigint: true }));
        bytes = await handle.readFile();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (isNotThere(error)) return known;
      throw error;
    }
    known.size = bytes.length;
    try {
      const [first, ...lines] = bytes.toString('utf8').split('\n');
      const cutOff = lines.pop();
      const { version, collections } = JSON.parse(first) as { version: unknown; collections: Record<string, unknown[]> };
      if (version !== VERSION) throw new Error('It is of another version.');
      const found = new Map<string, Map<string, Entry>>();
      const add = (collection: string, values: readonly unknown[]) => inShortTurns(values, (value) => {
        const entry = this.records.entryOf(collection, personaId, value);
        found.get(collection)!.set(entry.id, entry);
      });
      const begin = (collection: string, all: readonly unknown[]) => {
        found.set(collection, new Map());
        return add(collection, all);
      };
      for (const [collection, all] of Object.entries(collections)) await begin(collection, all);
      for (const line of lines) {
        const said = JSON.parse(line) as Line;
        if ('all' in said) {
          await begin(said.collection, said.all);
          continue;
        }
        known.unsettled = said;
        for (const change of said) {
          const entries = found.get(change.collection);
          if (!entries) throw new Error('A change belongs to no list.');
          change.removed.forEach((id) => entries.delete(id));
          await add(change.collection, change.saved);
          known.changes += idsOf(change).length;
        }
      }
      for (const [collection, entries] of found) known.lists.set(collection, listOf(collection, entries.values()));
      known.isWhole = cutOff === '';
    } catch (error) {
      log.warn('The index of a Persona cannot be used. It is made again from the records.', { personaId, error });
      Object.assign(known, { lists: new Map(), unsettled: [] });
    }
    return known;
  }

  private async settle(personaId: string, known: Known): Promise<void> {
    for (const change of known.unsettled) {
      const list = known.lists.get(change.collection)!;
      const correction = { collection: change.collection, saved: [] as Entry[], removed: [] as string[] };
      for (const id of new Set(idsOf(change))) {
        const { at, isThere } = placeOf(list.entries, id);
        const entry = await this.records.read(change.collection, personaId, id);
        if (JSON.stringify(entry) === JSON.stringify(isThere ? list.entries[at] : null)) continue;
        if (entry) correction.saved.push(entry);
        else correction.removed.push(id);
      }
      if (!idsOf(correction).length) {
        // The records are saved as the line says, and whatever changes them later adds a line of its own.
        known.unsettled = known.unsettled.filter((one) => one !== change);
        continue;
      }
      if (known.lists.get(change.collection) !== list) continue;
      apply(known.lists, correction);
      known.corrections.push(correction);
    }
  }

  private make(collection: string, personaId: string): Promise<List> {
    return runInWriteChain(chainOf(personaId), async () => {
      const known = await this.look(personaId);
      const there = known.lists.get(collection);
      if (there) return there;
      const list = listOf(collection, await this.records.readAll(collection, personaId));
      // Asking about somebody who has nothing leaves nothing behind.
      if (!known.name && !list.entries.length) return list;
      known.lists.set(collection, list);
      try {
        // It takes the place of nothing, so this needs no lock.
        if (!known.name) await this.addTo(personaId, known, textOf([list]), 'ax');
        else if (known.isWhole) await this.addTo(personaId, known, `${JSON.stringify({ collection, all: list.entries } satisfies Line)}\n`);
      } catch (error) {
        log.warn('The index of a Persona could not be saved. The next look makes it again.', { personaId, collection, error });
        indexes.delete(keyOf(personaId));
      }
      return list;
    });
  }

  /** Lists what there was before these changes, where nobody asked for it yet. */
  private async addMissing(personaId: string, known: Known, changes: readonly Change[]): Promise<void> {
    for (const { collection } of changes) {
      if (known.lists.has(collection)) continue;
      known.lists.set(collection, listOf(collection, await this.records.readAll(collection, personaId)));
      known.isWhole = false;
    }
  }

  private async write(personaId: string, known: Known, changes: readonly Change[]): Promise<void> {
    const file = personaIndexFile(personaId);
    const all = [...known.corrections, ...changes];
    const count = all.flatMap(idsOf).length;
    const isLong = known.changes + count > Math.max(FEW_CHANGES, [...known.lists.values()].reduce((sum, { entries }) => sum + entries.length, 0));
    if (known.name && known.isWhole && !isLong) {
      if (await this.addTo(personaId, known, `${JSON.stringify(all)}\n`)) {
        known.changes += count;
        return;
      }
    } else if (isOf(known, await this.statOf(file))) {
      const text = textOf(known.lists.values(), all);
      await writeFileAtomic(file, text);
      const seen = await this.statOf(file);
      Object.assign(known, { name: seen && nameOf(seen), size: Buffer.byteLength(text), isWhole: true, changes: count });
      return;
    }
    await this.readAgain(personaId, known);
    await this.addMissing(personaId, known, changes);
    await this.write(personaId, known, changes);
  }

  /** Another FLUJO wrote the file meanwhile: what that one listed stays. */
  private async readAgain(personaId: string, known: Known): Promise<void> {
    const newer = await this.read(personaId, personaIndexFile(personaId));
    await this.settle(personaId, newer);
    Object.assign(known, newer);
  }

  /** Puts text at the end of the file. `false` when it is another one by now. */
  private async addTo(personaId: string, known: Known, text: string, flags: string | number = constants.O_WRONLY | constants.O_APPEND): Promise<boolean> {
    const file = personaIndexFile(personaId);
    const isNew = flags === 'ax';
    if (isNew) await fs.mkdir(path.dirname(file), { recursive: true });
    let opened: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      const handle = opened = await retryTransientFileOperation(() => fs.open(file, flags), { label: 'persona-index-add' });
      const stats = await handle.stat({ bigint: true });
      if (!isNew && !isOf(known, stats)) return false;
      await handle.appendFile(text);
      await aSave(() => handle.sync());
      Object.assign(known, { name: nameOf(stats), size: known.size + Buffer.byteLength(text), isWhole: true });
      return true;
    } catch (error) {
      if (!isNew && isNotThere(error)) return false;
      throw error;
    } finally {
      await opened?.close();
      noteFileChanged(file);
    }
  }
}
