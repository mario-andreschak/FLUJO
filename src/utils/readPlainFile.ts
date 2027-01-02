import { constants, promises as fs, type BigIntStats } from 'node:fs';
import { constants as bufferConstants } from 'node:buffer';
import { isNotThere, retryTransientFileOperation } from './transientFileRetry';
import { grantsOthers } from './privateFileMode';

type IdentityField = 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs' | 'mode' | 'uid' | 'gid' | 'nlink';
type AdmissionDetail = 'not-plain-file' | 'hard-linked' | 'permissions'
  | `descriptor-path:${IdentityField}` | `expected:${IdentityField}`;

export class PlainFileReadError extends Error {
  constructor(readonly code: 'UNSAFE_FILE' | 'FILE_CHANGED' | 'SIZE_LIMIT', readonly detail?: AdmissionDetail) {
    super(code === 'SIZE_LIMIT' ? 'File exceeds the size limit.' : 'File is unsafe or changed while being read.');
    this.name = 'PlainFileReadError';
  }
}

function identityDetail(first: BigIntStats, second: BigIntStats): IdentityField | undefined {
  for (const field of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'gid', 'nlink'] as const) {
    if (first[field] !== second[field]) return field;
  }
  return undefined;
}

export function sameFile(first: BigIntStats, second: BigIntStats): boolean {
  return first.dev === second.dev && first.ino === second.ino
    && first.size === second.size && first.mtimeNs === second.mtimeNs
    && first.ctimeNs === second.ctimeNs && first.mode === second.mode
    && first.uid === second.uid && first.gid === second.gid
    && first.nlink === second.nlink;
}

/** Up to about nine seconds: the disk of a busy computer can take that long to finish the change of a name. */
const nextLookMs = (looks: number) => looks <= 100 ? Math.min(5 * looks, 100) : undefined;

/**
 * What a name stands for. While a file is replaced, Linux shows the old one for a moment with no name left (no links),
 * and it can be opened too. That is no unsafe file: the new one is there right after.
 */
export function lookAtNamedFile(file: string): Promise<BigIntStats> {
  return retryTransientFileOperation(async () => {
    const stats = await fs.lstat(file, { bigint: true });
    if (stats.isFile() && stats.nlink === BigInt(0)) throw new PlainFileReadError('FILE_CHANGED');
    return stats;
  }, { label: 'file-being-replaced', delaysMs: nextLookMs, isTransient: (error) => error instanceof PlainFileReadError });
}

interface PlainFileReadOptions {
  expected?: BigIntStats;
  maxBytes?: number;
  ownerOnly?: boolean;
  signal?: AbortSignal;
  verifyPath?: () => Promise<void>;
  /** Await each borrowed chunk; capture must remain unpublished until final identity checks pass. */
  consume?: (chunk: Buffer) => Promise<void>;
}

/** A file that is saved again and again: when a save replaces it during the read, the new one is read. */
export async function readNewestPlainFile(file: string, options: Omit<PlainFileReadOptions, 'consume'> & { expected: BigIntStats }):
Promise<{ bytes: Buffer; stats: BigIntStats }> {
  for (let stats = options.expected; ;) {
    try {
      return { bytes: await readPlainFile(file, { ...options, expected: stats }), stats };
    } catch (error) {
      if (!(error instanceof PlainFileReadError) && !isNotThere(error)) throw error;
      const now = await lookAtNamedFile(file);
      if (sameFile(now, stats)) throw error;
      stats = now;
    }
  }
}

/**
 * Read only from the descriptor whose identity and permissions were admitted.
 * Path checks are repeated after open (including on Windows without NOFOLLOW).
 * Growth cannot increase the allocation beyond the admitted size plus one byte.
 * Parent containment remains the caller's responsibility; this is no OS sandbox.
 */
export async function readPlainFile(file: string, options: PlainFileReadOptions = {}): Promise<Buffer> {
  options.signal?.throwIfAborted();
  // Antivirus or the indexer can hold the file for a moment; nothing is read before the open succeeds.
  const handle = await retryTransientFileOperation(() => fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)),
    { label: 'plain-file-open', signal: options.signal });
  try {
    const opening = await Promise.allSettled([
      handle.stat({ bigint: true }), fs.lstat(file, { bigint: true }),
    ]);
    if (opening[0].status === 'rejected') throw opening[0].reason;
    if (opening[1].status === 'rejected') throw opening[1].reason;
    const opened = opening[0].value;
    const named = opening[1].value;
    if (!opened.isFile() || !named.isFile() || named.isSymbolicLink() || opened.nlink !== BigInt(1)
        || !sameFile(opened, named) || (options.expected && !sameFile(options.expected, opened))
        || (options.ownerOnly && process.platform !== 'win32' && grantsOthers(opened))) {
      // Only an allowlisted predicate is exposed; no pathname, identity value,
      // owner record or credential is included in the diagnostic.
      const namedDifference = identityDetail(opened, named);
      const expectedDifference = options.expected && identityDetail(options.expected, opened);
      const detail: AdmissionDetail = !opened.isFile() || !named.isFile() || named.isSymbolicLink() ? 'not-plain-file'
        : opened.nlink !== BigInt(1) ? 'hard-linked'
        : namedDifference ? `descriptor-path:${namedDifference}`
        : expectedDifference ? `expected:${expectedDifference}` : 'permissions';
      throw new PlainFileReadError('UNSAFE_FILE', detail);
    }
    const maxBytes = Math.min(options.maxBytes ?? bufferConstants.MAX_LENGTH - 1, bufferConstants.MAX_LENGTH - 1);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || opened.size < BigInt(0) || opened.size > BigInt(maxBytes)) {
      throw new PlainFileReadError('SIZE_LIMIT');
    }
    await options.verifyPath?.();
    // Conversion is only for a size already bounded below Buffer.MAX_LENGTH;
    // filesystem identity and nanosecond timestamps never pass through Number.
    const admittedLength = Number(opened.size) + 1;
    const bytes = Buffer.alloc(options.consume ? Math.min(64 * 1024, admittedLength) : admittedLength);
    let offset = 0;
    while (offset < admittedLength) {
      options.signal?.throwIfAborted();
      const targetOffset = options.consume ? 0 : offset;
      const { bytesRead } = await handle.read(bytes, targetOffset,
        Math.min(admittedLength - offset, options.consume ? bytes.length : 1024 * 1024), offset);
      if (bytesRead === 0) break;
      if (options.consume) await options.consume(bytes.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (BigInt(offset) !== opened.size) throw new PlainFileReadError('FILE_CHANGED');
    const final = await Promise.allSettled([
      handle.stat({ bigint: true }), fs.lstat(file, { bigint: true }),
    ]);
    if (final[0].status === 'rejected') throw final[0].reason;
    if (!sameFile(opened, final[0].value)) throw new PlainFileReadError('FILE_CHANGED');
    if (final[1].status === 'rejected') throw final[1].reason;
    const finalNamed = final[1].value;
    if (finalNamed.isSymbolicLink() || !sameFile(opened, finalNamed)) throw new PlainFileReadError('FILE_CHANGED');
    await options.verifyPath?.();
    options.signal?.throwIfAborted();
    return options.consume ? Buffer.alloc(0) : bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
