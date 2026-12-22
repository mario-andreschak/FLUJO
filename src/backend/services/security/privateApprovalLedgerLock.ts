import fs, { constants, type BigIntStats } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readPlainFile } from '@/utils/readPlainFile';
import { replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import {
  getRuntimeProcessIdentity,
  isRuntimeProcessIdentityAlive,
  type RuntimeProcessIdentity,
} from '../enduringAgents/runtimeLock';
import { readPrivateApprovalAsync } from './trustedHostMcp';

export const PRIVATE_APPROVAL_LOCK_WAIT_MS = 5_000;
export const PRIVATE_APPROVAL_LOCK_LEASE_MS = 60_000;
const TORN_LOCK_GRACE_MS = 2_000;

interface PrivateApprovalLockRecord {
  schemaVersion: 1;
  nonce: string;
  pid?: number;
  createdAtMs?: number;
  identity?: RuntimeProcessIdentity;
}

declare global {
  var __flujoPrivateApprovalRetiredNonces: Set<string> | undefined;
}

const retiredNonces = globalThis.__flujoPrivateApprovalRetiredNonces
  ?? (globalThis.__flujoPrivateApprovalRetiredNonces = new Set());

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function sameLockFile(first: BigIntStats, second: BigIntStats): boolean {
  return second.isFile() && !second.isSymbolicLink() && second.nlink === BigInt(1)
    && first.dev === second.dev && first.ino === second.ino
    && first.size === second.size && first.mtimeNs === second.mtimeNs;
}

async function isLockRecordStale(
  lock: string,
  observed: BigIntStats,
  leaseTimeoutMs: number,
  now: number,
): Promise<{ stale: boolean; retiredNonce?: string }> {
  const ageMs = Math.max(0, now - Number(observed.mtimeMs));
  let parsed: Partial<PrivateApprovalLockRecord> | null = null;
  try {
    const bytes = await readPlainFile(lock, { expected: observed, maxBytes: 4096, ownerOnly: true });
    const candidate: unknown = JSON.parse(bytes.toString('utf8'));
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      parsed = candidate as Partial<PrivateApprovalLockRecord>;
    }
  } catch {
    return { stale: ageMs >= Math.min(leaseTimeoutMs, TORN_LOCK_GRACE_MS) };
  }
  if (!parsed) return { stale: ageMs >= Math.min(leaseTimeoutMs, TORN_LOCK_GRACE_MS) };
  const recordNonce = typeof parsed.nonce === 'string' ? parsed.nonce : undefined;
  if (recordNonce && retiredNonces.has(recordNonce)) {
    return { stale: true, retiredNonce: recordNonce };
  }
  if (typeof parsed.createdAtMs === 'number' && Number.isFinite(parsed.createdAtMs)) {
    if (now - parsed.createdAtMs >= leaseTimeoutMs) return { stale: true, retiredNonce: recordNonce };
  } else if (ageMs >= leaseTimeoutMs) {
    return { stale: true, retiredNonce: recordNonce };
  }
  if (typeof parsed.pid === 'number' && Number.isSafeInteger(parsed.pid) && parsed.pid > 0) {
    const alive = parsed.identity && parsed.identity.pid === parsed.pid && typeof parsed.identity.processInstanceId === 'string'
      ? await isRuntimeProcessIdentityAlive(parsed.identity)
      : processAlive(parsed.pid);
    if (!alive) return { stale: true, retiredNonce: recordNonce };
  }
  return { stale: false };
}

