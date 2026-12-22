import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs, type BigIntStats } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { PlainFileReadError, readPlainFile } from '@/utils/readPlainFile';
import { replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import type { RuntimeProcessIdentity } from '../enduringAgents/runtimeLock';

export type SnapshotOperationKind = 'capture' | 'read' | 'revert' | 'cleanup' | 'migration';
type ClosedOwnerField = 'shape' | 'dev' | 'ino' | 'mode' | 'uid' | 'gid' | 'nlink' | 'size';
export type SnapshotLeaseFailure = `closed-owner:${ClosedOwnerField}`
  | 'candidate-directory' | 'authored-owner-bytes' | 'published-owner' | 'release-owner'
  | 'retirement-owner' | 'retirement-directory' | 'retirement-record' | 'contended' | 'queued'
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
  var __flujoSnapshotRetirePendingOwners: Set<string> | undefined;
}

const tails = globalThis.__flujoSnapshotOperationTails
  ?? (globalThis.__flujoSnapshotOperationTails = new Map());
const context = globalThis.__flujoSnapshotOperationContext
  ?? (globalThis.__flujoSnapshotOperationContext = new AsyncLocalStorage());
const activity = globalThis.__flujoSnapshotOperationActivity
  ?? (globalThis.__flujoSnapshotOperationActivity = new Map());
const retirePendingOwners = globalThis.__flujoSnapshotRetirePendingOwners
  ?? (globalThis.__flujoSnapshotRetirePendingOwners = new Set());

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

async function readValidRetirementClaim(retirementPath: string, expectedDigest: string): Promise<{ nonce: string } | null> {
  try {
    const bytes = await readPlainFile(retirementPath, { maxBytes: 4096, ownerOnly: true });
    const parsed = JSON.parse(bytes.toString('utf8')) as { nonce?: unknown; targetDigest?: unknown };
    if (typeof parsed.nonce === 'string' && /^[a-f0-9-]{36}$/.test(parsed.nonce) && parsed.targetDigest === expectedDigest) {
      return { nonce: parsed.nonce };
    }
  } catch { /* Missing, partial, or unreadable retirement claims cannot be reused. */ }
  return null;
}

async function isOwnerReclaimable(root: string, observed: ObservedOwner): Promise<boolean> {
  if (observed.owner.ownerId && retirePendingOwners.has(observed.owner.ownerId)) return true;
  const { isRuntimeProcessIdentityAlive } = await import('../enduringAgents/runtimeLock');
  const alive = observed.owner.identity
    ? await isRuntimeProcessIdentityAlive(observed.owner.identity)
    : processAlive(observed.owner.pid);
  if (!alive) return true;
  const retirementPath = path.join(lockDirectory(root), 'retire.json');
  return (await readValidRetirementClaim(retirementPath, observed.digest)) !== null;
}

