import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs, type BigIntStats } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { PlainFileReadError, readPlainFile } from '@/utils/readPlainFile';
import { fileErrorCode, isTransientFileError, replaceFileWithRetry } from '@/utils/transientFileRetry';
import { newFolder } from '@/utils/newFolder';
import type { RuntimeProcessIdentity } from '../enduringAgents/runtimeLock';

const log = createLogger('backend/services/snapshot/snapshotLock');

export type SnapshotOperationKind = 'capture' | 'read' | 'revert' | 'cleanup' | 'migration';
type ClosedOwnerField = 'shape' | 'dev' | 'ino' | 'mode' | 'uid' | 'gid' | 'nlink' | 'size';
export type SnapshotLeaseFailure = `closed-owner:${ClosedOwnerField}`
  | 'candidate-directory' | 'authored-owner-bytes' | 'published-owner' | 'release-owner'
  | 'retirement-owner' | 'contended' | 'queued'
  | 'owner-directory' | 'owner-schema' | 'owner-unavailable'
  | `owner-read:${PlainFileReadError['code']}` | `owner-read:${NonNullable<PlainFileReadError['detail']>}`;

interface SnapshotLeaseContext {
  heldKeys: Set<string>;
}

interface SnapshotLeaseOwner {
  pid: number;
  startedAt: string;
  operation: SnapshotOperationKind;
  ownerId?: string;
  identity?: RuntimeProcessIdentity;
}

interface ObservedOwner {
  owner: SnapshotLeaseOwner;
  digest: string;
  directory: BigIntStats;
}

declare global {
  var __flujoSnapshotOperationTails: Map<string, Promise<void>> | undefined;
  var __flujoSnapshotOperationContext: AsyncLocalStorage<SnapshotLeaseContext> | undefined;
  var __flujoSnapshotOperationActivity: Map<string, Map<SnapshotOperationKind, number>> | undefined;
  var __flujoSnapshotReleasedOwners: Set<string> | undefined;
}

const tails = globalThis.__flujoSnapshotOperationTails
  ?? (globalThis.__flujoSnapshotOperationTails = new Map());
const context = globalThis.__flujoSnapshotOperationContext
  ?? (globalThis.__flujoSnapshotOperationContext = new AsyncLocalStorage());
const activity = globalThis.__flujoSnapshotOperationActivity
  ?? (globalThis.__flujoSnapshotOperationActivity = new Map());
const releasedOwners = globalThis.__flujoSnapshotReleasedOwners
  ?? (globalThis.__flujoSnapshotReleasedOwners = new Set());

export class SnapshotLeaseBusyError extends Error {
  readonly code = 'SNAPSHOT_STORE_BUSY';

  constructor(readonly detail?: SnapshotLeaseFailure) {
    super('Snapshot storage is temporarily busy');
    this.name = 'SnapshotLeaseBusyError';
  }
}

