import { createReadStream, promises as fs } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { ZipWriter } from '@/backend/utils/zip/zipWriter';
import { conversationFileBytes, listConversationIds, readSavedConversation } from '@/backend/execution/flow/conversationFiles';
import { listConversationSummaries } from '@/backend/execution/flow/conversationIndex';
import { wholeConversation } from '@/backend/execution/flow/conversationLog';
import { isPersonaConversationSnapshot } from '@/backend/execution/flow/personaConversationOwnership';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { flowService } from '@/backend/services/flow';
import { runResourceFiles } from '@/backend/services/runResources';
import { ordinaryBackupDataForWrite, redactBackupCredentials } from '@/backend/services/workspace/backupExport';
import { WORKSPACE_LAYOUT_VERSION } from '@/backend/services/workspace/layoutVersion';
import type { BackupContentResult, LeftOut } from '@/shared/types/backup';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { isPersonaControlledPlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import type { SharedState } from '@/backend/execution/flow/types';
import { createLogger } from '@/utils/logger';
import { loadItemForBackup } from '@/utils/storage/backend';
import { isDiskFull, isNotThere } from '@/utils/transientFileRetry';
import { getCurrentWorkspace, readWorkspaceMetadata } from '@/utils/workspace';
import { chatFileLines } from './chatFile';
import { BACKUP_INFO, BACKUP_VERSION, CHATS, CHAT_FILES, SHOWN_MESSAGES, STORAGE_KEYS, isRecord } from './layout';
import { LeftOutList } from './leftOut';
import { isTextContent, RoomToCome } from './roomToCome';

const log = createLogger('backend/services/backups');
const FILE_BLOCK = 1024 ** 2;

export interface BackupRun {
  /** May hold what was written before an interruption. That is not written again. */
  zip: ZipWriter;
  selections: readonly string[];
  /** When the backup began. What changes from then on is newer than the backup. */
  since?: number;
  /** What was left out before the interruption. */
  leftOut?: readonly LeftOut[];
  signal?: AbortSignal;
  /** `roomToCome` is what the rest will take on the disk. */
  onProgress?: (bytesDone: number, bytesTotal: number, roomToCome: number) => void;
  /** Called after each entry, and once before the first. The backup goes on when it is done. */
  onEntry?: (leftOut: LeftOut[]) => Promise<void> | void;
  /** Called again and again while a file is copied. */
  whileCopying?: () => Promise<void> | void;
}

interface Sizes { text: number; other: number }
const namesOf = (id: string) => ({
  chatFile: `${CHATS}${id}.json`, shownFile: `${SHOWN_MESSAGES}${id}.json`, listFile: `${CHAT_FILES}${id}/index.json`,
  file: (fileId: string) => `${CHAT_FILES}${id}/${fileId}.dat`,
});
const isText = ({ kind, name = '', mimeType }: RunResourceEntry) => kind === 'text' || isTextContent(name, mimeType);

/** Nothing that was chosen could be read. */
export class NothingToBackUpError extends Error {}

/** Writes what a person chose, one chat and one file at a time, so the size of the workspace does not matter. */
export async function writeBackup({ zip, selections, since = Date.now(), leftOut: before = [], signal, onProgress, onEntry, whileCopying }: BackupRun) {
  const leftOut = new LeftOutList(before);
  const written = new Set<string>();
  const unlessStopped = (error: unknown) => { if (signal?.aborted || isDiskFull(error)) throw error; };

  const chats = selections.includes('chatHistory') ? await listConversationIds() : [];
  /** What is not in the file yet. */
  const sizesOf = new Map<string, Sizes>();
  const room = new RoomToCome();
  let bytesTotal = 0;
  let bytesDone = 0;
  for (const id of chats) {
    signal?.throwIfAborted();
    const { chatFile, shownFile, listFile, file } = namesOf(id);
    const left = { text: 0, other: 0 };
    const count = (bytes: number, isText: boolean, name: string, second = name) => {
      bytesTotal += bytes;
      if (zip.has(name) || zip.has(listFile)) {
        bytesDone += bytes;
        if (isText) room.learn(bytes, zip, [...new Set([name, second])]);
      } else {
        left[isText ? 'text' : 'other'] += bytes;
        room.add(bytes, isText);
      }
    };
    count(await conversationFileBytes(id), true, chatFile, shownFile);
    for (const { entry } of await runResourceFiles(id).catch(() => [])) count(entry.size, isText(entry), file(entry.id));
    sizesOf.set(id, left);
  }
  const progress = (bytes: number, isText: boolean) => {
    room.done(bytes, isText);
    onProgress?.(Math.min(bytesDone += bytes, bytesTotal), bytesTotal, room.bytes);
  };
  progress(0, true);
  await onEntry?.(leftOut.entries);

  const addStored = async (selection: string, key: StorageKey) => {
    const name = `storage/${key}.json`;
    let data = key === StorageKey.FLOWS ? await flowService.loadFlowsForBackup() : await loadItemForBackup<unknown>(key, null);
    if (key === StorageKey.CHAT_HISTORY) {
      const entries = Array.isArray(data) ? data : [data];
      const ordinary = entries.filter(entry => !isPersonaConversationSnapshot(entry));
      leftOut.addOfAgentMemory('chatHistory', entries.length - ordinary.length);
      data = Array.isArray(data) ? ordinary : ordinary[0] ?? null;
    }
    if (key === StorageKey.PLANNED_EXECUTIONS && isRecord(data)) {
      const executions = Array.isArray(data.executions) ? data.executions : [];
      const ordinary = executions.filter(execution => !isPersonaControlledPlannedExecution(execution));
      leftOut.addOfAgentMemory('automations', executions.length - ordinary.length);
      data = ordinary;
    }
    if (zip.has(name)) return void written.add(selection);
    if (data === null || ((key === StorageKey.FLOWS || key === StorageKey.PLANNED_EXECUTIONS) && (data as unknown[]).length === 0)) return;
    const text = JSON.stringify(await ordinaryBackupDataForWrite(selection, data), null, 2);
    if (text === undefined) return;
    await zip.file(name, Buffer.from(text));
    leftOut.forget(selection, '');
    if (!Array.isArray(data) || data.length > 0) written.add(selection);
    await onEntry?.(leftOut.entries);
  };

  const addChat = async (id: string, left: Sizes) => {
    const passed = (count: number, isText: boolean) => { left[isText ? 'text' : 'other'] -= count; progress(count, isText); };
    const { chatFile, shownFile, listFile } = namesOf(id);
    if (zip.has(listFile) || zip.has(chatFile) && (await runResourceFiles(id)).length === 0) written.add('chatHistory');
    else {
      const saved = await readSavedConversation<SharedState>(id);
      if (isPersonaConversationSnapshot(saved)) leftOut.addOfAgentMemory('chatHistory', 1);
      else if (saved) {
        if (saved.conversationId !== id) throw new Error('The chat names another id.');
        const title = saved.title ?? id;
        if (!zip.has(chatFile)) {
          const { item, complete } = await wholeConversation(id, saved);
          for (const name of [id, title]) leftOut.forget('chatHistory', name);
          if (!complete) leftOut.add({ selection: 'chatHistory', name: title, reason: 'incomplete' });
          const { messages = [], ...state } = item;
          const given = new Map(messages.map(message => [message.id, message]));
          const others = shownMessages(item).flatMap((message, index) => isDeepStrictEqual(given.get(message.id), message) ? [] : [{ index, message }]);
          if (others.length > 0) {
            await zip.file(shownFile, streamed(chatFileLines({ conversationId: id }, redacted(others))));
          }
          await zip.file(chatFile, streamed(chatFileLines(redactBackupCredentials(state) as Record<string, unknown>, redacted(messages))));
          const bytes = await conversationFileBytes(id);
          room.learn(bytes, zip, [chatFile, shownFile]);
          passed(Math.min(bytes, left.text), true);
        }
        written.add('chatHistory');
        await onEntry?.(leftOut.entries);
        await addFiles(id, title, passed);
      }
    }
    progress(left.text, true);
    progress(left.other, false);
  };

  const addFiles = async (id: string, chat: string, passed: (bytes: number, isText: boolean) => void) => {
    const files = await runResourceFiles(id);
    if (files.length === 0) return;
    const names = namesOf(id);
    for (const { entry, file } of files) {
      signal?.throwIfAborted();
      const name = names.file(entry.id);
      if (!file || zip.has(name)) continue;
      let copied = 0;
      try {
        const { size } = await fs.stat(file);
        await zip.file(name, counted(createReadStream(file, { signal, highWaterMark: FILE_BLOCK }), async bytes => {
          copied += bytes;
          passed(bytes, isText(entry));
          await whileCopying?.();
        }), { size });
        if (isText(entry)) room.learn(entry.size, zip, [name]);
        leftOut.forget('chatHistory', entry.name ?? entry.id, chat);
      } catch (error) {
        passed(-copied, isText(entry));
        unlessStopped(error);
        leftOut.add({ selection: 'chatHistory', name: entry.name ?? entry.id, chat, reason: isNotThere(error) ? 'missing' : 'unreadable' });
      }
      await onEntry?.(leftOut.entries);
    }
    await zip.file(names.listFile, Buffer.from(JSON.stringify(files.map(({ entry }) => entry))));
    await onEntry?.(leftOut.entries);
  };

  for (const selection of selections) {
    signal?.throwIfAborted();
    for (const key of STORAGE_KEYS[selection] ?? []) {
      try { await addStored(selection, key); }
      catch (error) {
        unlessStopped(error);
        log.error(`Could not add ${selection} to the backup`);
        leftOut.add({ selection, name: '', reason: 'unreadable' });
      }
    }
  }
  for (const [id, sizes] of sizesOf) {
    signal?.throwIfAborted();
    try { await addChat(id, sizes); }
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
  const chatTitles = sizesOf.size === 0 ? {} : Object.fromEntries((await listConversationSummaries())
    .filter(({ id }) => zip.has(namesOf(id).chatFile)).map(({ id, title }) => [id, title]));
  await zip.file(BACKUP_INFO, Buffer.from(JSON.stringify({
    status,
    selectionResults,
    chatTitles,
    leftOut: leftOut.entries,
    version: BACKUP_VERSION,
    timestamp: new Date(since).toISOString(),
    selections,
    credentials: 'omitted',
    omittedSelections: ['encryptionKey', 'mcpServersFolder'],
    workspace: getCurrentWorkspace(),
    workspaceTitle: (await readWorkspaceMetadata()).title,
    workspaceLayoutVersion: WORKSPACE_LAYOUT_VERSION,
  })));
  await zip.finish();
  onProgress?.(bytesTotal, bytesTotal, 0);
  return { status, selectionResults, leftOut: [...leftOut.entries] };
}

function* redacted(values: Iterable<unknown>): Generator<unknown> {
  for (const value of values) yield redactBackupCredentials(value);
}

async function* streamed(source: Iterable<Buffer>): AsyncGenerator<Buffer> { yield* source; }

async function* counted(chunks: AsyncIterable<Buffer>, count: (bytes: number) => Promise<void>): AsyncGenerator<Buffer> {
  for await (const chunk of chunks) {
    yield chunk;
    await count(chunk.length);
  }
}
