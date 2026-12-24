import { createReadStream, promises as fs } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { ZipWriter } from '@/backend/utils/zip/zipWriter';
import { conversationFileBytes, listConversationIds, readSavedConversation } from '@/backend/execution/flow/conversationFiles';
import { wholeConversation } from '@/backend/execution/flow/conversationLog';
import { isPersonaConversationSnapshot } from '@/backend/execution/flow/personaConversationOwnership';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { flowService } from '@/backend/services/flow';
import { runResourceFiles } from '@/backend/services/runResources';
import { ordinaryBackupData, redactBackupCredentials } from '@/backend/services/workspace/backupExport';
import { WORKSPACE_LAYOUT_VERSION } from '@/backend/services/workspace/layoutVersion';
import type { BackupContentResult, LeftOut } from '@/shared/types/backup';
import { StorageKey } from '@/shared/types/storage';
import type { SharedState } from '@/backend/execution/flow/types';
import { createLogger } from '@/utils/logger';
import { loadItemForBackup } from '@/utils/storage/backend';
import { isNotThere } from '@/utils/transientFileRetry';
import { getCurrentWorkspace } from '@/utils/workspace';
import { chatFileLines } from './chatFile';
import { BACKUP_INFO, BACKUP_VERSION, CHATS, CHAT_FILES, SHOWN_MESSAGES, STORAGE_KEYS, isDiskFull } from './layout';
import { LeftOutList } from './leftOut';

const log = createLogger('backend/services/backups');
const FILE_BLOCK = 1024 ** 2;

export interface BackupRun {
  /** May hold what was written before an interruption. That is not written again. */
  zip: ZipWriter;
  selections: readonly string[];
  /** What was left out before the interruption. */
  leftOut?: readonly LeftOut[];
  signal?: AbortSignal;
  onProgress?: (bytesDone: number, bytesTotal: number) => void;
  /** Called after each entry, and once before the first. The backup goes on when it is done. */
  onEntry?: (leftOut: LeftOut[]) => Promise<void> | void;
}

/** Nothing that was chosen could be read. */
export class NothingToBackUpError extends Error {}

