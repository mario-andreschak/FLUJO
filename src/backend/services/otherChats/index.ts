import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { conversationFileStats } from '@/backend/execution/flow/conversationFiles';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { whoAsks, workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { STORAGE_KEYS } from '@/backend/services/backups/layout';
import { readBackup, type RestoredEntry } from '@/backend/services/backups/readBackup';
import { asLines, readJournal } from '@/backend/services/backups/resumableZip';
import { LastingJobs, type LastingJob } from '@/backend/services/lastingJobs';
import { diskSpace } from '@/backend/services/storageCare/diskSpace';
import { uploadPath } from '@/backend/services/uploads';
import { isAtWork, type BringingIn, type NotRead, type NotReadReason } from '@/shared/types/broughtChats';
import type { ZipInput } from '@/backend/utils/zip/zipReader';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS } from '@/utils/inParallel';
import { createLogger } from '@/utils/logger';
import { v5 as uuidv5 } from 'uuid';
import { isDiskFull, removeWithRetry } from '@/utils/transientFileRetry';
import { waitingLine } from '@/utils/waitingLine';
import { bringIn, foldersOfChats, setupsOfChats } from './bringIn';
import { openExport } from './exportFile';
import { sourcesOf } from './here';
import { BringInError, startReading, UnknownFormatError, type ChatSource } from './types';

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
  /** So many things in the file are no chats FLUJO knows. */
  unknown: number;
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
    { id, createdAt, state: 'failed', progress: 0, came: [], alreadyHere: 0, damaged: 0, notRead: [], from: { chats: [] }, mayRestore: false, done: 0, unknown: 0, roomToCome: 0 }
  ),
});
const line = waitingLine('chat-imports', { places: () => 1 });
const journalOf = ({ id }: StoredJob) => path.join(jobs.folderOf(id), 'journal.jsonl');

interface JournalStep {
  index?: number;
  came?: BringingIn['came'][number];
  alreadyHere?: number;
  damaged?: number;
  notRead?: NotRead;
  unknown?: number;
}

async function openStepSaver(job: StoredJob) {
  const journal = journalOf(job);
  const journaled = await readJournal<JournalStep>(journal);
  await fs.writeFile(journal, asLines(journaled), { mode: 0o600 });
  const doneIndices = new Set<number>();
  journaled.forEach((step, pos) => doneIndices.add(step.index ?? pos));
  for (let i = 0; i < job.done; i += 1) doneIndices.add(i);
  const unsaved = journaled.slice(job.done);
  for (const step of unsaved) {
    job.done += 1;
    if (step.came) job.came.push(step.came);
    job.alreadyHere += step.alreadyHere ?? 0;
    job.damaged += step.damaged ?? 0;
    if (step.notRead) job.notRead.push(step.notRead);
    job.unknown += step.unknown ?? 0;
  }
  if (unsaved.length > 0) await jobs.save(job);
  let saved = Date.now();
  let dirty = false;
  let writing = Promise.resolve();
  return {
    doneIndices,
    step(entry: JournalStep): Promise<void> {
      const next = writing.then(async () => {
        job.done += 1;
        job.title = undefined;
        await fs.appendFile(journal, asLines([entry]));
        if (Date.now() - saved < SAVE_EVERY_MS) {
          dirty = true;
          return;
        }
        await jobs.save(job);
        saved = Date.now();
        dirty = false;
      });
      writing = next.catch(() => undefined);
      return next;
    },
    async flush(): Promise<void> {
      await writing;
      if (!dirty) return;
      await jobs.save(job);
      dirty = false;
    },
  };
}

