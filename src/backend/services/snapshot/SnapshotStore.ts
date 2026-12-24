import path from 'node:path';
import isEqual from 'lodash/isEqual';
import { promises as fs } from 'node:fs';
import { simpleGit, type SimpleGit } from 'simple-git';
import { createLogger } from '@/utils/logger';
import { diskSpace } from '@/backend/services/storageCare/diskSpace';
import { clearItem, loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage/storage';
import {
  DEFAULT_SNAPSHOT_RETENTION_POLICY,
  isSnapshotRetentionPolicy,
  type SnapshotActivity,
  type SnapshotRepositoryUsage,
  type SnapshotRetentionPolicy,
  type SnapshotStatus,
  type SnapshotUsage,
} from '@/shared/types/snapshot';
import {
  SnapshotLeaseBusyError,
  snapshotOperationActivity,
  withSnapshotMigrationLeases,
  withSnapshotStoreLease,
  type SnapshotOperationKind,
} from './snapshotLock';
import {
  openSnapshotFolderAtRoot,
  snapshotFolderAccessActivity,
  snapshotFolderAccessSupported,
} from './openSnapshotFolder';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';

const log = createLogger('backend/services/snapshot/SnapshotStore');
const REPOSITORY_ID = /^[a-f0-9]{16}$/i;
const MIN_CAPTURE_FREE_BYTES = 64 * 1024 * 1024;
const SHARE_OF_THE_DISK = 1 / 20;
/** States that are kept for as long as something needs them, not by their number or age. */
export const LOOK_REFS = 'refs/flujo/looks/';

const runtime = globalThis as typeof globalThis & { __flujoHeldSnapshots?: Map<string, WeakRef<object>> };
/** States running work compares with, by id, each as long as its owner lives. */
const held = runtime.__flujoHeldSnapshots ??= new Map();

let snapshotRootForTests: string | null = null;
let lastCleanupAt: string | undefined;

export class SnapshotStoreBusyError extends SnapshotLeaseBusyError {
  constructor(detail?: SnapshotLeaseBusyError['detail']) {
    super(detail);
    this.name = 'SnapshotStoreBusyError';
  }
}

/** Test seam for an isolated workspace snapshot store. */
export function _setSnapshotStoreDirForTests(dir: string | null): string | null {
  const previous = snapshotRootForTests;
  snapshotRootForTests = dir;
  lastCleanupAt = undefined;
  return previous;
}

function snapshotRoot(): string {
  if (snapshotRootForTests) return snapshotRootForTests;
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy, so client-side module analysis can import this service
  const { getWorkspaceDataDir } = require('@/utils/workspace');
  return path.join(getWorkspaceDataDir(), 'snapshots');
}

interface DirectoryState { bytes: number; changedAt: number }

/** The bytes below a folder, and when something in it changed last. */
async function directoryState(directory: string): Promise<DirectoryState> {
  const total: DirectoryState = { bytes: 0, changedAt: (await fs.stat(directory)).mtimeMs };
  const add = (bytes: number, changedAt: number) => {
    total.bytes += bytes;
    total.changedAt = Math.max(total.changedAt, changedAt);
  };
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const { bytes, changedAt } = await directoryState(child);
      add(bytes, changedAt);
    } else if (entry.isFile()) {
      const { size, mtimeMs } = await fs.stat(child);
      add(size, mtimeMs);
    }
  }
  return total;
}

function parseCountObjects(output: string, fallback: number): number {
  let logical = 0;
  for (const line of output.split(/\r?\n/)) {
    const [key, raw] = line.split(':').map(part => part.trim());
    const value = Number.parseInt(raw ?? '', 10);
    if (!Number.isFinite(value)) continue;
    if (key === 'size' || key === 'size-pack' || key === 'size-garbage') {
      logical += value * 1024;
    }
  }
  return logical || fallback;
}

function gitForSnapshot(gitDir: string): SimpleGit {
  // v4 permits this otherwise blocked environment key only on an explicit
  // client. The value is the computed shadow repository path, never caller input.
  return simpleGit({ baseDir: path.dirname(gitDir), allowEnvironment: ['GIT_DIR'] })
    .env('GIT_DIR', gitDir);
}

