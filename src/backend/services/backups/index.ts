import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as pause } from 'node:timers/promises';
import { v5 as uuidv5 } from 'uuid';
import { openZipInput, openZipOutput } from '@/backend/utils/zip/zipFile';
import type { ZipMember } from '@/backend/utils/zip/zipFormat';
import { ZipWriter } from '@/backend/utils/zip/zipWriter';
import { currentAccountPrincipal, runForAutomationStarter } from '@/backend/services/accounts/context';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { diskSpace } from '@/backend/services/storageCare/diskSpace';
import { isUploadId, uploadPath } from '@/backend/services/uploads';
import { atomicWriteWithoutLinks } from '@/backend/services/workspace/backupRestoreFs';
import type { BackupJob } from '@/shared/types/backup';
import { isLocked } from '@/utils/encryption/lockGate';
import { copyChangingFile } from '@/utils/copyChangingFile';
import { createLogger } from '@/utils/logger';
import { fileErrorCode, isNotThere } from '@/utils/transientFileRetry';
import { waitingLine } from '@/utils/waitingLine';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { BackupFileError, isDiskFull } from './layout';
import { readBackup, type RestoredEntry } from './readBackup';
import { writeBackup } from './writeBackup';

/**
 * Backups and restores of any size. Each has a folder of its own, `<workspace>/backups/<id>/`:
 *   job.json       what it is and how far it is
 *   archive.zip    the backup
 *   journal.jsonl  the entries that are done, so that it goes on there after an interruption
 */
const log = createLogger('backend/services/backups');
const SAVE_EVERY_MS = 1_000;
const LOOK_FOR_ROOM_MS = 5_000;

export type BackupSource = { uploadId: string; fileName: string } | { backupId: string };
interface StoredJob extends BackupJob {
  source?: BackupSource;
  /** The person who asked for it. It may do what this person may do, also after a restart. */
  startedBy?: string;
}
interface Work { job: StoredJob; stop: AbortController; ended: Promise<void> }

const host = globalThis as typeof globalThis & { __flujoBackupWork?: Map<string, Work> };
const atWork = host.__flujoBackupWork ??= new Map();
const line = waitingLine('backups', { places: () => 1 });

const backupsFolder = () => path.join(getWorkspaceDataDir(), 'backups');
const workKey = (id: string) => workspaceCacheKey('backup', id);
export const isBackupId = isUploadId;
function filesOf(id: string) {
  if (!isBackupId(id)) throw new Error('Invalid backup id.');
  const folder = path.join(backupsFolder(), id);
  return { folder, job: path.join(folder, 'job.json'), archive: path.join(folder, 'archive.zip'), journal: path.join(folder, 'journal.jsonl') };
}

const save = (job: StoredJob) =>
  atomicWriteWithoutLinks(getWorkspaceDataDir(), filesOf(job.id).job, Buffer.from(JSON.stringify(job, null, 2)));

async function readText(file: string): Promise<string | undefined> {
  return fs.readFile(file, 'utf8').catch(error => { if (isNotThere(error)) return undefined; throw error; });
}

async function load(id: string): Promise<StoredJob | undefined> {
  if (!isBackupId(id)) return undefined;
  const working = atWork.get(workKey(id))?.job;
  if (working) return working;
  const text = await readText(filesOf(id).job);
  return text === undefined ? undefined : JSON.parse(text) as StoredJob;
}

/** A line that a power cut broke off is not there. */
async function readJournal<T>(file: string): Promise<T[]> {
  const entries: T[] = [];
  for (const text of (await readText(file) ?? '').split('\n').slice(0, -1)) {
    try { entries.push(JSON.parse(text) as T); } catch { break; }
  }
  return entries;
}

