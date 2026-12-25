import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { conversationFileStats } from '@/backend/execution/flow/conversationFiles';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { isDiskFull, STORAGE_KEYS } from '@/backend/services/backups/layout';
import { readBackup, type RestoredEntry } from '@/backend/services/backups/readBackup';
import { LastingJobs, type LastingJob } from '@/backend/services/lastingJobs';
import { diskSpace } from '@/backend/services/storageCare/diskSpace';
import { uploadPath } from '@/backend/services/uploads';
import { isAtWork, type BringingIn, type NotRead, type NotReadReason } from '@/shared/types/broughtChats';
import type { ZipInput } from '@/backend/utils/zip/zipReader';
import { createLogger } from '@/utils/logger';
import { v5 as uuidv5 } from 'uuid';
import { removeWithRetry } from '@/utils/transientFileRetry';
import { waitingLine } from '@/utils/waitingLine';
import { bringIn, foldersOfChats } from './bringIn';
import { NoExportError, openExport } from './exportFile';
import { sourcesOf } from './here';
import { startReading, UnknownFormatError, type ChatSource } from './types';

const log = createLogger('backend/services/otherChats');
const SAVE_EVERY_MS = 1_000;
const LOOK_AGAIN_MS = 5_000;

export type ChatsFrom = { chats: Array<{ id: string; title: string }> } | { uploadId: string; fileName: string };

interface StoredJob extends BringingIn, LastingJob {
  from: ChatsFrom;
  /** The person who asked for it may bring back a backup. */
  mayRestore: boolean;
  /** So many of them are over. */
  done: number;
  /** Of a backup: the chats that were here before, and what came back so far. */
  backup?: { here: string[]; cameBack: RestoredEntry[] };
  /** What the one that comes now takes on the disk. */
  roomToCome: number;
}

const jobs = new LastingJobs<StoredJob>({
  folder: 'chat-imports',
  isAtWork,
  work: untilDone,
  unreadable: (id, createdAt) => (
    { id, createdAt, state: 'failed', progress: 0, came: [], alreadyHere: 0, damaged: 0, notRead: [], from: { chats: [] }, mayRestore: false, done: 0, roomToCome: 0 }
  ),
});
const line = waitingLine('chat-imports', { places: () => 1 });

async function saveOver(job: StoredJob): Promise<void> {
  job.done += 1;
  job.title = undefined;
  await jobs.save(job);
}

/** Brings one chat in. What cannot be read is named, and the others come all the same. */
async function bringOne(job: StoredJob, source: ChatSource, folders: ReturnType<typeof foldersOfChats>, signal: AbortSignal, noteProgress: (bytes: number) => void): Promise<void> {
  const reading = startReading();
  const watch = setInterval(() => noteProgress(reading.bytes), SAVE_EVERY_MS / 2);
  Object.assign(job, { title: source.title, roomToCome: source.bytes });
  try {
    const { chat, title, came } = await bringIn(source, { signal, folders, reading });
    if (came === 'nothing') job.alreadyHere += 1;
    else job.came.push({ chat, title, isNew: came === 'new' });
    job.damaged += reading.damaged;
  } catch (error) {
    if (signal.aborted || isDiskFull(error)) throw error;
    log.warn('A chat of another app could not be brought in', { app: source.app, version: source.version, error });
    const reason: NotReadReason = error instanceof UnknownFormatError ? 'format' : 'unreadable';
    job.notRead.push({ title: source.title, reason, app: source.app, version: source.version });
  } finally {
    clearInterval(watch);
  }
}

async function bringChosen(job: StoredJob, chosen: Array<{ id: string; title: string }>, signal: AbortSignal): Promise<void> {
  const leaveOut = (from: number, reason: NotReadReason) => job.notRead.push(...chosen.slice(from).map(({ title }): NotRead => ({ title, reason })));
  if (!await mayStartHostProgram()) {
    leaveOut(job.done, 'not-allowed');
    return;
  }
  const sources = await sourcesOf(chosen.map(({ id }) => id));
  const folders = foldersOfChats();
  const bytesOf = (chats: typeof chosen) => chats.reduce((sum, { id }) => sum + (sources.get(id)?.bytes ?? 0), 0);
  const total = Math.max(1, bytesOf(chosen));
  let read = bytesOf(chosen.slice(0, job.done));
  for (const { id, title } of chosen.slice(job.done)) {
    const source = sources.get(id);
    if (source) await bringOne(job, source, folders, signal, bytes => { job.progress = Math.min(1, (read + bytes) / total); });
    else job.notRead.push({ title, reason: 'gone' });
    read += source?.bytes ?? 0;
    job.progress = read / total;
    await saveOver(job);
  }
}

