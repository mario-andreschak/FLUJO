import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as pause } from 'node:timers/promises';
import { v5 as uuidv5 } from 'uuid';
import { ZodError } from 'zod';
import { openZipInput } from '@/backend/utils/zip/zipFile';
import { ZipFormatError } from '@/backend/utils/zip/zipReader';
import { currentAccountPrincipal, runForAutomationStarter } from '@/backend/services/accounts/context';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { capturePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryCapture';
import { PersonaRecoveryError, PersonaRecoveryNewerError } from '@/backend/services/enduringAgents/personaRecoveryError';
import { previewPersonaRecovery, restorePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryRestore';
import {
  getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive, withWorkspaceRuntimeLock, type RuntimeProcessIdentity,
} from '@/backend/services/enduringAgents/runtimeLock';
import { diskSpace } from '@/backend/services/storageCare/diskSpace';
import { isUploadId, uploadPath } from '@/backend/services/uploads';
import { atomicWriteWithoutLinks } from '@/backend/services/workspace/backupRestoreFs';
import { AGENTS_SELECTION, isAtWork, isOfAgents, type BackupJob } from '@/shared/types/backup';
import { isLocked } from '@/utils/encryption/lockGate';
import { copyChangingFile } from '@/utils/copyChangingFile';
import { createLogger } from '@/utils/logger';
import { fileErrorCode, isNotThere } from '@/utils/transientFileRetry';
import { waitingLine } from '@/utils/waitingLine';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { BackupFileError, isDiskFull } from './layout';
import { readBackup, type RestoredEntry } from './readBackup';
import { asLines, openResumableZip, readJournal, readText } from './resumableZip';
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

export type BackupSource = { uploadId: string; fileName: string } | { backupId: string };
interface StoredJob extends BackupJob {
  source?: BackupSource;
  /** The person who asked for it. It may do what this person may do, also after a restart. */
  startedBy?: string;
  /** The person agreed to what the preview shows. */
  confirmed?: boolean;
  /** The FLUJO that works on it. Another one on the same data folder takes it over only when this one is gone. */
  worker?: RuntimeProcessIdentity;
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

async function load(id: string): Promise<StoredJob | undefined> {
  if (!isBackupId(id)) return undefined;
  const working = atWork.get(workKey(id))?.job;
  if (working) return working;
  const file = filesOf(id).job;
  const text = await readText(file);
  if (text === undefined) return undefined;
  try { return JSON.parse(text) as StoredJob; }
  catch (error) {
    log.error('A backup record could not be read', { id, error });
    const { mtimeMs } = await fs.stat(file);
    return { id, kind: 'backup', state: 'failed', createdAt: mtimeMs, selections: [], fileName: '', bytesDone: 0, bytesTotal: 0, leftOut: [] };
  }
}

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
      zip: target.zip, selections: job.selections, leftOut: job.leftOut, signal, onProgress: noteProgress(job),
      onEntry: leftOutSoFar => {
        job.leftOut = leftOutSoFar;
        return progress(target.keep);
      },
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
  if ('size' in done) await fs.rm(filesOf(job.id).archive, { force: true, maxRetries: 5, retryDelay: 200 });
  Object.assign(job, done);
}

async function restore(job: StoredJob, signal: AbortSignal): Promise<void> {
  const { folder, journal } = filesOf(job.id);
  const archive = await fetchArchive(job);
  job.size = (await fs.stat(archive)).size;
  if (isOfAgents(job)) return restoreAgents(job, archive, signal);
  const before = await readJournal<RestoredEntry>(journal);
  await fs.writeFile(journal, asLines(before), { mode: 0o600 });
  const input = await openZipInput(archive);
  let done: Partial<StoredJob>;
  try {
    const progress = savesProgress(job);
    const { leftOut = [], ...result } = await readBackup({
      input, selections: job.selections, unpackTo: path.join(folder, 'unpacked.dat'), before, signal, onProgress: noteProgress(job),
      newId: conversationId => uuidv5(conversationId, job.id),
      onEntry: async entry => {
        if (entry) await fs.appendFile(journal, asLines([entry]));
        await progress(async () => undefined);
      },
    });
    done = { leftOut, restore: result, ...(result.retryHelps ? {} : { size: undefined }) };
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
      do {
        const missingBytes = await missingRoom(job);
        Object.assign(job, { state: 'disk-full', missingBytes });
        await pause(LOOK_AGAIN_MS, undefined, { signal });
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

async function shown({ source: _source, startedBy: _startedBy, confirmed: _confirmed, worker: _worker, ...job }: StoredJob): Promise<BackupJob> {
  const hasFile = job.kind === 'backup' && job.state === 'finished' && await mayStartHostProgram();
  return hasFile ? { ...job, path: filesOf(job.id).archive } : job;
}

/** `destination` is the workspace agents come back into. It can be a new one. */
export async function startBackup(selections: string[], source?: BackupSource, destination = ''): Promise<BackupJob> {
  const now = new Date();
  const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  const job: StoredJob = {
    id: randomUUID(), kind: source ? 'restore' : 'backup', state: 'waiting', createdAt: now.getTime(), selections,
    fileName: source && 'uploadId' in source ? source.fileName : source ? (await load(source.backupId))?.fileName ?? '' : `flujo-${isOfAgents({ selections }) ? 'agents-' : ''}backup-${stamp}.zip`,
    bytesDone: 0, bytesTotal: 0, leftOut: [], source, startedBy: currentAccountPrincipal()?.userId,
    agents: source && isOfAgents({ selections }) ? { destination } : undefined,
    worker: await getRuntimeProcessIdentity(),
  };
  await save(job);
  start(job);
  return shown(job);
}

/**
 * Tries what did not work once more. What came back already stays as it is now. Agents come back once a person
 * `confirmed` what the preview shows.
 */
export async function retryBackup(id: string, confirmed = false): Promise<BackupJob | undefined> {
  const worker = await getRuntimeProcessIdentity();
  const job = await load(id);
  if (!job) return undefined;
  const mayStart = job.selections.length > 0 && (job.state === 'review' ? confirmed : job.state === 'failed' || job.kind === 'restore');
  if (isAtWork(job) || !mayStart) return shown(job);
  await atWork.get(workKey(id))?.ended;
  if (!atWork.has(workKey(id))) {
    Object.assign(job, { bytesDone: 0, restore: undefined, startedBy: currentAccountPrincipal()?.userId, confirmed, worker });
    start(job);
  }
  return shown(atWork.get(workKey(id))?.job ?? job);
}

async function backupIds(): Promise<string[]> {
  const names = await fs.readdir(backupsFolder()).catch(error => { if (isNotThere(error)) return []; throw error; });
  return names.filter(isBackupId);
}

async function loadAll(): Promise<StoredJob[]> {
  const jobs = await Promise.all((await backupIds()).map(load));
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

/** Stops all that is at work in this workspace. Where the workspace stays, it goes on with the next check. */
export async function stopBackups(): Promise<void> {
  const works = (await backupIds()).flatMap(id => atWork.get(workKey(id)) ?? []);
  for (const { stop } of works) stop.abort();
  await Promise.all(works.map(({ ended }) => ended));
}

export async function isBackupOfAgents(id: string): Promise<boolean> {
  const job = await load(id);
  return job !== undefined && isOfAgents(job);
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

const isLeft = (job: StoredJob) => isAtWork(job) && !atWork.has(workKey(job.id));

/** Backups and restores that FLUJO was at when it stopped go on. */
export async function resumeInterruptedBackups(): Promise<{ resumed: number }> {
  if (await isLocked()) return { resumed: 0 };
  if (!(await loadAll()).some(isLeft)) return { resumed: 0 };
  return withWorkspaceRuntimeLock('backups', async () => {
    const worker = await getRuntimeProcessIdentity();
    let resumed = 0;
    for (const job of (await loadAll()).filter(isLeft)) {
      const isElsewhere = job.worker && job.worker.processInstanceId !== worker.processInstanceId && await isRuntimeProcessIdentityAlive(job.worker);
      if (isElsewhere) continue;
      job.worker = worker;
      await save(job);
      start(job);
      resumed += 1;
    }
    return { resumed };
  });
}
