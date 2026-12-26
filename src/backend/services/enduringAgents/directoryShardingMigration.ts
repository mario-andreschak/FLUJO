import { promises as fs } from 'fs';
import path from 'path';

import {
  listFlatCollectionItems,
  migrateLegacyCollectionItem,
  PERSONA_SHARDED_COLLECTIONS,
  type PersonaShardedCollection,
  writeFileAtomic,
} from '@/utils/storage/backend';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDbDir } from '@/utils/workspace';

import { sharedIndexesAreSplit } from './indexing';
import { withWorkspaceRuntimeLock } from './runtimeLock';

const log = createLogger('backend/services/enduringAgents/directoryShardingMigration');

const MIGRATION_ID = 'enduring-agent-directory-sharding-v2';
const MIGRATION_VERSION = 2 as const;

type MigrationPhase = 'source-removed' | 'conflict';

interface MigrationEntry {
  collection: PersonaShardedCollection;
  personaId: string;
  recordId: string;
  phase: MigrationPhase;
  error?: string;
}

interface DirectoryShardingMigrationState {
  recordKind: 'EnduringAgentDirectoryShardingMigration';
  migrationId: typeof MIGRATION_ID;
  version: typeof MIGRATION_VERSION;
  status: 'in-progress' | 'completed' | 'conflict';
  updatedAt: number;
  entries: Record<string, MigrationEntry>;
}

function statePath(): string {
  return path.join(getWorkspaceDbDir(), `${MIGRATION_ID}.json`);
}

function emptyState(): DirectoryShardingMigrationState {
  return {
    recordKind: 'EnduringAgentDirectoryShardingMigration',
    migrationId: MIGRATION_ID,
    version: MIGRATION_VERSION,
    status: 'in-progress',
    updatedAt: 0,
    entries: {},
  };
}

async function loadState(): Promise<DirectoryShardingMigrationState> {
  let value: unknown;
  try {
    value = JSON.parse(await fs.readFile(statePath(), 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState();
    throw error;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Directory-sharding migration state is malformed.');
  }
  const state = value as Partial<DirectoryShardingMigrationState>;
  if (
    state.recordKind !== 'EnduringAgentDirectoryShardingMigration'
    || state.migrationId !== MIGRATION_ID
    || state.version !== MIGRATION_VERSION
    || !['in-progress', 'completed', 'conflict'].includes(state.status ?? '')
    || !state.entries
    || typeof state.entries !== 'object'
    || Array.isArray(state.entries)
  ) {
    throw new Error('Directory-sharding migration state is malformed.');
  }
  return state as DirectoryShardingMigrationState;
}

async function saveState(state: DirectoryShardingMigrationState): Promise<void> {
  state.updatedAt = Date.now();
  await writeFileAtomic(statePath(), JSON.stringify(state, null, 2));
}

/**
 * Moves the records that lie flat in the five Persona-owned collections into the folder of their Persona, before anything
 * writes there. Each move can be repeated, so after a crash the next start goes on with what still lies flat.
 */
export function migrateEnduringAgentDirectoryShards(): Promise<void> {
  return withWorkspaceRuntimeLock(MIGRATION_ID, async (lock) => {
    await sharedIndexesAreSplit().catch(error => log.warn('The old indexes are not taken apart yet. The first one who needs them tries again.', error));
    const state = await loadState();
    if (state.status === 'completed') return;

    const finish = async (status: DirectoryShardingMigrationState['status']) => {
      state.status = status;
      await lock.assertOwned();
      await saveState(state);
    };
    for (const collection of PERSONA_SHARDED_COLLECTIONS) {
      for (const { id: recordId, personaId } of await listFlatCollectionItems(collection)) {
        const record = { collection, personaId, recordId };
        const key = `${collection}/${recordId}`;
        try {
          await lock.assertOwned();
          await migrateLegacyCollectionItem(collection, personaId, recordId);
          state.entries[key] = { ...record, phase: 'source-removed' };
        } catch (error) {
          state.entries[key] = { ...record, phase: 'conflict', error: error instanceof Error ? error.message : String(error) };
          await finish('conflict');
          throw error;
        }
      }
    }
    await finish('completed');
  });
}