const asLines = (entries: readonly unknown[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('');

/** Tells the disk is full before it is, when what is left to do cannot fit. */
async function requireRoom(job: BackupJob): Promise<void> {
  if (await missingRoom(job) > 0) throw Object.assign(new Error('There is not enough free space on the disk.'), { code: 'ENOSPC' });
}

async function missingRoom({ bytesTotal, bytesDone }: BackupJob): Promise<number> {
  return Math.max(0, bytesTotal - bytesDone - (await diskSpace()).free);
}

function noteProgress(job: StoredJob) {
  return (bytesDone: number, bytesTotal: number) => { Object.assign(job, { bytesDone, bytesTotal }); };
}

async function makeBackup(job: StoredJob, signal: AbortSignal): Promise<void> {
  const { archive, journal } = filesOf(job.id);
  const size = await fs.stat(archive).then(stats => stats.size, () => 0);
  const members = (await readJournal<ZipMember>(journal)).filter(({ end }) => end <= size);
  await fs.writeFile(journal, asLines(members), { mode: 0o600 });
  const output = await openZipOutput(archive, members.at(-1)?.end ?? 0);
  try {
    const zip = new ZipWriter(output, members);
    let saved = 0;
    job.backup = undefined;
    const { leftOut, ...result } = await writeBackup({
      zip, selections: job.selections, leftOut: job.leftOut, signal, onProgress: noteProgress(job),
      onEntry: async leftOutSoFar => {
        if (Date.now() - saved < SAVE_EVERY_MS) return;
        await requireRoom(job);
        await output.save();
        await fs.appendFile(journal, asLines(zip.takeFinished()));
        job.leftOut = [...leftOutSoFar];
        await save(job);
        saved = Date.now();
      },
    });
    await output.save();
    Object.assign(job, { state: 'finished', size: output.position, leftOut, backup: result });
  } finally { await output.close(); }
  await save(job);
  await fs.rm(journal, { force: true });
}

/** Puts the file next to the job, so that neither a cleaned up upload nor a deleted backup can take it away. */
async function fetchArchive({ id, source }: StoredJob): Promise<string> {
  const { archive } = filesOf(id);
  if (await fs.access(archive).then(() => true, () => false)) return archive;
  if (source && 'uploadId' in source) await fs.rename(uploadPath(source.uploadId), archive);
  else if (source) {
    const original = filesOf(source.backupId).archive;
    await fs.link(original, archive).catch(async error => {
      if (isNotThere(error)) throw error;
      await copyChangingFile(original, `${archive}.part`);
      await fs.rename(`${archive}.part`, archive);
    });
  }
  return archive;
}

async function restore(job: StoredJob, signal: AbortSignal): Promise<void> {
  const { folder, journal } = filesOf(job.id);
  const archive = await fetchArchive(job);
  job.size = (await fs.stat(archive)).size;
  const before = await readJournal<RestoredEntry>(journal);
  await fs.writeFile(journal, asLines(before), { mode: 0o600 });
  const input = await openZipInput(archive);
  try {
    let saved = 0;
    const { leftOut = [], ...result } = await readBackup({
      input, selections: job.selections, unpackTo: path.join(folder, 'unpacked.dat'), before, signal, onProgress: noteProgress(job),
      newId: conversationId => uuidv5(conversationId, job.id),
      onEntry: async entry => {
        if (entry) await fs.appendFile(journal, asLines([entry]));
        if (Date.now() - saved < SAVE_EVERY_MS) return;
        await requireRoom(job);
        await save(job);
        saved = Date.now();
      },
    });
    Object.assign(job, { state: 'finished', leftOut, restore: result });
  } finally { await input.close(); }
  if (job.restore?.status === 'complete') {
    await fs.rm(archive, { force: true });
    job.size = undefined;
  }
  await save(job);
}

async function untilDone(job: StoredJob, signal: AbortSignal): Promise<void> {
  for (;;) {
    try {
      return await line.run(async () => {
        Object.assign(job, { state: 'running', missingBytes: undefined, error: undefined });
        await save(job);
        await (job.kind === 'backup' ? makeBackup : restore)(job, signal);
      }, { signal });
    } catch (error) {
      if (signal.aborted) return;
      if (!isDiskFull(error)) {
        log.error('A backup or restore ended with an error', { id: job.id, kind: job.kind, error });
        Object.assign(job, { state: 'failed', error: error instanceof BackupFileError ? error.reason : 'failed' });
        if (job.error === 'invalid') await fs.rm(filesOf(job.id).archive, { force: true });
        return save(job);
      }
      job.state = 'disk-full';
      do {
        job.missingBytes = await missingRoom(job);
        await pause(LOOK_FOR_ROOM_MS, undefined, { signal });
      } while (await missingRoom(job) > 0);
    }
  }
}

function start(job: StoredJob): void {
  const key = workKey(job.id);
  job.state = 'waiting';
  const stop = new AbortController();
  const ended = runForAutomationStarter(job.startedBy, () => untilDone(job, stop.signal))
    .catch(error => { if (!stop.signal.aborted) log.warn('A backup or restore goes on with the next check', { id: job.id, error }); })
    .finally(() => { atWork.delete(key); });
  atWork.set(key, { job, stop, ended });
}

async function shown({ source: _source, startedBy: _startedBy, ...job }: StoredJob): Promise<BackupJob> {
  const hasFile = job.kind === 'backup' && job.state === 'finished' && await mayStartHostProgram();
  return hasFile ? { ...job, path: filesOf(job.id).archive } : job;
}

export async function startBackup(selections: string[], source?: BackupSource): Promise<BackupJob> {
  const now = new Date();
  const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  const job: StoredJob = {
    id: randomUUID(), kind: source ? 'restore' : 'backup', state: 'waiting', createdAt: now.getTime(), selections,
    fileName: source && 'uploadId' in source ? source.fileName : source ? (await load(source.backupId))?.fileName ?? '' : `flujo-backup-${stamp}.zip`,
    bytesDone: 0, bytesTotal: 0, leftOut: [], source, startedBy: currentAccountPrincipal()?.userId,
  };
  await save(job);
  start(job);
  return shown(job);
}

/** Tries what did not work once more. What came back already stays as it is now. */
export async function retryBackup(id: string): Promise<BackupJob | undefined> {
  const job = await load(id);
  if (!job) return undefined;
  if (!atWork.has(workKey(id)) && (job.state === 'failed' || job.kind === 'restore')) {
    Object.assign(job, { bytesDone: 0, restore: undefined, startedBy: currentAccountPrincipal()?.userId });
    start(job);
  }
  return shown(job);
}

async function backupIds(): Promise<string[]> {
  const names = await fs.readdir(backupsFolder()).catch(error => { if (isNotThere(error)) return []; throw error; });
  return names.filter(isBackupId);
}

async function loadAll(): Promise<StoredJob[]> {
  const jobs = await Promise.all((await backupIds()).map(id => load(id).catch(error => {
    log.error('A backup record could not be read', { id, error });
    return undefined;
  })));
  return jobs.filter(job => job !== undefined).sort((left, right) => right.createdAt - left.createdAt);
}

export async function listBackups(): Promise<BackupJob[]> {
  return Promise.all((await loadAll()).map(shown));
}

/** Stops it when it is at work, and removes it with its file. */
export async function deleteBackup(id: string): Promise<void> {
  const { folder } = filesOf(id);
  const work = atWork.get(workKey(id));
  work?.stop.abort();
  await work?.ended;
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export async function openBackupFile(id: string) {
  const job = await load(id);
  if (job?.kind !== 'backup' || job.state !== 'finished') return undefined;
  const { archive } = filesOf(id);
  const size = await fs.stat(archive).then(stats => stats.size, error => { if (fileErrorCode(error) === 'ENOENT') return undefined; throw error; });
  if (size === undefined) return undefined;
  return {
    fileName: job.fileName, size, etag: `"${id}-${size}"`,
    from: (begin: number) => Readable.toWeb(createReadStream(archive, { start: begin }), { strategy: { highWaterMark: 0 } }) as ReadableStream<Uint8Array>,
  };
}

/** Backups and restores that FLUJO was at when it stopped go on. */
export async function resumeInterruptedBackups(): Promise<{ resumed: number }> {
  if (await isLocked()) return { resumed: 0 };
  const interrupted = (await loadAll()).filter(({ id, state }) => ['waiting', 'running', 'disk-full'].includes(state) && !atWork.has(workKey(id)));
  interrupted.forEach(start);
  return { resumed: interrupted.length };
}