async function tryReclaimStaleWriterLock(lock: string, leaseTimeoutMs: number): Promise<boolean> {
  let observed: BigIntStats;
  try {
    observed = await fs.promises.lstat(lock, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    return false;
  }
  if (!observed.isFile() || observed.isSymbolicLink() || observed.nlink !== BigInt(1)) return false;
  const staleness = await isLockRecordStale(lock, observed, leaseTimeoutMs, Date.now());
  if (!staleness.stale) return false;
  const reclaimed = `${lock}.reclaim-${randomUUID()}`;
  try {
    await replaceFileWithRetry(lock, reclaimed, {
      label: 'private-approval-lock-reclaim',
      beforeAttempt: async () => {
        const latest = await fs.promises.lstat(lock, { bigint: true });
        if (!sameLockFile(observed, latest)) {
          throw Object.assign(new Error('Writer lock changed before reclaim.'), { code: 'EEXIST' });
        }
      },
    });
  } catch {
    return false;
  }
  if (staleness.retiredNonce) retiredNonces.delete(staleness.retiredNonce);
  await retryTransientFileOperation(() => fs.promises.unlink(reclaimed), {
    label: 'private-approval-lock-reclaim-unlink',
  }).catch(() => undefined);
  return true;
}

/** Cross-process writer lock with dead-owner and bounded-lease self-healing. */
export async function withPrivateApprovalLedgerLock<T>(
  filename: string,
  signal: AbortSignal,
  action: () => Promise<T>,
  options: { waitTimeoutMs?: number; leaseTimeoutMs?: number } = {},
): Promise<T> {
  await readPrivateApprovalAsync(filename, signal);
  const lock = `${filename}.writer-lock`;
  const waitTimeoutMs = options.waitTimeoutMs ?? PRIVATE_APPROVAL_LOCK_WAIT_MS;
  const leaseTimeoutMs = options.leaseTimeoutMs ?? PRIVATE_APPROVAL_LOCK_LEASE_MS;
  const identity = await getRuntimeProcessIdentity();
  const deadline = Date.now() + waitTimeoutMs;
  let handle: fs.promises.FileHandle;
  while (true) {
    if (signal.aborted || Date.now() >= deadline) throw new Error('Private approval writer unavailable.');
    try {
      handle = await fs.promises.open(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await tryReclaimStaleWriterLock(lock, leaseTimeoutMs)) continue;
      if (signal.aborted || Date.now() >= deadline) throw new Error('Private approval writer unavailable.');
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 25);
        timer.unref?.();
      });
    }
  }
  const nonce = randomUUID();
  let handleClosed = false;
  let expectedStat: BigIntStats | undefined;
  try {
    const initialStat = await handle.stat({ bigint: true });
    expectedStat = initialStat;
    const record: PrivateApprovalLockRecord = {
      schemaVersion: 1,
      nonce,
      pid: process.pid,
      createdAtMs: Date.now(),
      identity,
    };
    const payload = Buffer.from(JSON.stringify(record), 'utf8');
    await handle.writeFile(payload);
    await handle.sync();
    const heldAfter = await handle.stat({ bigint: true });
    await handle.close();
    handleClosed = true;
    const settled = await fs.promises.lstat(lock, { bigint: true });
    if (!initialStat.isFile() || !heldAfter.isFile() || !settled.isFile() || settled.isSymbolicLink()
        || heldAfter.nlink !== BigInt(1) || settled.nlink !== BigInt(1)
        || settled.dev !== heldAfter.dev || settled.ino !== heldAfter.ino
        || settled.size !== BigInt(payload.byteLength)) {
      throw new Error('Private writer lock identity changed.');
    }
    expectedStat = settled;
    await readPrivateApprovalAsync(lock, signal);
    if (signal.aborted) throw new Error('Private approval request retired.');
    return await action();
  } finally {
    try {
      if (!handleClosed) {
        await handle.close();
        handleClosed = true;
      }
    } finally {
      const named = await fs.promises.lstat(lock, { bigint: true }).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      });
      if (named) {
        if (!expectedStat || !named.isFile() || named.isSymbolicLink() || named.nlink !== BigInt(1)
            || named.dev !== expectedStat.dev || named.ino !== expectedStat.ino) {
          throw new Error('Private writer lock identity changed; cleanup refused.');
        }
        const ownedStat = expectedStat;
        try {
          await retryTransientFileOperation(async () => {
            const current = await fs.promises.lstat(lock, { bigint: true });
            if (!current.isFile() || current.isSymbolicLink() || current.nlink !== BigInt(1)
                || current.dev !== ownedStat.dev || current.ino !== ownedStat.ino) {
              throw new Error('Private writer lock identity changed; cleanup refused.');
            }
            await fs.promises.unlink(lock);
          }, {
            label: 'private-approval-lock-unlink',
          });
        } catch (unlinkError) {
          retiredNonces.add(nonce);
          throw unlinkError;
        }
      }
    }
  }
}
