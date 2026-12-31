import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runWhatWasAsked } from '@/backend/services/accounts/context';
import {
  getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive, withWorkspaceRuntimeLock, type RuntimeProcessIdentity,
} from '@/backend/services/enduringAgents/runtimeLock';
import { isUploadId } from '@/backend/services/uploads';
import { atomicWriteWithoutLinks } from '@/backend/services/workspace/backupRestoreFs';
import { isLocked } from '@/utils/encryption/lockGate';
import { createLogger } from '@/utils/logger';
import { isNotThere, removeWithRetry } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('backend/services/lastingJobs');

export interface LastingJob {
  id: string;
  /** The person who asked for it. It may do what this person may do, also after a restart. */
  startedBy?: string;
  /** That person might see the stored keys when they asked. */
  maySeeKeys?: true;
  /** The FLUJO that works on it. Another one on the same data folder takes it over only when this one is gone. */
  worker?: RuntimeProcessIdentity;
}

interface Kind<Job extends LastingJob> {
  /** Their folder in the workspace. Each job has one of its own in there, with its `job.json`. */
  folder: string;
  isAtWork(job: Job): boolean;
  /** Does the job, or goes on with it. It keeps `job` as it is now and saves it whenever that matters. With `forget` nothing of it stays. */
  work(job: Job, signal: AbortSignal): Promise<void | 'forget'>;
  /** Called when a job was saved, and when nothing works on it any more. */
  changed?(): void;
  /** What stands for a record that cannot be read. */
  unreadable?(id: string, savedAt: number): Job;
}

interface Work<Job> { job: Job; stop: AbortController; ended: Promise<void> }

/** Why a job ends that is not over: FLUJO stops, or its workspace goes. It goes on with the next check. */
const LATER = Symbol.for('flujo.lastingJobs.later');
export const goesOnLater = (signal: AbortSignal): boolean => signal.reason === LATER;

const host = globalThis as typeof globalThis & { __flujoLastingJobs?: Map<string, Map<string, unknown>> };

/** Whether FLUJO is at any such work, in any workspace. */
export const isAnyLastingJobAtWork = (): boolean => [...host.__flujoLastingJobs?.values() ?? []].some(({ size }) => size > 0);

/** Work of the server that takes long. It is written down, so that it goes on after an interruption. */
export class LastingJobs<Job extends LastingJob> {
  private readonly atWork: Map<string, Work<Job>>;

  constructor(private readonly kind: Kind<Job>) {
    const all = host.__flujoLastingJobs ??= new Map();
    if (!all.has(kind.folder)) all.set(kind.folder, new Map());
    this.atWork = all.get(kind.folder) as Map<string, Work<Job>>;
  }

  private root(): string {
    return path.join(getWorkspaceDataDir(), this.kind.folder);
  }

  private key(id: string): string {
    return workspaceCacheKey(this.kind.folder, id);
  }

  folderOf(id: string): string {
    if (!isUploadId(id)) throw new Error('Invalid job id.');
    return path.join(this.root(), id);
  }

  async save(job: Job): Promise<void> {
    await atomicWriteWithoutLinks(getWorkspaceDataDir(), path.join(this.folderOf(job.id), 'job.json'), Buffer.from(JSON.stringify(job, null, 2)));
    this.kind.changed?.();
  }

  /** The job as it is right now, when it is at work here. */
  working(id: string): Job | undefined {
    return this.atWork.get(this.key(id))?.job;
  }

  async load(id: string): Promise<Job | undefined> {
    if (!isUploadId(id)) return undefined;
    const working = this.working(id);
    if (working) return working;
    const file = path.join(this.folderOf(id), 'job.json');
    const text = await fs.readFile(file, 'utf8').catch(error => { if (isNotThere(error)) return undefined; throw error; });
    if (text === undefined) return undefined;
    try { return JSON.parse(text) as Job; }
    catch (error) {
      log.error('The record of a job could not be read', { folder: this.kind.folder, id, error });
      return this.kind.unreadable?.(id, (await fs.stat(file)).mtimeMs);
    }
  }

  async loadAll(): Promise<Job[]> {
    const names = await fs.readdir(this.root()).catch(error => { if (isNotThere(error)) return []; throw error; });
    return (await Promise.all(names.filter(isUploadId).map(id => this.load(id)))).filter(job => job !== undefined);
  }

  /** Works on it for the person who asked for it. One that is at work already is left alone. */
  async start(job: Job): Promise<void> {
    job.worker = globalThis.__flujoRunOwner ?? await getRuntimeProcessIdentity();
    const key = this.key(job.id);
    if (this.atWork.has(key)) return;
    const stop = new AbortController();
    const ended = runWhatWasAsked(job, () => this.kind.work(job, stop.signal))
      .then(outcome => outcome === 'forget' ? this.forget(job.id) : undefined)
      .catch(error => { if (!stop.signal.aborted) log.warn('A job goes on with the next check', { folder: this.kind.folder, id: job.id, error }); })
      .finally(() => { this.atWork.delete(key); this.kind.changed?.(); });
    this.atWork.set(key, { job, stop, ended });
  }

  /** Resolves when nothing works on it any more. */
  async ended(id: string): Promise<void> {
    await this.atWork.get(this.key(id))?.ended;
  }

  isStopping(id: string): boolean {
    return this.atWork.get(this.key(id))?.stop.signal.aborted === true;
  }

  async stop(id: string): Promise<void> {
    this.atWork.get(this.key(id))?.stop.abort();
    await this.ended(id);
  }

  /** Stops it when it is at work, and removes everything of it. */
  async remove(id: string): Promise<void> {
    this.folderOf(id);
    await this.stop(id);
    await this.forget(id);
    this.kind.changed?.();
  }

  private forget(id: string): Promise<void> {
    return removeWithRetry(this.folderOf(id));
  }

  /** Stops all that is at work in this workspace. Where the workspace stays, it goes on with the next check. */
  async pauseAll(): Promise<void> {
    const works = (await this.loadAll()).flatMap(({ id }) => this.atWork.get(this.key(id)) ?? []);
    for (const { stop } of works) stop.abort(LATER);
    await Promise.all(works.map(({ ended }) => ended));
  }

  private isLeft(job: Job): boolean {
    return this.kind.isAtWork(job) && !this.atWork.has(this.key(job.id));
  }

  /** Jobs that FLUJO was at when it stopped go on. */
  async resumeInterrupted(): Promise<{ resumed: number }> {
    if (await isLocked()) return { resumed: 0 };
    if (!(await this.loadAll()).some(job => this.isLeft(job))) return { resumed: 0 };
    return withWorkspaceRuntimeLock(this.kind.folder, async () => {
      const worker = globalThis.__flujoRunOwner ?? await getRuntimeProcessIdentity();
      let resumed = 0;
      for (const job of (await this.loadAll()).filter(item => this.isLeft(item))) {
        const isElsewhere = job.worker && job.worker.processInstanceId !== worker.processInstanceId && await isRuntimeProcessIdentityAlive(job.worker);
        if (isElsewhere) continue;
        await this.save({ ...job, worker });
        await this.start(job);
        resumed += 1;
      }
      return { resumed };
    });
  }
}
