import crypto from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { assertSafeCollectionId, writeFileAtomic } from '@/utils/storage/backend';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import {
  getConversationIndexSummary,
  refreshConversationInIndex,
  removeConversationFromIndex,
} from './conversationIndex';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/conversationTrash');
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

interface TrashManifest {
  version: 1;
  id: string;
  deletedAt: number;
  paths: string[];
  summary?: ConversationSummary;
}

export interface ConversationTrashRecord {
  id: string;
  deletedAt: number;
  directory: string;
}

const runtime = globalThis as typeof globalThis & {
  __flujoConversationTrashTimers?: Map<string, ReturnType<typeof setTimeout>>;
};

function timers(): Map<string, ReturnType<typeof setTimeout>> {
  return runtime.__flujoConversationTrashTimers ??= new Map();
}

function dbDir(): string {
  return path.join(getWorkspaceDataDir(), 'db');
}

function trashDir(): string {
  return path.join(dbDir(), 'trash');
}

function artifactPaths(id: string): string[] {
  return [
    path.join('conversations', `${id}.json`),
    path.join('conversation-summaries', `${id}.json`),
    path.join('conversation-messages', id),
    path.join('chat-projects', `${id}.json`),
    path.join('conversation-logs', `${id}.jsonl`),
    path.join('model-turns', id),
    path.join('run-resources', id),
  ];
}

async function exists(filename: string): Promise<boolean> {
  return fs.access(filename).then(() => true, () => false);
}

async function moveIfPresent(source: string, target: string): Promise<boolean> {
  if (!await exists(source)) return false;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await retryTransientFileOperation(() => fs.rename(source, target), {
    label: 'conversation-trash-move',
  });
  return true;
}

async function readManifest(directory: string): Promise<TrashManifest | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8')) as Partial<TrashManifest>;
    if (
      value.version === 1
      && typeof value.id === 'string'
      && typeof value.deletedAt === 'number'
      && Array.isArray(value.paths)
      && value.paths.every(item => typeof item === 'string')
    ) return value as TrashManifest;
  } catch {
    return undefined;
  }
  return undefined;
}

async function trashRecords(): Promise<Array<ConversationTrashRecord & { manifest: TrashManifest }>> {
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = await fs.readdir(trashDir(), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const records: Array<ConversationTrashRecord & { manifest: TrashManifest }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(trashDir(), entry.name);
    const manifest = await readManifest(directory);
    if (manifest) records.push({ id: manifest.id, deletedAt: manifest.deletedAt, directory, manifest });
  }
  return records;
}

async function scheduleNextSweep(): Promise<void> {
  const key = workspaceCacheKey('conversation-trash-sweep');
  const existing = timers().get(key);
  if (existing) clearTimeout(existing);
  const records = await trashRecords();
  if (records.length === 0) {
    timers().delete(key);
    return;
  }
  const next = Math.min(...records.map(record => record.deletedAt + RETENTION_MS));
  const timer = setTimeout(() => {
    timers().delete(key);
    void emptyExpiredConversationTrash()
      .catch(error => log.warn('Could not empty expired conversation trash; it will retry.', error))
      .then(scheduleNextSweep);
  }, Math.min(MAX_TIMER_DELAY_MS, Math.max(0, next - Date.now())));
  timer.unref?.();
  timers().set(key, timer);
}

export async function startConversationTrashMaintenance(): Promise<void> {
  await emptyExpiredConversationTrash();
  await scheduleNextSweep();
}

export async function trashConversationFiles(
  id: string,
  options: { deletedAt?: number } = {},
): Promise<ConversationTrashRecord> {
  assertSafeCollectionId(id);
  const deletedAt = options.deletedAt ?? Date.now();
  const summary = await getConversationIndexSummary(id);
  const directory = path.join(trashDir(), `${deletedAt}-${id}-${crypto.randomUUID()}`);
  const candidates = artifactPaths(id);
  await fs.mkdir(directory, { recursive: true });
  const manifest: TrashManifest = {
    version: 1,
    id,
    deletedAt,
    paths: candidates,
    ...(summary ? { summary: { ...summary, deletedAt } } : {}),
  };
  await writeFileAtomic(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
  for (const relative of candidates) {
    await moveIfPresent(path.join(dbDir(), relative), path.join(directory, relative));
  }
  await removeConversationFromIndex(id);
  await scheduleNextSweep();
  return { id, deletedAt, directory };
}

export async function listDeletedConversationSummaries(): Promise<ConversationSummary[]> {
  const records = (await trashRecords()).sort((left, right) => right.deletedAt - left.deletedAt);
  const latest = new Map<string, ConversationSummary>();
  for (const record of records) {
    if (!latest.has(record.id) && record.manifest.summary) {
      latest.set(record.id, record.manifest.summary);
    }
  }
  return [...latest.values()];
}

export async function restoreConversationFromTrash(id: string): Promise<{
  id: string;
  restored: boolean;
  restoredIds: string[];
}> {
  assertSafeCollectionId(id);
  const allRecords = (await trashRecords())
    .sort((left, right) => right.deletedAt - left.deletedAt);
  if (!allRecords.some(record => record.id === id)) {
    return { id, restored: false, restoredIds: [] };
  }
  const restoredIds = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const record of allRecords) {
      const summary = record.manifest.summary;
      if (
        restoredIds.has(record.id)
        || summary?.rootConversationId === id
        || Boolean(summary?.parentConversationId && restoredIds.has(summary.parentConversationId))
      ) {
        if (!restoredIds.has(record.id)) changed = true;
        restoredIds.add(record.id);
      }
    }
  }
  const records = allRecords.filter(record => restoredIds.has(record.id));
  for (const restoredId of restoredIds) {
    if (await Promise.all(artifactPaths(restoredId).map(relative => exists(path.join(dbDir(), relative))))
      .then(values => values.some(Boolean))) {
      await trashConversationFiles(restoredId);
    }
  }
  for (const record of records) {
    for (const relative of record.manifest.paths) {
      await moveIfPresent(path.join(record.directory, relative), path.join(dbDir(), relative));
    }
    await fs.rm(record.directory, { recursive: true, force: true });
  }
  await Promise.all([...restoredIds].map(restoredId => refreshConversationInIndex(restoredId)));
  await scheduleNextSweep();
  return { id, restored: true, restoredIds: [...restoredIds] };
}

export async function emptyExpiredConversationTrash(
  now = Date.now(),
): Promise<{ removed: number }> {
  const records = await trashRecords();
  let removed = 0;
  for (const record of records) {
    if (record.deletedAt + RETENTION_MS > now) continue;
    await retryTransientFileOperation(
      () => fs.rm(record.directory, { recursive: true, force: true }),
      { label: 'conversation-trash-empty' },
    );
    removed += 1;
  }
  return { removed };
}

export function resetConversationTrashForTests(): void {
  for (const timer of timers().values()) clearTimeout(timer);
  timers().clear();
}