async function usageFor(root: string, id: string): Promise<SnapshotRepositoryUsage> {
  const gitDir = path.join(root, id, 'git');
  const base: SnapshotRepositoryUsage = {
    id,
    label: `Snapshot repository ${id.slice(0, 8)}`,
    logicalBytes: 0,
    onDiskBytes: 0,
    commitCount: 0,
    health: 'healthy',
  };
  try {
    base.onDiskBytes = (await directoryState(gitDir)).bytes;
    const git = gitForSnapshot(gitDir);
    // Reject stores with broken refs, missing reachable objects, or invalid
    // packs before presenting them as usable snapshot history.
    await git.raw(['fsck', '--full', '--no-dangling']);
    base.commitCount = await countCommits(gitDir);
    const dates = (await git.raw([
      'log',
      '--all',
      '--format=%ct',
      '--reverse',
    ])).trim().split(/\s+/).filter(Boolean);
    if (dates[0]) base.oldestCaptureAt = new Date(Number(dates[0]) * 1000).toISOString();
    if (dates.length) {
      base.newestCaptureAt = new Date(Number(dates[dates.length - 1]) * 1000).toISOString();
    }
    base.logicalBytes = parseCountObjects(
      await git.raw(['count-objects', '-v']),
      base.onDiskBytes,
    );
  } catch (error) {
    base.health = 'corrupt';
    log.warn('Could not validate shadow repository', { id, error });
  }
  return base;
}

/** The last answer for each repository, with how its files were then. */
const looked = new Map<string, { state: DirectoryState; usage: SnapshotRepositoryUsage }>();

/** The same for a page: Git only looks again at a repository in which something changed. */
async function knownUsageFor(root: string, id: string): Promise<SnapshotRepositoryUsage> {
  const gitDir = path.join(root, id, 'git');
  const state = await directoryState(gitDir).catch(() => undefined);
  const before = looked.get(gitDir);
  if (state && isEqual(before?.state, state)) return before!.usage;
  const usage = await usageFor(root, id);
  if (state) looked.set(gitDir, { state, usage });
  return usage;
}

interface CaptureRef {
  ref: string;
  sha: string;
  createdAt: number;
}

async function captureRefs(gitDir: string): Promise<CaptureRef[]> {
  const output = await gitForSnapshot(gitDir).raw([
    'for-each-ref',
    '--sort=creatordate',
    '--format=%(refname)%00%(objectname)%00%(creatordate:unix)',
    'refs/flujo',
  ]);
  return output.split(/\r?\n/).filter(Boolean).flatMap((line) => {
    const [ref, sha, timestamp] = line.split('\0');
    const createdAt = Number(timestamp) * 1000;
    return ref && /^[a-f0-9]{40,64}$/i.test(sha ?? '') && Number.isFinite(createdAt)
      ? [{ ref, sha, createdAt }]
      : [];
  });
}

/** The states retention no longer keeps. Those in `needed` stay and do not count. */
function expiredRefs(refs: readonly CaptureRef[], needed: ReadonlySet<string>, policy: SnapshotRetentionPolicy, commitCount: number): CaptureRef[] {
  const counted = refs.filter(item => !needed.has(item.sha) && !item.ref.startsWith(LOOK_REFS));
  const kept = new Set(policy.maxCapturesPerRoot === 0 ? [] : counted.slice(-policy.maxCapturesPerRoot));
  const now = Date.now();
  return refs.filter(item => !needed.has(item.sha) && (
    !kept.has(item)
    || now - item.createdAt > policy.maxAgeMs
    || (commitCount > policy.maxCapturesPerRoot && item.ref.startsWith('refs/flujo/legacy/'))
  ));
}

async function countCommits(gitDir: string): Promise<number> {
  return Number.parseInt((await gitForSnapshot(gitDir).raw(['rev-list', '--count', '--all'])).trim(), 10) || 0;
}

async function compactRepository(gitDir: string): Promise<void> {
  const git = gitForSnapshot(gitDir);
  await git.raw(['reflog', 'expire', '--expire=now', '--all']);
  await git.raw(['gc', '--prune=now']);
}

async function availableBytes(candidate: string): Promise<number | undefined> {
  try {
    let current = candidate;
    while (true) {
      try {
        const stats = await fs.statfs(current);
        return Number(stats.bavail) * Number(stats.bsize);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const parent = path.dirname(current);
        if (parent === current) throw error;
        current = parent;
      }
    }
  } catch (error) {
    log.debug('Filesystem free-space accounting unavailable', { error });
    return undefined;
  }
}

export class SnapshotStore {
  rootPath(): string {
    return snapshotRoot();
  }

  async openFolder(): Promise<void> {
    await openSnapshotFolderAtRoot(snapshotRoot());
  }

