import { promises as fs } from 'fs';
import path from 'path';

import { migrateEnduringAgentDirectoryShards } from '@/backend/services/enduringAgents/directoryShardingMigration';
import {
  deleteIndexedCollectionItem,
  deleteIndexedPersonaCollectionShard,
  getLeaseHistoryIndex,
  getMemoryIndex,
  saveIndexedCollectionItem,
  saveIndexedCollectionItems,
} from '@/backend/services/enduringAgents/indexing';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { _clearPersonaRecordCache } from '@/backend/services/enduringAgents/personaRecordCache';
import { getPersonaLeaseRecord, listMemoryItems } from '@/backend/services/enduringAgents/store';
import {
  ENDURING_AGENT_SCHEMA_VERSION,
  MemoryItemSchema,
  PersonaLeaseSchema,
  type MemoryItem,
  type PersonaLease,
} from '@/shared/types/enduringAgent';
import { deletePersonaCollectionShard, deleteShardedCollectionItem, saveCollectionItem, saveShardedCollectionItem } from '@/utils/storage/backend';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import {
  getCurrentWorkspace,
  getWorkspaceDataDir,
  runWithWorkspace,
} from '@/utils/workspace';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';
import { waitUntil } from '../helpers/waitFor';

let workspaceSequence = 0;

function inFreshWorkspace<T>(task: () => T | Promise<T>): Promise<T> {
  workspaceSequence += 1;
  return runWithWorkspace(
    `persona-record-index-${process.pid}-${workspaceSequence}`,
    async () => await task(),
  );
}

function memory(id: string, personaId: string, updatedAt: number): MemoryItem {
  return MemoryItemSchema.parse({
    schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
    id,
    personaId,
    kind: 'semantic',
    scope: 'persona',
    status: 'active',
    content: `Memory ${id}`,
    confidence: 1,
    importance: 1,
    sourceRefs: [{ kind: 'user_statement', id: `source-${id}` }],
    trust: 'explicit_user',
    createdAt: 1,
    updatedAt,
  });
}

const inIndexes = (...parts: string[]) => path.join(getWorkspaceDataDir(), 'db', 'indexes', ...parts);
const memoryIndexPath = () => inIndexes('persona-memories', 'persona_a.json');
const leaseIndexPath = () => inIndexes('persona-lease-history', 'persona_a.json');
const leaseGenerationPath = () => inIndexes('persona-lease-history', 'persona_a.generation.json');
const exists = (file: string) => fs.access(file).then(() => true, () => false);
const untilExists = (file: string) => waitUntil(() => exists(file));

/** A full disk, for all files or for those with this ending. */
function refuseWrites(ending = '') {
  const rename = fs.rename;
  return jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith(ending)) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    return rename(from, to);
  });
}

function lease(id: string, personaId: string, renewedAt: number): PersonaLease {
  return PersonaLeaseSchema.parse({
    schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
    id,
    workspaceId: getCurrentWorkspace(),
    personaId,
    activityId: `activity_${id}`,
    holderId: `holder_${id}`,
    status: 'active',
    fencingToken: 1,
    acquiredAt: 1,
    renewedAt,
    expiresAt: renewedAt + 100,
  });
}

