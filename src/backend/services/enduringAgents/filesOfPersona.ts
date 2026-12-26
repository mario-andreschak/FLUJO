import path from 'node:path';
import { getCurrentWorkspace, getWorkspaceDbDir } from '@/utils/workspace';
import { ENDURING_AGENT_COLLECTIONS, LEASE_HOLDERS_COLLECTION } from './collections';
import { personaDeletionTombstoneId } from './ids';

const { personas, leases, deletionTombstones, activities, workItems, memoryItems, mailboxItems, leaseHistory } = ENDURING_AGENT_COLLECTIONS;

/** Holds the indexes of all records of a Persona, see `personaIndex`. */
export const personaIndexFile = (personaId: string): string => path.join(getWorkspaceDbDir(), 'indexes', 'persona-records', `${personaId}.json`);

/** Tells the files that nobody changes without the runtime lock of this Persona. */
export function isFileOfPersona(personaId: string): (file: string) => boolean {
  const db = getWorkspaceDbDir();
  const files = new Set([
    personaIndexFile(personaId),
    ...[personas, leases, LEASE_HOLDERS_COLLECTION].map(collection => path.join(db, collection, `${personaId}.json`)),
    path.join(db, deletionTombstones, `${personaDeletionTombstoneId(getCurrentWorkspace(), personaId)}.json`),
  ]);
  const folders = [activities, workItems, memoryItems, mailboxItems, leaseHistory].map(collection => path.join(db, collection, personaId) + path.sep);
  return file => files.has(file) || folders.some(folder => file.startsWith(folder));
}
