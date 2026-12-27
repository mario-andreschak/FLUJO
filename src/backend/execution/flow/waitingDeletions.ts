import path from 'node:path';
import { promises as fs } from 'node:fs';
import { saveUntilStored } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { runInWriteChain, writeFileAtomic } from '@/utils/storage/backend';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { markConversationDeleted } from './cancellation';

const log = createLogger('backend/execution/flow/waitingDeletions');

/**
 * Deleting chats, however many, is one small file in the trash that names them. Their own files follow one after the
 * other, also after a restart.
 */
interface WaitingDeletion {
  /** The chats whose files still stand where they were. */
  waiting: Set<string>;
  /** Who deleted them, in a FLUJO with several people. */
  by?: string;
  /** The chats the file names. */
  saved: ReadonlySet<string>;
  /** Runs while the storage refuses the file. */
  storing?: Promise<void>;
}
/** By the time of the deletion. */
type WaitingDeletions = Map<number, WaitingDeletion>;

const host = globalThis as typeof globalThis & { __flujoWaitingDeletions?: Map<string, Promise<WaitingDeletions>> };
const known = host.__flujoWaitingDeletions ??= new Map();

export const conversationTrashDir = () => path.join(getWorkspaceDbDir(), 'conversation-trash');
const fileOf = (deletedAt: number) => path.join(conversationTrashDir(), `${deletedAt}.json`);

async function readDeletions(): Promise<WaitingDeletions> {
  const deletions: WaitingDeletions = new Map();
  const names = await retryTransientFileOperation(() => fs.readdir(conversationTrashDir()), { label: 'chat-deletions' }).catch((error) => {
    if (fileErrorCode(error) === 'ENOENT') return [];
    throw error;
  });
  for (const name of names) {
    const [, time] = /^(\d+)\.json$/.exec(name) ?? [];
    if (!time) continue;
    const deletedAt = Number(time);
    try {
      const { ids, by } = JSON.parse(
        await retryTransientFileOperation(() => fs.readFile(fileOf(deletedAt), 'utf8'), { label: 'chat-deletion' }),
      ) as { ids: string[]; by?: string };
      ids.forEach(markConversationDeleted);
      deletions.set(deletedAt, { waiting: new Set(ids), by, saved: new Set(ids) });
    } catch (error) {
      log.warn(`Could not read which chats were deleted at ${deletedAt}; those that did not move yet are back.`, error);
    }
  }
  return deletions;
}

/** Read once. From then on the chats in it count as deleted. */
export function openWaitingDeletions(): Promise<WaitingDeletions> {
  const key = conversationTrashDir();
  const opened = known.get(key) ?? readDeletions();
  known.set(key, opened);
  opened.catch(() => known.delete(key));
  return opened;
}

/** Deleted, although its files still stand where they were. */
export async function isWaitingForTrash(id: string): Promise<boolean> {
  for (const { waiting } of (await openWaitingDeletions()).values()) if (waiting.has(id)) return true;
  return false;
}

const write = (deletedAt: number, deletion: WaitingDeletion) => runInWriteChain(`conversation-trash/${deletedAt}`, async () => {
  const ids = [...deletion.waiting];
  const file = fileOf(deletedAt);
  if (ids.length) {
    await fs.mkdir(conversationTrashDir(), { recursive: true });
    await writeFileAtomic(file, JSON.stringify({ ids, by: deletion.by }));
  } else await retryTransientFileOperation(() => fs.rm(file, { force: true }), { label: 'chat-deletion-done' });
  deletion.saved = new Set(ids);
});

/** A disk that takes no file keeps no chat from being deleted or brought back at once. The file follows when there is room. */
async function save(deletedAt: number, deletion: WaitingDeletion): Promise<void> {
  await write(deletedAt, deletion).catch(error => {
    deletion.storing ??= saveUntilStored(() => write(deletedAt, deletion), { kind: 'chat', id: String(deletedAt), afterFailure: error })
      .catch(refused => log.warn('Could not save which chats were deleted.', refused))
      .finally(() => { deletion.storing = undefined; });
  });
}

export async function addWaitingDeletion(ids: readonly string[], deletedAt: number, by?: string): Promise<void> {
  const deletions = await openWaitingDeletions();
  const deletion = deletions.get(deletedAt) ?? { waiting: new Set(), by, saved: new Set() };
  deletions.set(deletedAt, deletion);
  for (const id of ids) deletion.waiting.add(id);
  await save(deletedAt, deletion);
}

/** The files of this chat are in the trash. When it was the last one, the deletion is over. */
export async function chatMoved(id: string, deletedAt: number): Promise<void> {
  const deletions = await openWaitingDeletions();
  const deletion = deletions.get(deletedAt);
  if (!deletion?.waiting.delete(id) || deletion.waiting.size) return;
  deletions.delete(deletedAt);
  await save(deletedAt, deletion);
}

/** There are chats with these ids again, so no deletion may still mean them after a restart. */
export async function takeOutOfDeletions(ids: ReadonlySet<string>): Promise<void> {
  const deletions = await openWaitingDeletions();
  for (const [deletedAt, deletion] of deletions) {
    const isMeant = !ids.isDisjointFrom(deletion.waiting) || !ids.isDisjointFrom(deletion.saved);
    for (const id of ids) deletion.waiting.delete(id);
    if (!deletion.waiting.size) deletions.delete(deletedAt);
    if (isMeant) await save(deletedAt, deletion);
  }
}
