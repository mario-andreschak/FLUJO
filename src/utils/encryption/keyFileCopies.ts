import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getDataDir } from '@/utils/paths';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { atomicWriteWithoutLinks } from '@/backend/services/workspace/backupRestoreFs';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { keyId, metadataRevision, type EncryptionMetadata, type Keyring } from './format';
import { opensStoredSecret } from './storedCiphertext';
import { BACKUP_DIRECTORY, getSystemSecret, openKeyFileBackup, SYSTEM_KEY_DIRECTORY } from './systemKey';

const log = createLogger('utils/encryption/keyFileCopies');
const DIRECTORY = 'key-files';
const RETRY_MS = 60_000;
const TAIL = /^[0-9a-f]{16}\.json$/;

declare global {
  var __flujo_key_file_copies: Map<string, { revision: string; retryAt: number }> | undefined;
}

const folder = (name: string) => path.join(path.resolve(getDataDir()), SYSTEM_KEY_DIRECTORY, name);
const nameStart = (workspace: string) => `${encodeURIComponent(workspace)}-`;

async function filesIn(name: string, workspace: string): Promise<string[]> {
  const start = nameStart(workspace);
  const names = await fs.readdir(folder(name)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  });
  return names.filter(file => file.startsWith(start) && TAIL.test(file.slice(start.length))).map(file => path.join(folder(name), file));
}

/**
 * Keeps a copy of the workspace's key file outside its `db` folder: one for each key, always as the file is now. The copy
 * is as locked as the file itself and opens with the same password or key. Copies of earlier keys, and those from before
 * the move to the system key, go once this key has opened something that is saved. `ring` is what `metadata` holds, opened.
 */
export async function keepKeyFileCopy(metadata: EncryptionMetadata, ring: Keyring): Promise<void> {
  if (isWorkerMode() || metadata.encryption_version !== 2 || metadata.key_id !== keyId(ring)) return;
  const kept = global.__flujo_key_file_copies ??= new Map();
  const key = workspaceCacheKey('key-file-copy');
  const revision = metadataRevision(metadata);
  const last = kept.get(key);
  if (last?.revision === revision && last.retryAt > Date.now()) return;
  const workspace = getCurrentWorkspace();
  try {
    const file = path.join(folder(DIRECTORY), `${nameStart(workspace)}${metadata.key_id.slice(0, 16)}.json`);
    const text = JSON.stringify(metadata);
    if (await fs.readFile(file, 'utf8').catch(() => undefined) !== text) await atomicWriteWithoutLinks(getDataDir(), file, Buffer.from(text));
    const kinds = await Promise.all([DIRECTORY, BACKUP_DIRECTORY].map(name => filesIn(name, workspace)));
    const earlier = kinds.flat().filter(other => other !== file);
    if (earlier.length && await opensStoredSecret(ring)) await Promise.all(earlier.map(other => fs.rm(other, { force: true })));
    kept.set(key, { revision, retryAt: Infinity });
  } catch (error) {
    kept.set(key, { revision, retryAt: Date.now() + RETRY_MS });
    log.warn(`Could not keep a copy of the key file of workspace "${workspace}" yet; trying again later`, error);
  }
}

/**
 * The copies of this workspace's key file, the newest first. Those from before the move to the system key open only with
 * it, and are older than every other one, whatever the time of the file says. A changed copy has another `id`.
 */
export async function keyFileCopies(): Promise<Array<{ id: string; read: () => Promise<unknown> }>> {
  const workspace = getCurrentWorkspace();
  const readBefore = async (file: string) => {
    const secret = await getSystemSecret();
    return secret ? (await openKeyFileBackup(file, secret)).toString('utf8') : '';
  };
  const newestFirst = async (name: string, read: (file: string) => Promise<string>) => {
    const copies = await Promise.all((await filesIn(name, workspace)).map(async file => ({ file, changedAt: (await fs.stat(file)).mtimeMs })));
    return copies.sort((a, b) => b.changedAt - a.changedAt)
      .map(({ file, changedAt }) => ({ id: `${file}@${changedAt}`, read: async () => JSON.parse(await read(file)) as unknown }));
  };
  return (await Promise.all([newestFirst(DIRECTORY, file => fs.readFile(file, 'utf8')), newestFirst(BACKUP_DIRECTORY, readBefore)])).flat();
}

/** For a workspace that is deleted with everything in it. */
export async function forgetKeyFileCopies(workspace: string): Promise<void> {
  const files = await Promise.all([DIRECTORY, BACKUP_DIRECTORY].map(name => filesIn(name, workspace)));
  await Promise.all(files.flat().map(file => fs.rm(file, { force: true })));
}