function keyFor(root: string): string {
  const resolved = path.resolve(root);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function lockDirectory(root: string): string {
  return `${path.resolve(root)}.operation-lock`;
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function sameDirectory(first: BigIntStats, second: BigIntStats): boolean {
  return second.isDirectory() && !second.isSymbolicLink() && first.dev === second.dev && first.ino === second.ino
    && first.mode === second.mode && first.uid === second.uid && first.gid === second.gid;
}

async function readOwner(root: string, diagnoseRefusal = false): Promise<ObservedOwner | undefined> {
  const refuse = (detail: SnapshotLeaseFailure): undefined => {
    if (diagnoseRefusal) throw new SnapshotLeaseBusyError(detail);
    return undefined;
  };
  try {
    const lock = lockDirectory(root);
    const directory = await fs.lstat(lock, { bigint: true });
    if (!directory.isDirectory() || directory.isSymbolicLink()) return refuse('owner-directory');
    const bytes = await readPlainFile(path.join(lock, 'owner.json'), { maxBytes: 4096, ownerOnly: true });
    if (!sameDirectory(directory, await fs.lstat(lock, { bigint: true }))) return refuse('owner-directory');
    const value = JSON.parse(bytes.toString('utf8')) as Partial<SnapshotLeaseOwner>;
    if (
      Number.isSafeInteger(value.pid)
      && value.pid! > 0
      && typeof value.startedAt === 'string'
      && Number.isFinite(Date.parse(value.startedAt))
      && ['capture', 'read', 'revert', 'cleanup', 'migration'].includes(value.operation!)
      && (value.ownerId === undefined || /^[a-f0-9-]{36}$/.test(value.ownerId))
      && (value.identity === undefined || (value.identity.pid === value.pid
        && typeof value.identity.processInstanceId === 'string'
        && (value.identity.processBirthMarkerV2 === undefined || typeof value.identity.processBirthMarkerV2 === 'string')))
    ) {
      return { owner: value as SnapshotLeaseOwner, digest: createHash('sha256').update(bytes).digest('hex'), directory };
    }
    return refuse('owner-schema');
  } catch (error) {
    // Missing/partial/unreadable ownership is uncertainty, never proof of death.
    if (diagnoseRefusal) {
      if (error instanceof SnapshotLeaseBusyError) throw error;
      if (error instanceof PlainFileReadError) throw new SnapshotLeaseBusyError(`owner-read:${error.detail ?? error.code}`);
      throw new SnapshotLeaseBusyError('owner-unavailable');
    }
  }
  return undefined;
}

async function withLeaseTransition<T>(root: string, task: (assertOwned: () => Promise<void>) => Promise<T>): Promise<T> {
  // All publishers and reapers in the selected workspace use the existing
  // owner-generation/recovery-intent protocol. A stale observation is checked
  // again under that fence before it can create or remove an entry.
  const { withWorkspaceRuntimeLock } = await import('../enduringAgents/runtimeLock');
  const name = `snapshot_transition_${createHash('sha256').update(keyFor(root)).digest('hex').slice(0, 40)}`;
  return withWorkspaceRuntimeLock(name, async fence => {
    await fence.assertOwned();
    return task(() => fence.assertOwned());
  });
}

async function ownerIsGone(root: string, { owner, digest }: ObservedOwner): Promise<boolean> {
  if (owner.ownerId && releasedOwners.has(owner.ownerId)) return true;
  try {
    const release = JSON.parse((await readPlainFile(path.join(lockDirectory(root), 'retire.json'), { maxBytes: 4096, ownerOnly: true })).toString('utf8'));
    if (release?.targetDigest === digest) return true;
  } catch { /* No release is recorded, so only the owner's process can tell. */ }
  if (!owner.identity) return !processAlive(owner.pid);
  const { isRuntimeProcessIdentityAlive } = await import('../enduringAgents/runtimeLock');
  return !await isRuntimeProcessIdentityAlive(owner.identity);
}

function sameGeneration(first: ObservedOwner, second: ObservedOwner | undefined): boolean {
  return first.digest === second?.digest && sameDirectory(first.directory, second.directory);
}

/** Tells other processes that this owner is done while its folder cannot be moved yet. */
async function recordRelease(lock: string, targetDigest: string): Promise<void> {
  const record = path.join(lock, 'retire.json');
  try {
    await fs.rm(record, { force: true });
    await fs.writeFile(record, JSON.stringify({ targetDigest }), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    log.debug('The release of the snapshot lock could not be recorded for other processes', { code: fileErrorCode(error) });
  }
}

/** Whatever cannot be removed now, also from earlier runs, is tried again with the next retirement. Unknown files stay. */
async function removeRetiredFolders(lock: string): Promise<void> {
  const parent = path.dirname(lock);
  const names = await fs.readdir(parent).catch(() => []);
  for (const name of names.filter(candidate => candidate.startsWith(`${path.basename(lock)}.retired-`))) {
    const retired = path.join(parent, name);
    try {
      await fs.rm(path.join(retired, 'owner.json'), { force: true });
      await fs.rm(path.join(retired, 'retire.json'), { force: true });
      await fs.rmdir(retired);
    } catch (error) {
      log.debug('A retired snapshot lock folder stays for now', { code: fileErrorCode(error) });
    }
  }
}

async function retireOwner(root: string, observed: ObservedOwner, delaysMs?: readonly number[]): Promise<boolean> {
  return withLeaseTransition(root, async assertOwned => {
    if (!sameGeneration(observed, await readOwner(root)) || !await ownerIsGone(root, observed)) return false;
    const lock = lockDirectory(root);
    await replaceFileWithRetry(lock, `${lock}.retired-${randomUUID()}`, {
      label: 'snapshot-lock-retire',
      delaysMs,
      beforeAttempt: async () => {
        await assertOwned();
        if (!sameGeneration(observed, await readOwner(root))) throw new SnapshotLeaseBusyError('retirement-owner');
      },
    });
    if (observed.owner.ownerId) releasedOwners.delete(observed.owner.ownerId);
    await removeRetiredFolders(lock);
    return true;
  });
}

/**
 * Makes room when the last owner is done or its process has ended. While its folder is still blocked, the lock counts
 * as taken. The move is tried once: whoever waits for the lock asks again, and two nested waits would add up to minutes.
 */
async function retireGoneOwner(root: string): Promise<boolean> {
  const previous = await readOwner(root);
  if (!previous || !await ownerIsGone(root, previous)) return false;
  try { return await retireOwner(root, previous, []); }
  catch (error) {
    if (error instanceof SnapshotLeaseBusyError || isTransientFileError(error)) return false;
    throw error;
  }
}

async function releaseOwner(root: string, admitted: ObservedOwner, ownerId: string): Promise<void> {
  const current = await readOwner(root);
  const directory = await fs.lstat(lockDirectory(root), { bigint: true }).catch(error => {
    if (fileErrorCode(error) === 'ENOENT') return undefined;
    return admitted.directory;
  });
  if (!directory || !sameDirectory(admitted.directory, directory) || (current && !sameGeneration(admitted, current))) {
    throw new SnapshotLeaseBusyError('release-owner');
  }
  releasedOwners.add(ownerId);
  try {
    if (!await retireOwner(root, admitted)) throw new SnapshotLeaseBusyError('retirement-owner');
  } catch (error) {
    log.warn('The snapshot lock could not be removed yet; the next snapshot removes it', {
      reason: error instanceof SnapshotLeaseBusyError ? error.detail : fileErrorCode(error),
    });
    await recordRelease(lockDirectory(root), admitted.digest);
  }
}

async function acquireFilesystemLease(
  root: string,
  operation: SnapshotOperationKind,
): Promise<() => Promise<void>> {
  const lock = lockDirectory(root);
  await fs.mkdir(path.dirname(lock), { recursive: true });
  const { getRuntimeProcessIdentity } = await import('../enduringAgents/runtimeLock');
  const ownerId = randomUUID();
  const owner: SnapshotLeaseOwner = {
    pid: process.pid, startedAt: new Date().toISOString(), operation,
    ownerId, identity: await getRuntimeProcessIdentity(),
  };
  const ownerBytes = Buffer.from(JSON.stringify(owner), 'utf8');
  const ownerDigest = createHash('sha256').update(ownerBytes).digest('hex');
  // Publish a complete private directory atomically. No process observes a
  // directory before its owner record exists, or executes shared temp contents.
  const candidate = await newFolder(`${lock}.candidate-`);
  await fs.chmod(candidate, 0o700);
  const candidateDirectory = await fs.lstat(candidate, { bigint: true });
  const candidateOwnerPath = path.join(candidate, 'owner.json');
  let candidateOwner: BigIntStats | undefined;
  let published = false;
  try {
    const ownerHandle = await fs.open(candidateOwnerPath, 'wx', 0o600);
    try {
      candidateOwner = await ownerHandle.stat({ bigint: true });
      await ownerHandle.writeFile(ownerBytes);
      await ownerHandle.sync();
      candidateOwner = await ownerHandle.stat({ bigint: true });
    }
    finally { await ownerHandle.close(); }
    // Windows may finalize write timestamps when the last writable handle
    // closes. Bind the closed snapshot to our descriptor's exact stable identity
    // before using its timestamps for subsequent read admission. The authored
    // bytes are checked separately; a fresh pathname stat alone grants nothing.
    const closedOwner = await fs.lstat(candidateOwnerPath, { bigint: true });
    if (!candidateOwner || !closedOwner.isFile() || closedOwner.isSymbolicLink()
        || closedOwner.dev !== candidateOwner.dev || closedOwner.ino !== candidateOwner.ino
        || closedOwner.mode !== candidateOwner.mode || closedOwner.uid !== candidateOwner.uid || closedOwner.gid !== candidateOwner.gid
        || closedOwner.nlink !== BigInt(1) || closedOwner.nlink !== candidateOwner.nlink
        || closedOwner.size !== BigInt(ownerBytes.byteLength)) {
      const field: ClosedOwnerField = !candidateOwner || !closedOwner.isFile() || closedOwner.isSymbolicLink() ? 'shape'
        : closedOwner.nlink !== BigInt(1) ? 'nlink'
        : (['dev', 'ino', 'mode', 'uid', 'gid', 'nlink'] as const).find(key => closedOwner[key] !== candidateOwner![key]) ?? 'size';
      throw new SnapshotLeaseBusyError(`closed-owner:${field}`);
    }
    candidateOwner = closedOwner;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      let exists = false;
      try { await fs.lstat(lock); exists = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (!exists) {
        try {
          const release = await withLeaseTransition(root, async assertOwned => {
            try { await fs.lstat(lock); return undefined; }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
            await assertOwned();
            if (!sameDirectory(candidateDirectory, await fs.lstat(candidate, { bigint: true }))) throw new SnapshotLeaseBusyError('candidate-directory');
            const written = await readPlainFile(candidateOwnerPath, { expected: candidateOwner, maxBytes: 4096, ownerOnly: true });
            if (!written.equals(ownerBytes)) throw new SnapshotLeaseBusyError('authored-owner-bytes');
            await assertOwned();
            await fs.rename(candidate, lock);
            published = true;
            const admitted = await readOwner(root, true);
            if (!admitted || admitted.owner.ownerId !== owner.ownerId || admitted.digest !== ownerDigest
                || !sameDirectory(candidateDirectory, admitted.directory)) throw new SnapshotLeaseBusyError('published-owner');
            return () => releaseOwner(root, admitted, ownerId);
          });
          if (release) return release;
        } catch (error) {
          if (published) releasedOwners.add(ownerId);
          if (published || !['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        }
      }
      if (await retireGoneOwner(root)) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50);
        timer.unref?.();
      });
    }
    throw new SnapshotLeaseBusyError('contended');
  } finally {
    if (!published) {
      try {
        if (sameDirectory(candidateDirectory, await fs.lstat(candidate, { bigint: true }))) {
          const current = await fs.lstat(candidateOwnerPath, { bigint: true }).catch(() => undefined);
          if (candidateOwner && current?.isFile() && !current.isSymbolicLink()
              && current.dev === candidateOwner.dev && current.ino === candidateOwner.ino) await fs.unlink(candidateOwnerPath);
          if (sameDirectory(candidateDirectory, await fs.lstat(candidate, { bigint: true }))) await fs.rmdir(candidate);
        }
      } catch { /* preserve uncertain or unowned candidate entries */ }
    }
  }
}

function changeActivity(root: string, operation: SnapshotOperationKind, delta: 1 | -1): void {
  const key = keyFor(root);
  const counts = activity.get(key) ?? new Map<SnapshotOperationKind, number>();
  const next = Math.max(0, (counts.get(operation) ?? 0) + delta);
  if (next === 0) counts.delete(operation);
  else counts.set(operation, next);
  if (counts.size === 0) activity.delete(key);
  else activity.set(key, counts);
}

export function snapshotOperationActivity(
  root: string,
): Readonly<Record<SnapshotOperationKind, number>> {
  const counts = activity.get(keyFor(root));
  return {
    capture: counts?.get('capture') ?? 0,
    read: counts?.get('read') ?? 0,
    revert: counts?.get('revert') ?? 0,
    cleanup: counts?.get('cleanup') ?? 0,
    migration: counts?.get('migration') ?? 0,
  };
}

/**
 * Serialize every operation that can observe or mutate one workspace snapshot
 * store. Async-local ownership makes nested reads/reverts re-entrant, while the
 * atomic directory lease composes across Next workers and migration processes.
 */
export async function withSnapshotStoreLease<T>(
  root: string,
  operation: SnapshotOperationKind,
  task: () => Promise<T>,
  options: { failIfBusy?: boolean } = {},
): Promise<T> {
  const key = keyFor(root);
  const inherited = context.getStore();
  if (inherited?.heldKeys.has(key)) {
    changeActivity(root, operation, 1);
    try {
      return await task();
    } finally {
      changeActivity(root, operation, -1);
    }
  }

  if (options.failIfBusy && tails.has(key)) throw new SnapshotLeaseBusyError('queued');

  // eslint-disable-next-line flujo/queue-through-helper -- the turn is held until it is given back, together with a lock other programs see
  const predecessor = tails.get(key) ?? Promise.resolve();
  let releaseQueue!: () => void;
  const current = new Promise<void>((resolve) => { releaseQueue = resolve; });
  const tail = predecessor.catch(() => undefined).then(() => current);
  tails.set(key, tail);

  await predecessor.catch(() => undefined);
  const releaseFilesystem = await acquireFilesystemLease(root, operation).catch((error) => {
    releaseQueue();
    if (tails.get(key) === tail) tails.delete(key);
    throw fileErrorCode(error) === 'PERSONA_RUNTIME_LOCK_TIMEOUT' ? new SnapshotLeaseBusyError('contended') : error;
  });
  const heldKeys = new Set(inherited?.heldKeys ?? []);
  heldKeys.add(key);
  changeActivity(root, operation, 1);
  try {
    return await context.run({ heldKeys }, task);
  } finally {
    changeActivity(root, operation, -1);
    try { await releaseFilesystem(); }
    finally {
      releaseQueue();
      if (tails.get(key) === tail) tails.delete(key);
    }
  }
}

/** Acquire several stores in deterministic order, used by snapshot migration. */
export async function withSnapshotMigrationLeases<T>(
  roots: readonly string[],
  task: () => Promise<T>,
): Promise<T> {
  const unique = [...new Set(roots.map(root => path.resolve(root)))].sort();
  const acquire = (index: number): Promise<T> => (
    index >= unique.length
      ? task()
      : withSnapshotStoreLease(unique[index], 'migration', () => acquire(index + 1))
  );
  return acquire(0);
}
