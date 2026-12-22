import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { realpath } from '@/utils/realpath';
import {
  REPLACE_FILE_RETRY_DELAYS_MS,
  isTransientFileError,
  replaceFileWithRetry,
  retryTransientFileOperation,
} from '@/utils/transientFileRetry';
import { withWorkspaceRuntimeLock, type PersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { readNativeHeldFile } from '@/backend/execution/flow/handlers/nativeHeldFile';
import { BookSchema, type OriginalOwnerBook, refuse } from './types';
import { grantsOthers } from '@/utils/privateFileMode';

const MAX_BYTES = 16 * 1024 * 1024;
const empty = (): OriginalOwnerBook => ({ version: 1, accounts: [], enrollments: [], steps: [] });
type HeldBook = { book: OriginalOwnerBook; lock: PersonaRuntimeLock; filename: string; active: boolean };
const scopeRoot = globalThis as typeof globalThis & { __flujoOriginalOwnerBook?: AsyncLocalStorage<HeldBook> };
const held = scopeRoot.__flujoOriginalOwnerBook ??= new AsyncLocalStorage<HeldBook>();
export function originalOwnerFilename(): string {
  // Already excluded from snapshots. This new namespace never opens old host/worker journals.
  return path.join(getWorkspaceDbDir(), 'native-session-origins', 'owner-runtime-v1', 'book.json');
}
function isTransientBookReadError(error: unknown): boolean {
  return isTransientFileError(error)
    || (error instanceof Error && error.message === 'Native source file changed.');
}

async function assertLinkFreeAncestors(startDir: string, allowMissing: boolean): Promise<void> {
  let current = path.resolve(startDir);
  while (true) {
    try {
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()
        || path.relative(current, await realpath(current)) !== '') refuse('original_owner_path_changed');
    } catch (error) {
      if (!allowMissing || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

async function directories(create: boolean) {
  const database = path.resolve(getWorkspaceDbDir());
  const names = [database, path.join(database, 'native-session-origins'), path.dirname(originalOwnerFilename())];
  for (const directory of names) {
    if (create) await fs.mkdir(directory, { recursive: false, mode: 0o700 }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()
      || path.relative(directory, await realpath(directory)) !== '') refuse('original_owner_path_changed');
    if (directory !== database && process.platform !== 'win32'
      && (grantsOthers(stat) || stat.uid !== process.getuid?.())) refuse('original_owner_path_not_private');
  }
  await assertLinkFreeAncestors(path.dirname(originalOwnerFilename()), false);
}

async function readOriginalOwnerBookUnlocked(): Promise<OriginalOwnerBook> {
  const filename = originalOwnerFilename();
  const parentDir = path.dirname(filename);
  try {
    await directories(false);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await assertLinkFreeAncestors(parentDir, true);
      return empty();
    }
    throw error;
  }
  const nativeFilename = path.join(await fs.realpath(parentDir), path.basename(filename));
  let bytes: Buffer;
  try {
    bytes = await retryTransientFileOperation(
      () => readNativeHeldFile(nativeFilename, MAX_BYTES, { privateOwner: true }),
      {
        label: 'original-owner-book-read',
        delaysMs: REPLACE_FILE_RETRY_DELAYS_MS,
        jitterMs: 10,
        isTransient: isTransientBookReadError,
      },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty();
    throw error;
  }
  await directories(false);
  try { return BookSchema.parse(JSON.parse(bytes.toString('utf8'))); }
  catch { return refuse('original_owner_journal_invalid'); }
}

export async function readOriginalOwnerBook(): Promise<OriginalOwnerBook> {
  const current = held.getStore();
  if (current?.active && current.filename === originalOwnerFilename()) return current.book;
  return withWorkspaceRuntimeLock('original-owner', () => readOriginalOwnerBookUnlocked());
}
/** A single cross-process writer covers account revocation, step CAS and budget reservations. */
export async function mutateOriginalOwnerBook<T>(task: (book: OriginalOwnerBook) => Promise<T>): Promise<T> {
  const current = held.getStore();
  if (current?.active && current.filename === originalOwnerFilename()) { await current.lock.assertOwned(); return task(current.book); }
  return withWorkspaceRuntimeLock('original-owner', async lock => {
    await directories(true);
    const book = await readOriginalOwnerBookUnlocked();
    const operation: HeldBook = { book, lock, filename: originalOwnerFilename(), active: true };
    try {
      return await held.run(operation, async () => {
        const result = await task(book);
        await flushOriginalOwnerBook();
        return result;
      });
    } finally { operation.active = false; }
  });
}
/** Explicit durability barrier, including nested Parent commits, BEFORE an effect. */
export async function flushOriginalOwnerBook(): Promise<void> {
  const current = held.getStore();
  if (!current?.active || current.filename !== originalOwnerFilename()) refuse('original_owner_writer_required');
  BookSchema.parse(current.book);
  const bytes = Buffer.from(JSON.stringify(current.book));
  if (bytes.length > MAX_BYTES) refuse('original_owner_journal_full');
  const filename = current.filename;
  const temporary = path.join(path.dirname(filename), `.pending-${randomUUID()}`);
  let committed = false;
  const handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
    | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    await handle.writeFile(bytes); await handle.sync(); await handle.close();
    await replaceFileWithRetry(temporary, filename, {
      label: 'original-owner-book-replace',
      beforeAttempt: async () => {
        await directories(false);
        await current.lock.assertOwned();
      },
    });
    committed = true;
    if (process.platform !== 'win32') {
      const parent = await fs.open(path.dirname(filename), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { await parent.sync(); } finally { await parent.close(); }
    }
  } finally {
    await handle.close().catch(() => {});
    if (!committed) await fs.unlink(temporary).catch(() => {});
  }
}