  async policy(): Promise<SnapshotRetentionPolicy> {
    return await this.savedPolicy() ?? await this.automaticPolicy();
  }

  /** The policy somebody saved, which counts instead of the automatic one. */
  async savedPolicy(): Promise<SnapshotRetentionPolicy | undefined> {
    try {
      const saved = await loadItem<unknown>(StorageKey.SNAPSHOT_RETENTION_POLICY, undefined);
      return isSnapshotRetentionPolicy(saved) ? saved : undefined;
    } catch (error: unknown) {
      log.warn('Could not load snapshot retention policy', { error });
      return undefined;
    }
  }

  private async automaticPolicy(): Promise<SnapshotRetentionPolicy> {
    const share = await diskSpace().then(({ total }) => Math.floor(total * SHARE_OF_THE_DISK), () => 0);
    return { ...DEFAULT_SNAPSHOT_RETENTION_POLICY, maxBytes: Math.max(DEFAULT_SNAPSHOT_RETENTION_POLICY.maxBytes, share) };
  }

  async forgetSavedPolicy(): Promise<void> {
    await clearItem(StorageKey.SNAPSHOT_RETENTION_POLICY);
  }

  async updatePolicy(policy: SnapshotRetentionPolicy): Promise<SnapshotRetentionPolicy> {
    if (!isSnapshotRetentionPolicy(policy)) throw new Error('Invalid snapshot retention policy');
    await saveItem(StorageKey.SNAPSHOT_RETENTION_POLICY, policy);
    return policy;
  }

  async withAccess<T>(
    operation: SnapshotOperationKind,
    task: () => Promise<T>,
    options?: { failIfBusy?: boolean },
  ): Promise<T> {
    try {
      const access = () => withSnapshotStoreLease(snapshotRoot(), operation, task, options);
      return operation === 'read'
        ? await access()
        : await withWorkspaceMutation(access);
    } catch (error) {
      if (error instanceof SnapshotLeaseBusyError) throw new SnapshotStoreBusyError(error.detail);
      throw error;
    }
  }

  /** Compatibility alias for capture callers. */
  async withExclusiveAccess<T>(operation: () => Promise<T>): Promise<T> {
    return this.withAccess('capture', operation);
  }