/** Brings one chat in. What cannot be read is named, and the others come all the same. */
async function bringOne(
  job: StoredJob,
  source: ChatSource,
  folders: ReturnType<typeof foldersOfChats>,
  setups: ReturnType<typeof setupsOfChats>,
  signal: AbortSignal,
  noteProgress: (bytes: number) => void,
): Promise<JournalStep> {
  const reading = startReading();
  const watch = setInterval(() => noteProgress(reading.bytes), SAVE_EVERY_MS / 2);
  Object.assign(job, { title: source.title, roomToCome: source.bytes });
  try {
    const brought = await bringIn(source, { signal, folders, setups, reading });
    if (!brought) return {};
    const { chat, title, came } = brought;
    const step: JournalStep = came === 'nothing'
      ? { alreadyHere: 1, ...(reading.damaged ? { damaged: reading.damaged } : {}) }
      : { came: { chat, title, isNew: came === 'new' }, ...(reading.damaged ? { damaged: reading.damaged } : {}) };
    if (step.alreadyHere) job.alreadyHere += 1;
    if (step.came) job.came.push(step.came);
    job.damaged += reading.damaged;
    return step;
  } catch (error) {
    if (signal.aborted || isDiskFull(error)) throw error;
    log.warn('A chat of another app could not be brought in', { app: source.app, version: source.version, error });
    const reason: NotReadReason = error instanceof UnknownFormatError ? 'format' : 'unreadable';
    const failed: NotRead = { title: source.title, reason, app: source.app, version: source.version };
    job.notRead.push(failed);
    return { notRead: failed };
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
  const saver = await openStepSaver(job);
  const sources = await sourcesOf(chosen.map(({ id }) => id));
  const folders = foldersOfChats();
  const setups = setupsOfChats();
  const bytesOf = (chats: typeof chosen) => chats.reduce((sum, { id }) => sum + (sources.get(id)?.bytes ?? 0), 0);
  const total = Math.max(1, bytesOf(chosen));
  let read = bytesOf(chosen.filter((_, index) => saver.doneIndices.has(index)));
  try {
    for (let index = 0; index < chosen.length; index += 1) {
      if (saver.doneIndices.has(index)) continue;
      const { id, title } = chosen[index];
      const source = sources.get(id);
      let entry: JournalStep;
      if (source) {
        entry = await bringOne(job, source, folders, setups, signal, bytes => { job.progress = Math.min(1, (read + bytes) / total); });
      } else {
        const gone: NotRead = { title, reason: 'gone' };
        job.notRead.push(gone);
        entry = { notRead: gone };
      }
      read += source?.bytes ?? 0;
      job.progress = read / total;
      await saver.step({ index, ...entry });
    }
  } finally {
    await saver.flush();
  }
}

/** The chats of a backup of FLUJO that are not here. The ones that are stay as they are. */
async function bringFromBackup(job: StoredJob, { backup: input, ids }: { backup: ZipInput; ids: string[] }, signal: AbortSignal): Promise<void> {
  if (!job.mayRestore) throw new BringInError('backup-not-allowed');
  if (!job.backup) {
    const here: string[] = [];
    for (const id of ids) if (await conversationFileStats(id)) here.push(id);
    job.backup = { here, cameBack: [] };
    await jobs.save(job);
  }
  const { here, cameBack } = job.backup;
  const journal = journalOf(job);
  const journaled = await readJournal<RestoredEntry>(journal);
  await fs.writeFile(journal, asLines(journaled), { mode: 0o600 });
  let saved = Date.now();
  const isHere = new Set(here);
  const newId = (id: string) => uuidv5(id, job.id);
  const noteWhatCame = async () => {
    const chats = await openConversationIndex();
    job.came = ids.flatMap(id => {
      if (isHere.has(id)) return [];
      const where = chats.get(id) ? id : chats.get(newId(id)) ? newId(id) : undefined;
      const chat = where === undefined ? undefined : chats.get(where);
      return chat && where ? [{ chat: where, title: chat.title, isNew: true }] : [];
    });
  };
  const { leftOut = [] } = await readBackup({
    input, selections: ['chatHistory'], keep: isHere, unpackTo: path.join(jobs.folderOf(job.id), 'unpacked.dat'), signal,
    before: [{ entry: `storage/${STORAGE_KEYS.chatHistory}.json`, selection: 'chatHistory', restored: 0 }, ...cameBack, ...journaled],
    newId, asideAt: job.createdAt,
    onProgress: (done, total) => { job.progress = done / Math.max(1, total); },
    onEntry: async (...entries) => {
      if (entries.length > 0) await fs.appendFile(journal, asLines(entries));
      if (Date.now() - saved < SAVE_EVERY_MS) return;
      await noteWhatCame();
      await jobs.save(job);
      saved = Date.now();
    },
  }).finally(async () => {
    await noteWhatCame();
    await jobs.save(job);
  });
  job.alreadyHere = here.length;
  job.notRead.push(...leftOut.map(({ name, chat }): NotRead => ({ title: chat ?? name, reason: 'unreadable' })));
}

/** The file lies next to the job, so that no clean-up of uploads can take it away. */
const fileOf = ({ id }: StoredJob) => path.join(jobs.folderOf(id), 'chats.dat');
const clearWorkingFiles = (job: StoredJob) => Promise.all([removeWithRetry(fileOf(job)), removeWithRetry(journalOf(job))]).then(() => undefined);

/** A file with nothing FLUJO knows is no file with chats. Next to chats it knows, the others are named. */
function nameNotRead(job: StoredJob): void {
  if (job.came.length + job.alreadyHere + job.notRead.length === 0) throw new BringInError('no-chats');
  for (let count = 0; count < job.unknown; count += 1) job.notRead.push({ title: job.fileName ?? '', reason: 'format' });
}

async function bringFromFile(job: StoredJob, uploadId: string, signal: AbortSignal): Promise<void> {
  const file = fileOf(job);
  if (!await fs.access(file).then(() => true, () => false)) await fs.rename(uploadPath(uploadId), file);
  const opened = await openExport(file);
  try {
    if ('backup' in opened) {
      await bringFromBackup(job, opened, signal);
      return nameNotRead(job);
    }
    const saver = await openStepSaver(job);
    const folders = foldersOfChats();
    const setups = setupsOfChats();
    const stream = opened.chats();
    let at = 0;
    let pulling = Promise.resolve();
    const pullNext = () => new Promise<{ index: number; source?: ChatSource; progress: number } | undefined>((resolve, reject) => {
      pulling = pulling.then(async () => {
        for (;;) {
          const next = await stream.next();
          if (next.done) return resolve(undefined);
          const index = at++;
          if (!saver.doneIndices.has(index)) return resolve({ index, ...next.value });
        }
      }, reject);
    });
    try {
      const outcomes = await Promise.allSettled(Array.from({ length: FILES_AT_ONCE_WHEN_SOMEBODY_WAITS }, async () => {
        for (;;) {
          signal.throwIfAborted();
          const item = await pullNext();
          if (!item) return;
          signal.throwIfAborted();
          job.progress = Math.max(job.progress, item.progress);
          if (item.source) {
            const entry = await bringOne(job, item.source, folders, setups, signal, () => undefined);
            await saver.step({ index: item.index, ...entry });
          } else {
            job.unknown += 1;
            await saver.step({ index: item.index, unknown: 1 });
          }
        }
      }));
      const failed = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      if (failed) throw failed.reason;
    } finally {
      await saver.flush();
    }
    nameNotRead(job);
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
        await clearWorkingFiles(job);
      }, { signal });
    } catch (error) {
      if (signal.aborted) return;
      if (!isDiskFull(error)) {
        if (error instanceof BringInError) job.problem = error.problem;
        else log.error('Bringing in chats ended with an error', { id: job.id, error });
        Object.assign(job, { state: 'failed', title: undefined });
        await jobs.save(job);
        return clearWorkingFiles(job);
      }
      job.state = 'disk-full';
      do await pause(LOOK_AGAIN_MS, undefined, { signal }); while ((await diskSpace()).free <= job.roomToCome);
    }
  }
}

