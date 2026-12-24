import { promises as fs } from 'node:fs';
import path from 'node:path';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import { listPackedPages, packEntries, readPackedPage } from '@/utils/storage/packedPages';
import { getWorkspaceDataDir } from '@/utils/workspace';

/**
 * The whole form of an agent's records whose daily form was made short or taken away.
 * One folder of packed files per agent, collection and day. Daily work never opens them:
 * the short record says on which day it was put away, and a look at its details reads that day.
 */
export const WHOLE_RECORDS_FOLDER = 'persona-history';

export type WholeRecordCollection = 'activities' | 'behavior-call-pins' | 'flow-dispatches' | 'leases' | 'mailbox-items';

const agentFolder = (personaId: string) => {
  assertSafeCollectionId(personaId);
  return path.join(getWorkspaceDataDir(), 'db', WHOLE_RECORDS_FOLDER, personaId);
};
const dayFolder = (personaId: string, collection: WholeRecordCollection, at: number) =>
  path.join(agentFolder(personaId), collection, new Date(at).toISOString().slice(0, 10));

/** Call it under the agent's runtime lock, before the short records are saved. */
export async function putAwayWholeRecords<T extends { id: string }>(
  personaId: string,
  collection: WholeRecordCollection,
  records: readonly { record: T; at: number }[],
): Promise<void> {
  const days = Map.groupBy(records, ({ at }) => dayFolder(personaId, collection, at));
  for (const [folder, entries] of days) await packEntries(folder, entries.map(({ record }) => record), ({ id }) => id);
}

/** One file after the other, each only once. A record is missing when an earlier FLUJO did not keep its whole form or its file is damaged. */
export async function readWholeRecords<T extends { id: string }>(
  personaId: string,
  collection: WholeRecordCollection,
  wanted: readonly { id: string; at: number }[],
): Promise<Map<string, T>> {
  const found = new Map<string, T>();
  for (const [folder, records] of Map.groupBy(wanted, ({ at }) => dayFolder(personaId, collection, at))) {
    const missing = new Set(records.map(({ id }) => id));
    for (const page of await listPackedPages(folder)) {
      for (const record of await readPackedPage<T>(folder, page)) if (missing.delete(record.id)) found.set(record.id, record);
      if (missing.size === 0) break;
    }
  }
  return found;
}

export async function readWholeRecord<T extends { id: string }>(
  personaId: string,
  collection: WholeRecordCollection,
  id: string,
  at: number,
): Promise<T | undefined> {
  return (await readWholeRecords<T>(personaId, collection, [{ id, at }])).get(id);
}

export async function deleteWholeRecords(personaId: string): Promise<void> {
  await withWorkspaceMutation(() => fs.rm(agentFolder(personaId), { recursive: true, force: true }));
}