/** The chats of a backup of FLUJO that are not here. The ones that are stay as they are. */
async function bringFromBackup(job: StoredJob, { backup: input, ids }: { backup: ZipInput; ids: string[] }, signal: AbortSignal): Promise<void> {
  if (!job.mayRestore) {
    job.notRead.push({ title: job.fileName ?? '', reason: 'not-allowed' });
    return;
  }
  if (!job.backup) {
    const here: string[] = [];
    for (const id of ids) if (await conversationFileStats(id)) here.push(id);
    job.backup = { here, cameBack: [] };
    await jobs.save(job);
  }
  const { here, cameBack } = job.backup;
  let saved = Date.now();
  const { leftOut = [] } = await readBackup({
    input, selections: ['chatHistory'], keep: new Set(here), unpackTo: path.join(jobs.folderOf(job.id), 'unpacked.dat'), signal,
    before: [{ entry: `storage/${STORAGE_KEYS.chatHistory}.json`, selection: 'chatHistory', restored: 0 }, ...cameBack],
    newId: id => uuidv5(id, job.id),
    onProgress: (done, total) => { job.progress = done / Math.max(1, total); },
    onEntry: async entry => {
      if (entry) cameBack.push(entry);
      if (Date.now() - saved < SAVE_EVERY_MS) return;
      await jobs.save(job);
      saved = Date.now();
    },
  });
  const chats = await openConversationIndex();
  const isHere = new Set(here);
  job.alreadyHere = here.length;
  job.came = ids.flatMap(id => {
    const chat = isHere.has(id) ? undefined : chats.get(id);
    return chat ? [{ chat: id, title: chat.title, isNew: true }] : [];
  });
  job.notRead.push(...leftOut.map(({ name, chat }): NotRead => ({ title: chat ?? name, reason: 'unreadable' })));
}

/** The file lies next to the job, so that no clean-up of uploads can take it away. */
const fileOf = ({ id }: StoredJob) => path.join(jobs.folderOf(id), 'chats.dat');

async function bringFromFile(job: StoredJob, uploadId: string, signal: AbortSignal): Promise<void> {
  const file = fileOf(job);
  if (!await fs.access(file).then(() => true, () => false)) await fs.rename(uploadPath(uploadId), file);
  const opened = await openExport(file);
  try {
    if ('backup' in opened) return await bringFromBackup(job, opened, signal);
    const folders = foldersOfChats();
    let at = 0;
    for await (const { source, progress } of opened.chats()) {
      signal.throwIfAborted();
      if (at++ < job.done) continue;
      if (source) await bringOne(job, source, folders, signal, () => undefined);
      else job.notRead.push({ title: job.fileName ?? '', reason: 'format' });
      job.progress = progress;
      await saveOver(job);
    }
  } finally {
    await opened.close();
  }
}

async function untilDone(job: StoredJob, signal: AbortSignal): Promise<void> {
  for (;;) {
    try {
      return await line.run(async () => {
        job.state = 'running';
        await jobs.save(job);
        if ('chats' in job.from) await bringChosen(job, job.from.chats, signal);
        else await bringFromFile(job, job.from.uploadId, signal);
        Object.assign(job, { state: 'finished', progress: 1, title: undefined });
        await jobs.save(job);
        await removeWithRetry(fileOf(job));
      }, { signal });
    } catch (error) {
      if (signal.aborted) return;
      if (!isDiskFull(error)) {
        if (!(error instanceof NoExportError)) log.error('Bringing in chats ended with an error', { id: job.id, error });
        job.state = 'failed';
        await jobs.save(job);
        return removeWithRetry(fileOf(job));
      }
      job.state = 'disk-full';
      do await pause(LOOK_AGAIN_MS, undefined, { signal }); while ((await diskSpace()).free <= job.roomToCome);
    }
  }
}

const shown = ({ from: _from, mayRestore: _mayRestore, done: _done, roomToCome: _roomToCome, backup: _backup, startedBy: _startedBy, worker: _worker, ...job }: StoredJob): BringingIn => job;

const isOwn = ({ startedBy }: StoredJob) => startedBy === currentAccountPrincipal()?.userId;

/** Chats of the other apps on this computer, by the ids FLUJO gave them, or a file with chats. What came before is forgotten, its chats stay. */
export async function startBringingIn(from: ChatsFrom): Promise<BringingIn> {
  const job: StoredJob = {
    id: randomUUID(), createdAt: Date.now(), state: 'waiting', progress: 0, came: [], alreadyHere: 0, damaged: 0, notRead: [],
    from, mayRestore: !await workspaceAdminStepRefused(), done: 0, roomToCome: 0, startedBy: currentAccountPrincipal()?.userId,
    ...('uploadId' in from ? { fileName: from.fileName } : {}),
  };
  const before = await jobs.loadAll();
  await jobs.save(job);
  await jobs.start(job);
  for (const old of before) if (isOwn(old) && !isAtWork(old)) await jobs.remove(old.id);
  return shown(job);
}

/** What the person who asks is bringing in or brought in, the newest first. */
export async function listBringingIn(): Promise<BringingIn[]> {
  return (await jobs.loadAll()).filter(isOwn).sort((left, right) => right.createdAt - left.createdAt).map(shown);
}

/** Stops it when it is at work, and forgets it. The chats that came stay. */
export async function endBringingIn(id: string): Promise<void> {
  const job = await jobs.load(id);
  if (job && isOwn(job)) await jobs.remove(id);
}

export const stopBringingIn = (): Promise<void> => jobs.pauseAll();

/** What FLUJO was at when it stopped goes on. */
export const resumeBringingIn = (): Promise<{ resumed: number }> => jobs.resumeInterrupted();
