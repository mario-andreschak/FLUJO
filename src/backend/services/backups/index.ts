import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as pause } from 'node:timers/promises';
import { v5 as uuidv5 } from 'uuid';
import { ZodError } from 'zod';
import { openZipInput } from '@/backend/utils/zip/zipFile';
import { ZipFormatError } from '@/backend/utils/zip/zipReader';
import { whoAsks } from '@/backend/services/accounts/workspaceAdminStep';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { capturePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryCapture';
import { PersonaRecoveryError, PersonaRecoveryNewerError } from '@/backend/services/enduringAgents/personaRecoveryError';
import { previewPersonaRecovery, restorePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryRestore';
import { getRuntimeProcessIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import { LastingJobs, type LastingJob } from '@/backend/services/lastingJobs';
import { TRASH_RETENTION_MS } from '@/backend/services/trash';
import { diskSpace } from '@/backend/services/storageCare/diskSpace';
import { isUploadId, uploadPath } from '@/backend/services/uploads';
import { AGENTS_SELECTION, isAtWork, isOfAgents, type BackupJob } from '@/shared/types/backup';
import { copyChangingFile } from '@/utils/copyChangingFile';
import { createLogger } from '@/utils/logger';
import { diskErrorCode, fileErrorCode, isDiskFull, isNotThere } from '@/utils/transientFileRetry';
import { waitingLine } from '@/utils/waitingLine';
import { BackupFileError } from './layout';
import { lookIntoBackup } from './preview';
import { readBackup, type RestoredEntry } from './readBackup';
import { asLines, openResumableZip, readJournal } from './resumableZip';
import { forgetBefore, keepBefore, noteTouched, undoRestore } from './undo';
import { writeBackup } from './writeBackup';

/**
 * Backups and restores of any size. Each has a folder of its own, `<workspace>/backups/<id>/`:
 *   job.json       what it is and how far it is
 *   archive.zip    the backup
 *   journal.jsonl  the entries that are done, so that it goes on there after an interruption
 */
const log = createLogger('backend/services/backups');
const SAVE_EVERY_MS = 1_000;
const LOOK_AGAIN_MS = 5_000;
/** Nobody can see how much a quota leaves, so the job itself tries again. */
const LONGEST_QUOTA_PAUSE_MS = 60_000;

export type BackupSource = { uploadId: string; fileName: string } | { backupId: string };
interface StoredJob extends BackupJob, LastingJob {
  source?: BackupSource;
  /** A person looks at what is in the file before it comes back. */
  isLookedAt?: boolean;
  /** When it was over. What changes later is not its doing. */
  endedAt?: number;
  /** The person agreed to what the preview shows. */
  confirmed?: boolean;
  /** What the rest of a backup will take on the disk. */
  roomToCome?: number;
}

const jobs = new LastingJobs<StoredJob>({
  folder: 'backups',
  isAtWork,
  work: untilDone,
  unreadable: (id, savedAt) => (
    { id, kind: 'backup', state: 'failed', createdAt: savedAt, selections: [], fileName: '', bytesDone: 0, bytesTotal: 0, leftOut: [] }
  ),
});
const save = (job: StoredJob) => jobs.save(job);
const line = waitingLine('backups', { places: () => 1 });

export const isBackupId = isUploadId;
function filesOf(id: string) {
  const folder = jobs.folderOf(id);
  return { folder, archive: path.join(folder, 'archive.zip'), journal: path.join(folder, 'journal.jsonl') };
}

/** Tells the disk is full before it is, when what is left to do cannot fit. */
async function requireRoom(job: StoredJob): Promise<void> {
  if (await missingRoom(job) > 0) throw Object.assign(new Error('There is not enough free space on the disk.'), { code: 'ENOSPC' });
}

async function missingRoom({ bytesTotal, bytesDone, roomToCome = bytesTotal - bytesDone }: StoredJob): Promise<number> {
  return Math.max(0, roomToCome - (await diskSpace()).free);
}

/** The disk was full although the rest seemed to fit: it takes more than what is free now. */
async function expectMoreThanFree(job: StoredJob): Promise<void> {
  if (await missingRoom(job) === 0) job.roomToCome = Math.ceil((await diskSpace()).free * 1.1) + 1;
}

function noteProgress(job: StoredJob) {
  return (bytesDone: number, bytesTotal: number, roomToCome?: number) => { Object.assign(job, { bytesDone, bytesTotal, roomToCome }); };
}

/** Saves how far a job is, once a second. After that `keep` makes sure that what is done stays done. */
function savesProgress(job: StoredJob) {
  let saved = 0;
  return async (keep: () => Promise<void>) => {
    if (Date.now() - saved < SAVE_EVERY_MS) return;
    await requireRoom(job);
    await save(job);
    await keep();
    saved = Date.now();
  };
}

async function makeBackup(job: StoredJob, signal: AbortSignal): Promise<void> {
  const { archive, journal } = filesOf(job.id);
  const progress = savesProgress(job);
  const copying = savesProgress(job);
  job.backup = undefined;
  if (isOfAgents(job)) {
    const { manifest, leftOut, size } = await capturePersonaRecovery(archive, { journal, signal, onProgress: noteProgress(job), onFile: progress });
    const selectionResults = { [AGENTS_SELECTION]: manifest.counts.personas > 0 ? 'completed' as const : 'empty' as const };
    Object.assign(job, { state: 'finished', size, leftOut, backup: { status: leftOut.length > 0 ? 'partial' : 'complete', selectionResults } });
    return save(job);
  }
  const target = await openResumableZip(archive, journal);
  try {
    const { leftOut, ...result } = await writeBackup({
      zip: target.zip, selections: job.selections, since: job.createdAt, leftOut: job.leftOut, signal, onProgress: noteProgress(job),
      onEntry: leftOutSoFar => {
        job.leftOut = leftOutSoFar;
        return progress(target.keep);
      },
      whileCopying: () => copying(async () => undefined),
    });
    await target.save();
    Object.assign(job, { state: 'finished', size: target.size, leftOut, backup: result });
  } finally { await target.close(); }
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

async function restoreAgents(job: StoredJob, archive: string, signal: AbortSignal): Promise<void> {
  const { destination, preview } = job.agents!;
  const options = { signal, onProgress: noteProgress(job) };
  if (!job.confirmed) {
    job.agents = { destination, preview: await previewPersonaRecovery(archive, destination, options) };
    job.state = 'review';
    return save(job);
  }
  const { workspace, kept } = await restorePersonaRecovery(archive, destination, { ...options, giveArchive: true });
  await finishRestore(job, {
    size: undefined, restore: { success: true, status: 'complete' }, agents: { destination: workspace, preview: preview && { ...preview, keptPersonas: kept } },
  });
}

/** Without a size the file is not needed any more. */
async function finishRestore(job: StoredJob, result: Partial<StoredJob>): Promise<void> {
  const done: Partial<StoredJob> = { ...result, state: 'finished' };
  await save({ ...job, ...done });
  if ('size' in result) await fs.rm(filesOf(job.id).archive, { force: true, maxRetries: 5, retryDelay: 200 });
  Object.assign(job, done);
}

async function undo(job: StoredJob, signal: AbortSignal): Promise<void> {
  const { folder } = filesOf(job.id);
  const kept = await undoRestore({ folder, selections: job.selections, since: job.endedAt!, asideAt: job.createdAt, signal });
  Object.assign(job, { state: 'finished', isUndoing: undefined, undoUntil: undefined, undone: { kept } });
  await save(job);
  await forgetBefore(folder);
}

async function restore(job: StoredJob, signal: AbortSignal): Promise<void> {
  if (job.isUndoing) return undo(job, signal);
  const { folder, journal } = filesOf(job.id);
  const archive = await fetchArchive(job);
  job.size = (await fs.stat(archive)).size;
  if (isOfAgents(job)) return restoreAgents(job, archive, signal);
  const input = await openZipInput(archive);
  let done: Partial<StoredJob>;
  try {
    if (job.isLookedAt && !job.confirmed) {
      Object.assign(job, { state: 'review', preview: await lookIntoBackup(input, job.selections) });
      return await save(job);
    }
    const whole = { folder, input, selections: job.selections, newId: (conversationId: string) => uuidv5(conversationId, job.id), asideAt: job.createdAt, signal };
    await keepBefore(whole);
    const before = await readJournal<RestoredEntry>(journal);
    await fs.writeFile(journal, asLines(before), { mode: 0o600 });
    const progress = savesProgress(job);
    const { leftOut = [], ...result } = await readBackup({
      input, selections: job.selections, unpackTo: path.join(folder, 'unpacked.dat'), before, signal, onProgress: noteProgress(job),
      newId: whole.newId, asideAt: whole.asideAt,
      onEntry: async (...entries) => {
        if (entries.length > 0) await fs.appendFile(journal, asLines(entries));
        await progress(async () => undefined);
      },
    });
    const undoUntil = await noteTouched(whole) ? Date.now() + TRASH_RETENTION_MS : undefined;
    done = { leftOut, restore: result, undoUntil, endedAt: Date.now(), ...(result.retryHelps ? {} : { size: undefined }) };
  } finally { await input.close(); }
  await finishRestore(job, done);
}

function reasonOf(error: unknown, { kind }: StoredJob): BackupJob['error'] {
  if (error instanceof BackupFileError) return error.reason;
  if (error instanceof PersonaRecoveryNewerError) return 'newer';
  const isAboutTheFile = error instanceof PersonaRecoveryError || error instanceof ZodError || error instanceof ZipFormatError;
  return kind === 'restore' && isAboutTheFile ? 'invalid' : 'failed';
}

async function untilDone(job: StoredJob, signal: AbortSignal): Promise<void> {
  job.state = 'waiting';
  let quotaPauseMs = LOOK_AGAIN_MS;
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
        Object.assign(job, { state: 'failed', error: reasonOf(error, job) });
        if (job.error === 'invalid') await fs.rm(filesOf(job.id).archive, { force: true });
        return save(job);
      }
      if (diskErrorCode(error) === 'EDQUOT') {
        Object.assign(job, { state: 'disk-full', missingBytes: undefined });
        await pause(quotaPauseMs, undefined, { signal });
        quotaPauseMs = Math.min(2 * quotaPauseMs, LONGEST_QUOTA_PAUSE_MS);
        continue;
      }
      await expectMoreThanFree(job);
      do {
        Object.assign(job, { state: 'disk-full', missingBytes: await missingRoom(job) });
        await pause(LOOK_AGAIN_MS, undefined, { signal });
      } while (await missingRoom(job) > 0);
    }
  }
}

async function shown({ source: _source, startedBy: _startedBy, maySeeKeys: _maySeeKeys, confirmed: _confirmed, worker: _worker, roomToCome: _roomToCome, isLookedAt: _isLookedAt, endedAt: _endedAt, ...job }: StoredJob): Promise<BackupJob> {
  const hasFile = job.kind === 'backup' && job.state === 'finished' && await mayStartHostProgram();
  return hasFile ? { ...job, path: filesOf(job.id).archive } : job;
}

/**
 * `destination` is the workspace agents come back into. It can be a new one. With `isLookedAt` an ordinary backup waits
 * for a person, as agents always do.
 */
export async function startBackup(selections: string[], source?: BackupSource, { destination = '', isLookedAt }: { destination?: string; isLookedAt?: boolean } = {}): Promise<BackupJob> {
  const now = new Date();
  const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  const job: StoredJob = {
    id: randomUUID(), kind: source ? 'restore' : 'backup', state: 'waiting', createdAt: now.getTime(), selections,
    fileName: source && 'uploadId' in source ? source.fileName : source ? (await jobs.load(source.backupId))?.fileName ?? '' : `flujo-${isOfAgents({ selections }) ? 'agents-' : ''}backup-${stamp}.zip`,
    bytesDone: 0, bytesTotal: 0, leftOut: [], source, ...await whoAsks(),
    agents: source && isOfAgents({ selections }) ? { destination } : undefined, isLookedAt,
    worker: globalThis.__flujoRunOwner ?? await getRuntimeProcessIdentity(),
  };
  await save(job);
  await jobs.start(job);
  return shown(job);
}

/**
 * Tries what did not work once more. What came back already stays as it is now. Agents come back once a person
 * `confirmed` what the preview shows.
 */
export async function retryBackup(id: string, confirmed = false): Promise<BackupJob | undefined> {
  const job = await jobs.load(id);
  if (!job) return undefined;
  const mayStart = job.selections.length > 0 && (job.state === 'review'
    ? confirmed
    : job.state === 'failed' ? job.error !== 'invalid' : job.state === 'finished' && Boolean(job.restore?.retryHelps));
  if (isAtWork(job) || !mayStart || job.undone) return shown(job);
  await jobs.ended(id);
  const person = await whoAsks();
  if (!jobs.working(id)) {
    await jobs.start(Object.assign(job, { bytesDone: 0, restore: undefined, confirmed: job.confirmed || confirmed }, person));
  }
  return shown(jobs.working(id) ?? job);
}

/** Puts what a restore changed back as it was. */
export async function undoBackup(id: string): Promise<BackupJob | undefined> {
  const job = await jobs.load(id);
  if (!job?.undoUntil || isAtWork(job)) return job && shown(job);
  await jobs.ended(id);
  const person = await whoAsks();
  if (!jobs.working(id)) await jobs.start(Object.assign(job, { isUndoing: true }, person));
  return shown(jobs.working(id) ?? job);
}

async function forgetWhatNobodyTookBack(): Promise<void> {
  for (const job of await jobs.loadAll()) {
    if (!job.undoUntil || job.undoUntil > Date.now() || isAtWork(job)) continue;
    await save({ ...job, undoUntil: undefined });
    await forgetBefore(filesOf(job.id).folder);
  }
}

export async function listBackups(): Promise<BackupJob[]> {
  return Promise.all((await jobs.loadAll()).sort((left, right) => right.createdAt - left.createdAt).map(shown));
}

export const deleteBackup = (id: string): Promise<void> => jobs.remove(id);

export const stopBackups = (): Promise<void> => jobs.pauseAll();

/** Backups and restores that FLUJO was at when it stopped go on. */
export async function resumeInterruptedBackups(): Promise<{ resumed: number }> {
  await forgetWhatNobodyTookBack().catch(error => log.warn('What a restore replaced is cleared away with the next check', { error }));
  return jobs.resumeInterrupted();
}

export async function isBackupOfAgents(id: string): Promise<boolean> {
  const job = await jobs.load(id);
  return job !== undefined && isOfAgents(job);
}

export async function openBackupFile(id: string) {
  const job = await jobs.load(id);
  if (job?.kind !== 'backup' || job.state !== 'finished') return undefined;
  const { archive } = filesOf(id);
  const size = await fs.stat(archive).then(stats => stats.size, error => { if (fileErrorCode(error) === 'ENOENT') return undefined; throw error; });
  if (size === undefined) return undefined;
  return {
    fileName: job.fileName, size, etag: `"${id}-${size}"`,
    from: (begin: number) => Readable.toWeb(createReadStream(archive, { start: begin }), { strategy: { highWaterMark: 0 } }) as ReadableStream<Uint8Array>,
  };
}