describe('PersonaRecordIndex lifecycle', () => {
  afterEach(() => jest.restoreAllMocks());

  it('answers for somebody without records and leaves nothing behind', async () => {
    await inFreshWorkspace(async () => {
      expect(await getMemoryIndex('persona_a')).toMatchObject({
        recordKind: 'PersonaRecordIndex',
        collection: ENDURING_AGENT_COLLECTIONS.memoryItems,
        revision: 1,
        sourceRevision: 1,
        sourceCount: 0,
        generatedAt: 0,
        entries: [],
      });
      expect(await exists(inIndexes())).toBe(false);
    });
  });

  it('serializes create, update, and delete while advancing revision', async () => {
    await inFreshWorkspace(async () => {
      await Promise.all(['memory_a', 'memory_b'].map((id, at) => saveIndexedCollectionItem(
        ENDURING_AGENT_COLLECTIONS.memoryItems,
        memory(id, 'persona_a', 10 * (at + 1)),
      )));
      const created = await getMemoryIndex('persona_a');
      expect(created.entries.map(entry => entry.id)).toEqual(['memory_a', 'memory_b']);

      await saveIndexedCollectionItem(
        ENDURING_AGENT_COLLECTIONS.memoryItems,
        memory('memory_a', 'persona_a', 30),
      );
      const updated = await getMemoryIndex('persona_a');
      expect(updated.revision).toBeGreaterThan(created.revision);
      expect(updated.entries.find(entry => entry.id === 'memory_a')?.updatedAt).toBe(30);

      await deleteIndexedCollectionItem(
        ENDURING_AGENT_COLLECTIONS.memoryItems,
        'persona_a',
        'memory_a',
      );
      const deleted = await getMemoryIndex('persona_a');
      expect(deleted.revision).toBeGreaterThan(updated.revision);
      expect(deleted.entries.map(entry => entry.id)).toEqual(['memory_b']);
    });
  });

  it('rebuilds missing and count-mismatched indexes deterministically', async () => {
    await inFreshWorkspace(async () => {
      await saveIndexedCollectionItem(
        ENDURING_AGENT_COLLECTIONS.memoryItems,
        memory('memory_b', 'persona_a', 20),
      );
      await saveIndexedCollectionItem(
        ENDURING_AGENT_COLLECTIONS.memoryItems,
        memory('memory_a', 'persona_a', 10),
      );
      const expected = await fs.readFile(memoryIndexPath(), 'utf8');

      await fs.unlink(memoryIndexPath());
      await getMemoryIndex('persona_a');
      expect(await fs.readFile(memoryIndexPath(), 'utf8')).toBe(expected);

      const invalid = JSON.parse(expected) as Record<string, unknown>;
      invalid.sourceCount = 999;
      await fs.writeFile(memoryIndexPath(), JSON.stringify(invalid, null, 2));
      const repaired = await getMemoryIndex('persona_a');
      expect(repaired.sourceCount).toBe(2);
      expect(repaired.entries.map(entry => entry.id)).toEqual(['memory_a', 'memory_b']);
      expect(await fs.readFile(memoryIndexPath(), 'utf8')).toBe(expected);
    });
  });

  it('rebuilds a legacy flat collection that has no sidecar', async () => {
    await inFreshWorkspace(async () => {
      const legacy = memory('memory_legacy', 'persona_legacy', 10);
      await saveCollectionItem(
        ENDURING_AGENT_COLLECTIONS.memoryItems,
        legacy.id,
        legacy,
      );

      const rebuilt = await getMemoryIndex(legacy.personaId);
      expect(rebuilt.sourceCount).toBe(1);
      expect(rebuilt.entries).toEqual([
        expect.objectContaining({ id: legacy.id, personaId: legacy.personaId }),
      ]);
    });
  });

  it('indexes lease history with renewedAt as the common freshness field', async () => {
    await inFreshWorkspace(async () => {
      const first = lease('lease_a', 'persona_a', 10);
      await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.leaseHistory, first);

      const created = await getLeaseHistoryIndex('persona_a');
      expect(created).toMatchObject({
        collection: ENDURING_AGENT_COLLECTIONS.leaseHistory,
        sourceCount: 1,
        generatedAt: 10,
        entries: [expect.objectContaining({
          id: first.id,
          personaId: first.personaId,
          updatedAt: 10,
        })],
      });

      await deleteIndexedCollectionItem(
        ENDURING_AGENT_COLLECTIONS.leaseHistory,
        first.personaId,
        first.id,
      );
      expect((await getLeaseHistoryIndex('persona_a')).entries).toEqual([]);
    });
  });

  it('rebuilds lease history when an interrupted mutation leaves a dirty generation', async () => {
    await inFreshWorkspace(async () => {
      const value = lease('lease_dirty', 'persona_a', 15);
      await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.leaseHistory, value);
      const generation = JSON.parse(
        await fs.readFile(leaseGenerationPath(), 'utf8'),
      ) as Record<string, unknown>;
      generation.dirty = true;
      await fs.writeFile(leaseGenerationPath(), JSON.stringify(generation, null, 2));

      const rebuilt = await getLeaseHistoryIndex('persona_a');
      expect(rebuilt.entries).toEqual([
        expect.objectContaining({ id: value.id, personaId: value.personaId }),
      ]);
      expect(JSON.parse(await fs.readFile(leaseGenerationPath(), 'utf8')))
        .toMatchObject({ dirty: false, sourceCount: 1 });
    });
  });

  it('rebuilds a legacy flat lease-history collection without a sidecar', async () => {
    await inFreshWorkspace(async () => {
      const legacy = lease('lease_legacy', 'persona_legacy', 20);
      await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.leaseHistory, legacy.id, legacy);

      const rebuilt = await getLeaseHistoryIndex(legacy.personaId);
      expect(rebuilt.entries).toEqual([
        expect.objectContaining({
          id: legacy.id,
          personaId: legacy.personaId,
          updatedAt: legacy.renewedAt,
        }),
      ]);
    });
  });

  it('recovers a direct lease lookup when clean sidecars omit the sharded record', async () => {
    await inFreshWorkspace(async () => {
      const value = lease('lease_unindexed', 'persona_a', 25);
      await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.leaseHistory, value);

      const index = JSON.parse(await fs.readFile(leaseIndexPath(), 'utf8')) as {
        sourceCount: number;
        generatedAt: number;
        entries: unknown[];
      };
      index.sourceCount = 0;
      index.generatedAt = 0;
      index.entries = [];
      await fs.writeFile(leaseIndexPath(), JSON.stringify(index, null, 2));

      const generation = JSON.parse(
        await fs.readFile(leaseGenerationPath(), 'utf8'),
      ) as { sourceCount: number };
      generation.sourceCount = 0;
      await fs.writeFile(leaseGenerationPath(), JSON.stringify(generation, null, 2));

      expect(await getPersonaLeaseRecord(value.id)).toEqual(value);
      expect((await getLeaseHistoryIndex('persona_a')).entries).toEqual([
        expect.objectContaining({ id: value.id, personaId: value.personaId }),
      ]);
    });
  });

  it('refuses an id that another Persona has, before anything is written', async () => {
    await inFreshWorkspace(async () => {
      const value = memory('memory_a', 'persona_a', 10);
      await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, value);
      await expect(saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, memory('memory_a', 'persona_b', 20)))
        .rejects.toThrow('belongs to another Persona');
      await expect(deleteIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, 'persona_b', 'memory_a'))
        .rejects.toThrow('belongs to another Persona');
      expect((await getMemoryIndex('persona_a')).entries).toHaveLength(1);
      expect((await getMemoryIndex('persona_b')).entries).toEqual([]);
    });
  });

  it('writes only the index of the Persona whose record is saved (#2119)', async () => {
    await inFreshWorkspace(async () => {
      await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, memory('memory_a', 'persona_a', 10));
      const before = await fs.stat(memoryIndexPath(), { bigint: true });
      const reads = jest.spyOn(fs, 'readFile');
      await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, memory('memory_b', 'persona_b', 20));
      await getMemoryIndex('persona_b');
      expect(reads.mock.calls.filter(([file]) => String(file).includes('persona_a'))).toEqual([]);
      reads.mockRestore();
      expect((await fs.stat(memoryIndexPath(), { bigint: true })).mtimeNs).toBe(before.mtimeNs);
    });
  });

  it('removes the index with the folder of a Persona', async () => {
    await inFreshWorkspace(async () => {
      await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, memory('memory_a', 'persona_a', 10));
      await deleteIndexedPersonaCollectionShard(ENDURING_AGENT_COLLECTIONS.memoryItems, 'persona_a');
      expect((await getMemoryIndex('persona_a')).entries).toEqual([]);
      expect(await fs.readdir(inIndexes('persona-memories'))).toEqual([]);
    });
  });

  it('answers when the index cannot be saved', async () => {
    await inFreshWorkspace(async () => {
      await saveShardedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, 'persona_a', 'memory_a', memory('memory_a', 'persona_a', 10));
      const isFull = refuseWrites();
      expect((await getMemoryIndex('persona_a')).entries).toHaveLength(1);
      isFull.mockRestore();
      expect((await getMemoryIndex('persona_a')).entries).toHaveLength(1);
      expect(await exists(memoryIndexPath())).toBe(true);
    });
  });

  it('passes by what somebody else put into the folders', async () => {
    await inFreshWorkspace(async () => {
      const folder = path.join(getWorkspaceDataDir(), 'db', 'persona-memories');
      await fs.mkdir(path.join(folder, 'persona_a'), { recursive: true });
      await fs.mkdir(path.join(folder, 'persona_a - Copy (1)'));
      await fs.symlink(path.join(folder, 'persona_a'), path.join(folder, 'link'), 'junction');
      await fs.writeFile(path.join(folder, 'persona_a', 'memory_a (1).json'), '{}');
      await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, memory('memory_a', 'persona_a', 10));
      await fs.rm(inIndexes(), { recursive: true });
      expect((await getMemoryIndex('persona_a')).entries.map(({ id }) => id)).toEqual(['memory_a']);
    });
  });

  describe('the index of all Personas that a version up to 3.51 leaves', () => {
    const MEMORIES = ENDURING_AGENT_COLLECTIONS.memoryItems;
    const sharedFile = (part: string) => path.join(getWorkspaceDataDir(), 'db', `persona-memories.${part}.json`);
    const note = (id: string, personaId = 'persona_a') => memory(id, personaId, 10);
    const notesOf = async (personaId: string) => (await getMemoryIndex(personaId)).entries.map(({ id }) => id);

    /** That version saves the records and its own index, and knows nothing of the indexes of a newer one. */
    async function olderVersionSaves(notes: MemoryItem[], { listed = notes, dirty = false } = {}): Promise<void> {
      for (const item of notes) await saveShardedCollectionItem(MEMORIES, item.personaId, item.id, item);
      const numbers = { schemaVersion: 1, collection: MEMORIES, revision: 7, sourceCount: listed.length };
      const entries = listed.map(({ id, personaId, updatedAt, status }) => ({ id, personaId, updatedAt, status }));
      await fs.writeFile(sharedFile('index'), JSON.stringify({ ...numbers, recordKind: 'PersonaRecordIndex', sourceRevision: 7, generatedAt: 10, entries }));
      await fs.writeFile(sharedFile('generation'), JSON.stringify({ ...numbers, dirty }));
    }

    const start = async () => {
      forgetCachedWorkspace(getCurrentWorkspace());
      await migrateEnduringAgentDirectoryShards();
    };

    it('is taken apart without reading a record again', async () => {
      await inFreshWorkspace(async () => {
        await olderVersionSaves([note('memory_a'), note('memory_b', 'persona_b')]);
        const opened = jest.spyOn(fs, 'open');
        await start();
        expect(await notesOf('persona_a')).toEqual(['memory_a']);
        expect(await notesOf('persona_b')).toEqual(['memory_b']);
        expect(opened.mock.calls.map(([file]) => String(file)).filter(file => /memory_[ab]\.json$/.test(file))).toEqual([]);
        opened.mockRestore();
        expect(await Promise.all(['index', 'generation'].map(part => exists(sharedFile(part))))).toEqual([false, false]);
      });
    });

    it('does not hide what was saved before the start got to it', async () => {
      await inFreshWorkspace(async () => {
        await olderVersionSaves([note('memory_old')]);
        await saveIndexedCollectionItem(MEMORIES, note('memory_new'));
        await migrateEnduringAgentDirectoryShards();
        expect(await notesOf('persona_a')).toEqual(['memory_new', 'memory_old']);
      });
    });

    it('finds the note of a save that was cut off after somebody went back to that version', async () => {
      await inFreshWorkspace(async () => {
        await saveIndexedCollectionItem(MEMORIES, note('memory_one'));
        await olderVersionSaves([note('memory_two')], { listed: [note('memory_one')], dirty: true });
        await start();
        expect(await notesOf('persona_a')).toEqual(['memory_one', 'memory_two']);
      });
    });

    it('lists no notes that were removed there', async () => {
      await inFreshWorkspace(async () => {
        await saveIndexedCollectionItem(MEMORIES, note('memory_one'));
        await deleteShardedCollectionItem(MEMORIES, 'persona_a', 'memory_one');
        await olderVersionSaves([]);
        await start();
        expect(await notesOf('persona_a')).toEqual([]);
      });
    });

    it('keeps no text of an agent that was deleted there', async () => {
      await inFreshWorkspace(async () => {
        await saveIndexedCollectionItem(MEMORIES, note('memory_one'));
        await fs.writeFile(inIndexes('persona-memories', 'persona_a.records.json'), 'the text of all notes');
        await deletePersonaCollectionShard(MEMORIES, 'persona_a');
        await olderVersionSaves([]);
        await start();
        expect(await fs.readdir(inIndexes()).catch(() => [])).toEqual([]);
      });
    });

    it('does not count again when it could not be removed the first time', async () => {
      await inFreshWorkspace(async () => {
        await olderVersionSaves([note('memory_old')]);
        const remove = fs.rm;
        const isLocked = jest.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
          if (path.dirname(String(file)) === path.dirname(sharedFile('index'))) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
          return remove(file, options);
        });
        await start();
        await saveIndexedCollectionItem(MEMORIES, note('memory_new'));
        isLocked.mockRestore();
        expect(await exists(sharedFile('index'))).toBe(true);
        await start();
        expect(await notesOf('persona_a')).toEqual(['memory_new', 'memory_old']);
        expect(await exists(sharedFile('index'))).toBe(false);
      });
    });
  });

  describe('the first look at many records after a start', () => {
    const many = Array.from({ length: 40 }, (_, at) => `memory_${at}`);
    const inShard = (id: string) => path.join(getWorkspaceDataDir(), 'db', 'persona-memories', 'persona_a', `${id}.json`);
    const copies = () => inIndexes('persona-memories', 'persona_a.records.json');
    const contentOf = async (id: string) => (await listMemoryItems('persona_a')).find((note) => note.id === id)?.content;
    const saveAll = () => saveIndexedCollectionItems(ENDURING_AGENT_COLLECTIONS.memoryItems, 'persona_a', many.map((id) => memory(id, 'persona_a', 10)));
    const openedByTheNextLook = async () => {
      _clearPersonaRecordCache();
      const opened = jest.spyOn(fs, 'open');
      expect(await listMemoryItems('persona_a')).toHaveLength(40);
      const files = opened.mock.calls.flatMap(([file, flags]) => /memory_\d+\.json$/.test(String(file)) && typeof flags === 'number' ? [path.basename(String(file))] : []);
      opened.mockRestore();
      return files;
    };

    it('opens one file, and the records that changed since', async () => {
      await inFreshWorkspace(async () => {
        await saveAll();
        expect((await openedByTheNextLook()).length).toBe(40);
        await untilExists(copies());
        expect(await openedByTheNextLook()).toEqual([]);
        await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, { ...memory('memory_3', 'persona_a', 20), content: 'said again' });
        await fs.writeFile(inShard('memory_4'), JSON.stringify({ ...memory('memory_4', 'persona_a', 10), content: 'written by hand' }));
        expect((await openedByTheNextLook()).sort()).toEqual(['memory_3.json', 'memory_4.json']);
        expect(await contentOf('memory_3')).toBe('said again');
        expect(await contentOf('memory_4')).toBe('written by hand');
      });
    });

    it('reads each record when the copies are damaged', async () => {
      await inFreshWorkspace(async () => {
        await saveAll();
        await openedByTheNextLook();
        await untilExists(copies());
        await fs.writeFile(copies(), 'damaged');
        expect((await openedByTheNextLook()).length).toBe(40);
      });
    });

    it('forgets the copies it cannot write, so none comes back later', async () => {
      await inFreshWorkspace(async () => {
        await saveAll();
        const isFull = refuseWrites('.records.json');
        await openedByTheNextLook();
        await waitUntil(() => isFull.mock.calls.some(([, to]) => to === copies()));
        await deleteIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, 'persona_a', 'memory_7');
        isFull.mockRestore();
        await saveIndexesNow();
        expect(await exists(copies())).toBe(false);
      });
    });

    it('keeps no copy of a deleted record and none of a deleted Persona', async () => {
      await inFreshWorkspace(async () => {
        await saveAll();
        await openedByTheNextLook();
        await untilExists(copies());
        await deleteIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, 'persona_a', 'memory_7');
        expect(await exists(copies())).toBe(false);
        _clearPersonaRecordCache();
        expect(await listMemoryItems('persona_a')).toHaveLength(39);
        await untilExists(copies());
        expect(await fs.readFile(copies(), 'utf8')).not.toContain('memory_7"');
        await deleteIndexedPersonaCollectionShard(ENDURING_AGENT_COLLECTIONS.memoryItems, 'persona_a');
        expect(await exists(copies())).toBe(false);
      });
    });
  });
});