  async withMigrationAccess<T>(
    roots: readonly string[],
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await withWorkspaceMutation(
        () => withSnapshotMigrationLeases(roots, operation),
      );
    } catch (error) {
      if (error instanceof SnapshotLeaseBusyError) throw new SnapshotStoreBusyError(error.detail);
      throw error;
    }
  }

  /** Keeps the state `sha` through every cleanup until `letGo`, or until nothing uses `owner` any more. */
  hold(sha: string, owner: object): void {
    held.set(sha, new WeakRef(owner));
  }

  letGo(sha: string): void {
    held.delete(sha);
  }

  /** States that running work or a note about another machine's changes (#1926) still needs. */
  private async neededStates(): Promise<Set<string>> {
    for (const [sha, owner] of held) if (!owner.deref()) held.delete(sha);
    const { notedFileStates } = await import('@/backend/services/fleet/machineChanges');
    return new Set([...held.keys(), ...await notedFileStates()]);
  }

  private async repositoryIds(root: string): Promise<string[]> {
    try {
      return (await fs.readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && REPOSITORY_ID.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    } catch (error: unknown) {
      const code = typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined;
      if (code !== 'ENOENT') log.warn('Could not enumerate snapshot store', { root, error });
      return [];
    }
  }

  private async onDiskBytes(): Promise<number> {
    let total = 0;
    for (const id of await this.repositoryIds(snapshotRoot())) {
      total += await directoryState(path.join(snapshotRoot(), id, 'git')).then(({ bytes }) => bytes, () => 0);
    }
    return total;
  }

  /** Cleans up when something is there to clean. Finding that out does not check every stored file. Never throws. */
  async cleanupWhenNeeded(): Promise<void> {
    try {
      const policy = await this.policy();
      if (policy.enabled && policy.automaticCleanup && await this.withAccess('read', () => this.needsCleanup(policy))) await this.cleanup();
    } catch (error) {
      log.warn('snapshot cleanup failed', { error });
    }
  }

  private async needsCleanup(policy: SnapshotRetentionPolicy): Promise<boolean> {
    if (await this.onDiskBytes() > policy.maxBytes) return true;
    const needed = await this.neededStates();
    for (const id of await this.repositoryIds(snapshotRoot())) {
      const gitDir = path.join(snapshotRoot(), id, 'git');
      const refs = await captureRefs(gitDir).catch(() => []);
      const commits = refs.every(item => item.ref.startsWith('refs/flujo/legacy/')) ? await countCommits(gitDir).catch(() => 0) : refs.length;
      if (expiredRefs(refs, needed, policy, commits).length > 0 || (refs.length === 0 && commits > 0)) return true;
    }
    return false;
  }

  async usageAt(root: string = snapshotRoot(), look = usageFor): Promise<SnapshotUsage> {
    const ids = await this.repositoryIds(root);
    // Keep Git subprocess lifetime bounded. A large workspace may contain many
    // repositories; serial inventory avoids process spikes and makes every child
    // settle before the status request returns.
    const repositories: SnapshotRepositoryUsage[] = [];
    for (const id of ids) repositories.push(await look(root, id));
    return {
      logicalBytes: repositories.reduce((sum, repository) => sum + repository.logicalBytes, 0),
      onDiskBytes: repositories.reduce((sum, repository) => sum + repository.onDiskBytes, 0),
      repositoryCount: repositories.length,
      repositories,
      ...(root === snapshotRoot() && lastCleanupAt ? { lastCleanupAt } : {}),
    };
  }

  async usage(): Promise<SnapshotUsage> {
    return this.withAccess('read', () => this.usageAt());
  }

  async status(): Promise<SnapshotStatus> {
    const root = snapshotRoot();
    const activityBeforeInventory = snapshotOperationActivity(root);
    const folderAccessBeforeInventory = snapshotFolderAccessActivity(root);
    const [policy, usage] = await Promise.all([
      this.policy(), this.withAccess('read', () => this.usageAt(root, knownUsageFor)),
    ]);
    const activityAfterInventory = snapshotOperationActivity(root);
    const folderAccessAfterInventory = snapshotFolderAccessActivity(root);
    const operationWasActive = (operation: SnapshotOperationKind): boolean => (
      activityBeforeInventory[operation] > 0 || activityAfterInventory[operation] > 0
    );
    const capture = operationWasActive('capture');
    const cleanup = operationWasActive('cleanup');
    const revert = operationWasActive('revert');
    const migration = operationWasActive('migration');
    const overBudget = policy.enabled && usage.onDiskBytes > policy.maxBytes;
    const activity: SnapshotActivity = {
      capture,
      cleanup,
      revert,
      migration,
      storageBusy: capture || cleanup || revert || migration,
      captureSuspended: overBudget,
      localFolderAccess: (
        folderAccessBeforeInventory > 0 || folderAccessAfterInventory > 0
      ),
    };
    return {
      policy,
      usage,
      activity,
      localFolderAccessSupported: snapshotFolderAccessSupported(),
      overBudget,
    };
  }

  /**
   * Reclaim expired capture refs, expire reflogs, and compact packs. New-format
   * captures are parentless commits held by retention-owned refs, so pruning an
   * old ref can reclaim its objects without invalidating retained SHAs.
   */
  async cleanup(manual = false): Promise<{ deletedRepositoryIds: string[]; reclaimedBytes: number }> {
    return this.withAccess('cleanup', async () => {
      const policy = await this.policy();
      if (!manual && !policy.enabled) {
        return { deletedRepositoryIds: [], reclaimedBytes: 0 };
      }

      const before = await this.usage();
      const needed = await this.neededStates();
      const now = Date.now();
      const deletedRepositoryIds: string[] = [];
      for (const repository of before.repositories) {
        if (!REPOSITORY_ID.test(repository.id)) continue;
        const repositoryRoot = path.join(snapshotRoot(), repository.id);
        const gitDir = path.join(repositoryRoot, 'git');

        if (repository.health !== 'healthy') continue;
        const refs = await captureRefs(gitDir).catch(() => []);
        if (refs.length === 0) {
          // Legacy linear repositories have no independently expirable refs.
          // Remove them only when the whole repository is outside policy.
          const expired = Boolean(repository.newestCaptureAt)
            && now - Date.parse(repository.newestCaptureAt!) > policy.maxAgeMs;
          if (
            expired
            || repository.commitCount > policy.maxCapturesPerRoot
            || before.onDiskBytes > policy.maxBytes
          ) {
            await fs.rm(repositoryRoot, { recursive: true, force: true });
            deletedRepositoryIds.push(repository.id);
          }
          continue;
        }

        const remove = expiredRefs(refs, needed, policy, repository.commitCount);
        const git = gitForSnapshot(gitDir);
        for (const item of remove) await git.raw(['update-ref', '-d', item.ref]);

        const remaining = refs.filter(item => !remove.some(removed => removed.ref === item.ref));
        if (remaining.length === 0) {
          await fs.rm(repositoryRoot, { recursive: true, force: true });
          deletedRepositoryIds.push(repository.id);
        } else if (remove.length > 0) {
          const newest = remaining.filter(item => !item.ref.startsWith(LOOK_REFS)).at(-1);
          await git.raw(newest ? ['update-ref', 'HEAD', newest.sha] : ['update-ref', '-d', 'HEAD']);
          await compactRepository(gitDir);
        } else if (before.onDiskBytes > policy.maxBytes) {
          await compactRepository(gitDir);
        }
      }

      // Too much on the disk: the oldest tenth goes at a time, what something still needs last, until the rest fits.
      let current = await this.usage();
      while (policy.enabled && current.onDiskBytes > policy.maxBytes) {
        const lastToGo = (capture: CaptureRef) => (needed.has(capture.sha) ? now : 0) + capture.createdAt;
        const spare: { repositoryId: string; capture: CaptureRef }[] = [];
        for (const repository of current.repositories) {
          if (repository.health !== 'healthy' || !REPOSITORY_ID.test(repository.id)) continue;
          const refs = await captureRefs(
            path.join(snapshotRoot(), repository.id, 'git'),
          ).catch(() => []);
          refs.sort((left, right) => lastToGo(left) - lastToGo(right));
          spare.push(...refs.slice(0, -1).map(capture => ({ repositoryId: repository.id, capture })));
        }
        const notNeeded = spare.filter(({ capture }) => !needed.has(capture.sha));
        const oldest = (notNeeded.length ? notNeeded : spare)
          .sort((left, right) => lastToGo(left.capture) - lastToGo(right.capture));
        oldest.length = Math.ceil(oldest.length / 10);
        if (!oldest.length) {
          const victim = [...current.repositories]
            .filter(repository => REPOSITORY_ID.test(repository.id))
            .sort((left, right) => (
              (left.oldestCaptureAt ?? '').localeCompare(right.oldestCaptureAt ?? '')
            ))[0];
          if (!victim) break;
          await fs.rm(path.join(snapshotRoot(), victim.id), { recursive: true, force: true });
          if (!deletedRepositoryIds.includes(victim.id)) deletedRepositoryIds.push(victim.id);
        } else {
          const gitDirOf = (repositoryId: string) => path.join(snapshotRoot(), repositoryId, 'git');
          for (const { repositoryId, capture } of oldest) await gitForSnapshot(gitDirOf(repositoryId)).raw(['update-ref', '-d', capture.ref]);
          for (const repositoryId of new Set(oldest.map(item => item.repositoryId))) await compactRepository(gitDirOf(repositoryId));
        }
        current = await this.usage();
      }

      lastCleanupAt = new Date().toISOString();
      const after = await this.usage();
      return {
        deletedRepositoryIds,
        reclaimedBytes: Math.max(0, before.onDiskBytes - after.onDiskBytes),
      };
    }, { failIfBusy: true });
  }

  /** Delete only the derived workspace snapshot store; never a project path or .git. */
  async deleteAll(): Promise<{ deleted: boolean; reclaimedBytes: number }> {
    return this.withAccess('cleanup', async () => {
      const reclaimedBytes = (await this.usage()).onDiskBytes;
      await fs.rm(snapshotRoot(), { recursive: true, force: true });
      lastCleanupAt = new Date().toISOString();
      return { deleted: true, reclaimedBytes };
    });
  }

  /**
   * Make a bounded best effort before a new capture. ENOSPC/low-free-space
   * conditions disable this capture only; project files and project Git remain
   * untouched.
   */
  async ensureCaptureCapacity(): Promise<boolean> {
    const policy = await this.policy();
    if (!policy.enabled) return true;

    const hasRoom = async () => await this.withAccess('read', () => this.onDiskBytes()) <= policy.maxBytes && await this.hasFreeSpace();
    if (await hasRoom()) return true;

    await this.cleanup().catch((error) => {
      if (!(error instanceof SnapshotStoreBusyError)) {
        log.warn('Pre-capture snapshot cleanup failed', { error });
      }
    });
    return hasRoom();
  }

  async hasFreeSpace(): Promise<boolean> {
    const free = await availableBytes(snapshotRoot());
    return free === undefined || free >= MIN_CAPTURE_FREE_BYTES;
  }
}

export const snapshotStore = new SnapshotStore();