async function retireOwner(root: string, observed: ObservedOwner, requireDead = false): Promise<boolean> {
  return withLeaseTransition(root, async assertOwned => {
    const admitted = await readOwner(root);
    if (!admitted || admitted.digest !== observed.digest || !sameDirectory(observed.directory, admitted.directory)) return false;
    if (requireDead && !(await isOwnerReclaimable(root, admitted))) return false;
    const lock = lockDirectory(root);
    const retirementPath = path.join(lock, 'retire.json');
    let nonce: string = randomUUID();
    let claimedExisting = false;
    await assertOwned();
    try {
      const handle = await fs.open(retirementPath, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ nonce, targetDigest: observed.digest }));
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') return false;
      if (code !== 'EEXIST') throw error;
      const existing = await readValidRetirementClaim(retirementPath, observed.digest);
      if (existing) {
        nonce = existing.nonce;
        claimedExisting = true;
      } else {
        const stat = await fs.lstat(retirementPath, { bigint: true }).catch(() => undefined);
        if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== BigInt(1)) return false;
        await assertOwned();
        await retryTransientFileOperation(() => fs.unlink(retirementPath), { label: 'snapshot-retire-reclaim' });
        const handle = await fs.open(retirementPath, 'wx', 0o600);
        try {
          await handle.writeFile(JSON.stringify({ nonce, targetDigest: observed.digest }));
          await handle.sync();
        } finally {
          await handle.close();
        }
      }
    }
    const retired = `${lock}.retired-${nonce}`;
    let renamed = false;
    try {
      const current = await readOwner(root);
      if (!current || current.digest !== observed.digest || !sameDirectory(observed.directory, current.directory)) {
        // Do not unlink a pathname that may now belong to a successor.
        return false;
      }
      // Only one retire.json can be installed in a published generation. The winner
      // moves that complete directory away before a successor can publish. Competing
      // reapers must re-read the owner after their exclusive claim, not reuse a PID.
      await replaceFileWithRetry(lock, retired, {
        label: 'snapshot-lock-retire',
        beforeAttempt: async () => { await assertOwned(); },
      });
      renamed = true;
    } catch (error) {
      if (!renamed && !claimedExisting) {
        try {
          const currentDir = await fs.lstat(lock, { bigint: true });
          const claimStat = await fs.lstat(retirementPath, { bigint: true });
          if (sameDirectory(observed.directory, currentDir) && claimStat.isFile()
              && !claimStat.isSymbolicLink() && claimStat.nlink === BigInt(1)) {
            await retryTransientFileOperation(() => fs.unlink(retirementPath), { label: 'snapshot-retire-rollback' });
          }
        } catch { /* Best-effort rollback; stale retirement claims are reclaimed on next acquire. */ }
      }
      throw error;
    }
    const moved = await fs.lstat(retired, { bigint: true });
    if (!sameDirectory(observed.directory, moved)) throw new SnapshotLeaseBusyError('retirement-directory');
    const ownerBytes = await readPlainFile(path.join(retired, 'owner.json'), { maxBytes: 4096, ownerOnly: true });
    const retirement = JSON.parse((await readPlainFile(path.join(retired, 'retire.json'), { maxBytes: 4096, ownerOnly: true })).toString('utf8'));
    if (createHash('sha256').update(ownerBytes).digest('hex') !== observed.digest || retirement.nonce !== nonce) {
      throw new SnapshotLeaseBusyError('retirement-record');
    }
    // Never recursively delete a raced pathname or unexpected entries.
    await assertOwned();
    await retryTransientFileOperation(() => fs.unlink(path.join(retired, 'owner.json')), { label: 'snapshot-retired-owner-unlink' });
    await retryTransientFileOperation(() => fs.unlink(path.join(retired, 'retire.json')), { label: 'snapshot-retired-claim-unlink' });
    await retryTransientFileOperation(() => fs.rmdir(retired), { label: 'snapshot-retired-rmdir' });
    if (observed.owner.ownerId) retirePendingOwners.delete(observed.owner.ownerId);
    return true;
  });
}

async function acquireFilesystemLease(
  root: string,
  operation: SnapshotOperationKind,
): Promise<() => Promise<void>> {
  const lock = lockDirectory(root);
  await fs.mkdir(path.dirname(lock), { recursive: true });
  const { getRuntimeProcessIdentity } = await import('../enduringAgents/runtimeLock');
  const owner: SnapshotLeaseOwner = {
    pid: process.pid, startedAt: new Date().toISOString(), operation,
    ownerId: randomUUID(), identity: await getRuntimeProcessIdentity(),
  };
  const ownerBytes = Buffer.from(JSON.stringify(owner), 'utf8');
  const ownerDigest = createHash('sha256').update(ownerBytes).digest('hex');
  // Publish a complete private directory atomically. No process observes a
  // directory before its owner record exists, or executes shared temp contents.
  const candidate = await fs.mkdtemp(`${lock}.candidate-`);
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
            return async () => {
              if (owner.ownerId) retirePendingOwners.add(owner.ownerId);
              const current = await readOwner(root);
              if (!current || current.owner.ownerId !== owner.ownerId || current.digest !== admitted.digest
                  || !sameDirectory(admitted.directory, current.directory)) {
                if (owner.ownerId) retirePendingOwners.delete(owner.ownerId);
                throw new SnapshotLeaseBusyError('release-owner');
              }
              if (!await retireOwner(root, current)) throw new SnapshotLeaseBusyError('retirement-owner');
              if (owner.ownerId) retirePendingOwners.delete(owner.ownerId);
            };
          });
          if (release) return release;
        } catch (error) {
          if (published || !['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        }
      }
      const previous = await readOwner(root);
      if (previous && await isOwnerReclaimable(root, previous)) {
        if (await retireOwner(root, previous, true)) continue;
      }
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

  const predecessor = tails.get(key) ?? Promise.resolve();
  let releaseQueue!: () => void;
  const current = new Promise<void>((resolve) => { releaseQueue = resolve; });
  const tail = predecessor.catch(() => undefined).then(() => current);
  tails.set(key, tail);

  await predecessor.catch(() => undefined);
  const releaseFilesystem = await acquireFilesystemLease(root, operation).catch((error) => {
    releaseQueue();
    if (tails.get(key) === tail) tails.delete(key);
    throw error;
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