/** Writes what a person chose, one chat and one file at a time, so the size of the workspace does not matter. */
export async function writeBackup({ zip, selections, leftOut: before = [], signal, onProgress, onEntry }: BackupRun) {
  const leftOut = new LeftOutList(before);
  const written = new Set<string>();
  const unlessStopped = (error: unknown) => { if (signal?.aborted || isDiskFull(error)) throw error; };

  const chats = selections.includes('chatHistory') ? await listConversationIds() : [];
  const bytesOf = new Map<string, number>();
  for (const id of chats) {
    signal?.throwIfAborted();
    const files = await runResourceFiles(id).catch(() => []);
    bytesOf.set(id, await conversationFileBytes(id) + files.reduce((sum, { entry }) => sum + entry.size, 0));
  }
  const bytesTotal = [...bytesOf.values()].reduce((sum, bytes) => sum + bytes, 0);
  let bytesDone = 0;
  const progress = (bytes: number) => onProgress?.(Math.min(bytesDone += bytes, bytesTotal), bytesTotal);
  progress(0);
  await onEntry?.(leftOut.entries);

  const addStored = async (selection: string) => {
    const key = STORAGE_KEYS[selection];
    const name = `storage/${key}.json`;
    if (zip.has(name)) return void written.add(selection);
    let data = key === StorageKey.FLOWS ? await flowService.loadFlowsForBackup() : await loadItemForBackup<unknown>(key, null);
    if (key === StorageKey.CHAT_HISTORY) {
      const entries = Array.isArray(data) ? data : [data];
      const ordinary = entries.filter(entry => !isPersonaConversationSnapshot(entry));
      leftOut.addAgentMemoryChats(entries.length - ordinary.length);
      data = Array.isArray(data) ? ordinary : ordinary[0] ?? null;
    }
    if (data === null || (key === StorageKey.FLOWS && (data as unknown[]).length === 0)) return;
    const text = JSON.stringify(ordinaryBackupData(selection, data), null, 2);
    if (text === undefined) return;
    await zip.file(name, Buffer.from(text));
    leftOut.forget(selection, '');
    if (!Array.isArray(data) || data.length > 0) written.add(selection);
    await onEntry?.(leftOut.entries);
  };

  const addChat = async (id: string, bytes: number) => {
    let left = bytes;
    const passed = (count: number) => { left -= count; progress(count); };
    const chatFile = `${CHATS}${id}.json`;
    if (zip.has(`${CHAT_FILES}${id}/index.json`) || zip.has(chatFile) && (await runResourceFiles(id)).length === 0) written.add('chatHistory');
    else {
      const saved = await readSavedConversation<SharedState>(id);
      if (isPersonaConversationSnapshot(saved)) leftOut.addAgentMemoryChats(1);
      else if (saved) {
        if (saved.conversationId !== id) throw new Error('The chat names another id.');
        const { item, complete } = await wholeConversation(id, saved);
        const title = item.title ?? id;
        for (const name of [id, title]) leftOut.forget('chatHistory', name);
        if (!complete) leftOut.add({ selection: 'chatHistory', name: title, reason: 'incomplete' });
        const { messages = [], ...state } = item;
        const given = new Map(messages.map(message => [message.id, message]));
        const others = shownMessages(item).flatMap((message, index) => isDeepStrictEqual(given.get(message.id), message) ? [] : [{ index, message }]);
        if (others.length > 0) {
          await zip.file(`${SHOWN_MESSAGES}${id}.json`, streamed(chatFileLines({ conversationId: id }, redacted(others))));
        }
        await zip.file(chatFile, streamed(chatFileLines(redactBackupCredentials(state) as Record<string, unknown>, redacted(messages))));
        written.add('chatHistory');
        await onEntry?.(leftOut.entries);
        await addFiles(id, title, passed);
      }
    }
    progress(left);
  };

  const addFiles = async (id: string, chat: string, passed: (bytes: number) => void) => {
    const files = await runResourceFiles(id);
    if (files.length === 0) return;
    for (const { entry, file } of files) {
      signal?.throwIfAborted();
      const name = `${CHAT_FILES}${id}/${entry.id}.dat`;
      if (!file) continue;
      if (zip.has(name)) { passed(entry.size); continue; }
      try {
        const { size } = await fs.stat(file);
        await zip.file(name, counted(createReadStream(file, { signal, highWaterMark: FILE_BLOCK }), passed), { size });
        leftOut.forget('chatHistory', entry.name ?? entry.id, chat);
      } catch (error) {
        unlessStopped(error);
        leftOut.add({ selection: 'chatHistory', name: entry.name ?? entry.id, chat, reason: isNotThere(error) ? 'missing' : 'unreadable' });
      }
      await onEntry?.(leftOut.entries);
    }
    await zip.file(`${CHAT_FILES}${id}/index.json`, Buffer.from(JSON.stringify(files.map(({ entry }) => entry))));
    await onEntry?.(leftOut.entries);
  };

  for (const selection of selections) {
    signal?.throwIfAborted();
    try { await addStored(selection); }
    catch (error) {
      unlessStopped(error);
      log.error(`Could not add ${selection} to the backup`);
      leftOut.add({ selection, name: '', reason: 'unreadable' });
    }
  }
  for (const [id, bytes] of bytesOf) {
    signal?.throwIfAborted();
    try { await addChat(id, bytes); }
    catch (error) {
      unlessStopped(error);
      log.error('Could not add a chat to the backup', { conversationId: id });
      leftOut.add({ selection: 'chatHistory', name: id, reason: 'unreadable' });
    }
  }

  const failed = leftOut.failedSelections();
  if (failed.size > 0 && zip.size === 0) throw new NothingToBackUpError('Nothing that was chosen could be read.');
  const status: 'complete' | 'partial' = failed.size > 0 ? 'partial' : 'complete';
  const selectionResults = Object.fromEntries(selections.map((selection): [string, BackupContentResult] =>
    [selection, failed.has(selection) ? 'failed' : written.has(selection) ? 'completed' : 'empty']));
  await zip.file(BACKUP_INFO, Buffer.from(JSON.stringify({
    status,
    selectionResults,
    leftOut: leftOut.entries,
    version: BACKUP_VERSION,
    timestamp: new Date().toISOString(),
    selections,
    credentials: 'omitted',
    omittedSelections: ['encryptionKey', 'mcpServersFolder'],
    workspace: getCurrentWorkspace(),
    workspaceLayoutVersion: WORKSPACE_LAYOUT_VERSION,
  })));
  await zip.finish();
  onProgress?.(bytesTotal, bytesTotal);
  return { status, selectionResults, leftOut: [...leftOut.entries] };
}

function* redacted(values: Iterable<unknown>): Generator<unknown> {
  for (const value of values) yield redactBackupCredentials(value);
}

async function* streamed(source: Iterable<Buffer>): AsyncGenerator<Buffer> { yield* source; }

async function* counted(chunks: AsyncIterable<Buffer>, count: (bytes: number) => void): AsyncGenerator<Buffer> {
  for await (const chunk of chunks) {
    yield chunk;
    count(chunk.length);
  }
}