const shown = ({ from: _from, mayRestore: _mayRestore, done: _done, unknown: _unknown, roomToCome: _roomToCome, backup: _backup, startedBy: _startedBy, maySeeKeys: _maySeeKeys, worker: _worker, ...job }: StoredJob): BringingIn => job;

/** Somebody else brings chats of ChatGPT and Claude only. */
export const mayBringBackBackups = async (): Promise<boolean> => !await workspaceAdminStepRefused();

const isOwn = ({ startedBy }: StoredJob) => startedBy === currentAccountPrincipal()?.userId;

/** Chats of the other apps on this computer, by the ids FLUJO gave them, or a file with chats. What came before is forgotten, its chats stay. */
export async function startBringingIn(from: ChatsFrom): Promise<BringingIn> {
  const job: StoredJob = {
    id: randomUUID(), createdAt: Date.now(), state: 'waiting', progress: 0, came: [], alreadyHere: 0, damaged: 0, notRead: [],
    from, mayRestore: await mayBringBackBackups(), done: 0, unknown: 0, roomToCome: 0, ...await whoAsks(),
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

/** Stops it when it is at work: what came so far stays, and can be undone. One that is over is forgotten. */
export async function endBringingIn(id: string): Promise<void> {
  const job = await jobs.load(id);
  if (!job || !isOwn(job)) return;
  if (isAtWork(job)) {
    await jobs.stop(id);
    if (job.came.length > 0) {
      Object.assign(job, { state: 'finished', progress: 1, title: undefined });
      await jobs.save(job);
      return clearWorkingFiles(job);
    }
  }
  await jobs.remove(id);
}

export const stopBringingIn = (): Promise<void> => jobs.pauseAll();

/** What FLUJO was at when it stopped goes on. */
export const resumeBringingIn = (): Promise<{ resumed: number }> => jobs.resumeInterrupted();
