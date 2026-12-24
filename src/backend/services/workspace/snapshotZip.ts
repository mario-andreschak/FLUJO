import { readZipMembers, zipMemberChunks, type StoredZipMember, type ZipInput } from '@/backend/utils/zip/zipReader';
import { DIRECTORY_TYPE, FILE_TYPE } from '@/backend/utils/zip/zipFormat';
import { getSnapshotLimits } from './snapshotTransfer';

export type SnapshotZipMember = StoredZipMember;
export const snapshotMemberChunks = zipMemberChunks;
export const MANIFEST_PATH = 'snapshot-manifest.json';

/** The entries of a snapshot, after checking that each names one plain file or folder of its own. */
export async function inspectSnapshotZip(input: ZipInput, maxFileBytes: number, maxBytes: number,
  safeMember: (name: string, directory?: boolean) => string): Promise<SnapshotZipMember[]> {
  const { maxManifestBytes } = getSnapshotLimits();
  const spare = maxBytes === Infinity ? 0 : maxManifestBytes;
  const members = await readZipMembers(input);
  const names = new Map<string, boolean>();
  let total = 0;
  for (const { name, directory, mode, size } of members) {
    const identity = safeMember(name, directory).normalize('NFC').toLowerCase();
    if (names.has(identity)) throw new Error('Snapshot contains duplicate or case-aliased archive paths.');
    names.set(identity, directory);
    const type = mode & 0o170000;
    if (type && type !== (directory ? DIRECTORY_TYPE : FILE_TYPE)) throw new Error('Snapshot links and special files are unsupported.');
    total += size;
    if ((directory && size !== 0) || size > (name === MANIFEST_PATH ? Math.max(maxFileBytes, maxManifestBytes) : maxFileBytes)
        || total > maxBytes + spare) throw new Error('Snapshot is larger than FLUJO_SNAPSHOT_MAX_BYTES or FLUJO_SNAPSHOT_MAX_FILE_BYTES allow on this computer.');
  }
  for (const { name, directory } of members) {
    const parts = safeMember(name, directory).split('/');
    for (let length = 1; length < parts.length; length++) {
      if (names.get(parts.slice(0, length).join('/').normalize('NFC').toLowerCase()) === false) throw new Error('Snapshot contains a file/directory path conflict.');
    }
  }
  return members;
}
