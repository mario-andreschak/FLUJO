import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { openPersonaShard, runInWriteChain, type PersonaShardedCollection } from './backend';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS, FolderIndex, inParallel } from './folderIndex';

const log = createLogger('utils/storage/personaCopies');

const fileOf = (collection: PersonaShardedCollection, personaId: string) =>
  path.join(getWorkspaceDbDir(), 'indexes', collection, `${personaId}.records.json`);
const chainOf = (collection: PersonaShardedCollection, personaId: string) => `persona-copies/${collection}/${personaId}`;

/**
 * For reading many records of one Persona. One file holds a copy of each, so after a start it is read instead of
 * thousands. A copy counts only while its record has the same time and size, so saving a record leaves it alone.
 */
export async function openPersonaCopies(collection: PersonaShardedCollection, personaId: string) {
  const shard = await openPersonaShard(collection, personaId);
  const copies: FolderIndex<unknown> = new FolderIndex<unknown>({
    indexFile: fileOf(collection, personaId),
    folder: path.join(getWorkspaceDbDir(), collection, personaId),
    version: 1,
    read: (files) => inParallel(files, async ({ id, file }) => {
      // Whoever asks for a damaged record reads it again and hears what is wrong.
      const record = await shard.read(id).catch(() => null);
      copies.set(id, record ?? undefined, record ? file : undefined);
    }, FILES_AT_ONCE_WHEN_SOMEBODY_WAITS),
    remove: (id) => copies.set(id, undefined, undefined),
  });
  const read = await new Promise<typeof shard.read>((resolve) => {
    void runInWriteChain(chainOf(collection, personaId), async () => {
      await copies.compare(FILES_AT_ONCE_WHEN_SOMEBODY_WAITS);
      resolve(async (id) => copies.entries.get(id) ?? shard.read(id));
      await copies.save();
    }).catch((error) => log.warn('The copies of the records could not be used; each is read itself.', { collection, personaId, error }))
      .then(() => resolve(shard.read));
  });
  return { ...shard, read };
}

export async function deletePersonaCopies(collection: PersonaShardedCollection, personaId: string): Promise<void> {
  await runInWriteChain(chainOf(collection, personaId), () => fs.rm(fileOf(collection, personaId), { force: true }));
}
