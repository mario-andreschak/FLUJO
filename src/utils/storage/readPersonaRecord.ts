import { promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { lookAtNamedFile, PlainFileReadError, readPlainFile } from '../readPlainFile';
import { canonicalRealpath } from '../realpath';
import { SharedFreshChecks } from '../sharedFreshCheck';
import { noteFileOfAnswer } from '../unchangedAnswer';

type Parent = { filename: string; stats: BigIntStats; canonical: string };
export type PersonaRecordText = { content: string; mtimeMs: number; sizeBytes: number };
/** A record that is replaced again and again is whole each time, so it is read again for this long before anybody hears of it. */
const READ_AGAIN_MS = 10_000;
/** Records of one folder that are read at once share each look at the folders above them. */
const admissions = new SharedFreshChecks<Parent[] | null>();
const looks = new SharedFreshChecks<PromiseSettledResult<BigIntStats | string>[]>();

function contained(root: string, filename: string) {
  const relative = path.relative(root, filename);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Persona record path escapes its storage root.');
  }
  return relative;
}
function regular(stats: BigIntStats) {
  return stats.isFile() && !stats.isSymbolicLink() && stats.nlink === BigInt(1);
}
function replacement(previous: BigIntStats, fresh: BigIntStats) {
  return regular(previous) && regular(fresh) && previous.ino !== fresh.ino
    && previous.dev === fresh.dev && previous.uid === fresh.uid && previous.gid === fresh.gid
    && previous.mode === fresh.mode;
}
async function statOrNull(filename: string) {
  try { return await lookAtNamedFile(filename); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
function parentsFor(root: string, filename: string): Promise<Parent[] | null> {
  return admissions.run(JSON.stringify([root, path.dirname(filename)]), () => admitParents(root, filename));
}
async function admitParents(root: string, filename: string): Promise<Parent[] | null> {
  const directories = [root];
  const relative = contained(root, filename);
  const segments = relative.split(path.sep).slice(0, -1);
  for (const segment of segments) directories.push(path.join(directories[directories.length - 1], segment));
  const parents: Parent[] = [];
  for (const directory of directories) {
    // Keep admission parent-by-parent. Only the two observations of this
    // same named parent overlap, and both drain before admitting its child.
    const [statsResult, canonicalResult] = await Promise.allSettled([
      statOrNull(directory), canonicalRealpath(directory),
    ]);
    if (statsResult.status === 'rejected') throw statsResult.reason;
    const stats = statsResult.value;
    if (!stats) return null;
    if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error('Persona record parent is not a link-free directory.');
    if (canonicalResult.status === 'rejected') throw canonicalResult.reason;
    const canonical = canonicalResult.value;
    if (parents.length) contained(parents[0].canonical, canonical);
    parents.push({ filename: directory, stats, canonical });
  }
  return parents;
}
async function verifyParents(parents: Parent[]) {
  // All paths belong to the already-admitted chain. Sample its independent
  // metadata together, then retain root-first refusal and every identity check.
  const observations = await looks.run(JSON.stringify([parents[0].filename, parents[parents.length - 1].filename]),
    () => Promise.allSettled(parents.flatMap(parent => [
      fs.lstat(parent.filename, { bigint: true }),
      canonicalRealpath(parent.filename),
    ])));
  for (const [index, parent] of parents.entries()) {
    const currentResult = observations[index * 2] as PromiseSettledResult<BigIntStats>;
    const canonicalResult = observations[index * 2 + 1] as PromiseSettledResult<string>;
    // Drain every read even on refusal; no metadata promise survives unlock.
    if (currentResult.status === 'rejected') throw currentResult.reason;
    const current = currentResult.value;
    if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== parent.stats.dev
        || current.ino !== parent.stats.ino || current.mode !== parent.stats.mode
        || current.uid !== parent.stats.uid || current.gid !== parent.stats.gid) {
      throw new Error('Persona record parent changed during its read.');
    }
    if (canonicalResult.status === 'rejected') throw canonicalResult.reason;
    if (canonicalResult.value !== parent.canonical) throw new Error('Persona record parent changed during its read.');
  }
}

/**
 * Point reads may overlap a legitimate atomic Persona record publication.
 * Retry only a different, fully revalidated inode in the same admitted parents;
 * the strict descriptor reader's unsafe/snapshot checks remain unchanged.
 */
async function readRecord(file: string, checkParents: () => Promise<void>): Promise<PersonaRecordText | null> {
  let expected = await statOrNull(file);
  if (!expected) return null;
  if (!regular(expected)) throw new PlainFileReadError('UNSAFE_FILE');
  for (const until = performance.now() + READ_AGAIN_MS; ;) {
    await checkParents();
    try {
      const content = (await readPlainFile(file, { expected, verifyPath: checkParents })).toString('utf8');
      return { content, mtimeMs: Number(expected.mtimeNs) / 1_000_000, sizeBytes: Number(expected.size) };
    } catch (error) {
      if (!(error instanceof PlainFileReadError) || error.code === 'SIZE_LIMIT' || performance.now() >= until) throw error;
      await checkParents();
      const fresh = await statOrNull(file);
      // In-place edits, deletion, links, owner/mode/device changes and unknown
      // identities are not an atomic-publication availability retry.
      if (!fresh || !replacement(expected, fresh)) throw error;
      expected = fresh;
    }
  }
}

export async function readPersonaRecordText(filename: string, storageRoot: string): Promise<PersonaRecordText | null> {
  const root = path.resolve(storageRoot);
  const file = path.resolve(filename);
  contained(root, file);
  noteFileOfAnswer(file);
  const parents = await parentsFor(root, file);
  return parents && readRecord(file, () => verifyParents(parents));
}

export interface PersonaRecordFolder {
  /** `null` when there is no such file. */
  read(name: string): Promise<PersonaRecordText | null>;
  /** Nothing that was read counts before this has settled. */
  verify(): Promise<void>;
}

/** For many records of one folder: the folders above them are looked at before the first and after the last one, not for each. */
export async function openPersonaRecordFolder(folder: string, storageRoot: string): Promise<PersonaRecordFolder | null> {
  const root = path.resolve(storageRoot);
  const fileOf = (name: string) => path.join(path.resolve(folder), name);
  const parents = await parentsFor(root, fileOf('record.json'));
  return parents && {
    read: (name) => {
      noteFileOfAnswer(fileOf(name));
      return readRecord(fileOf(name), async () => undefined);
    },
    verify: () => verifyParents(parents),
  };
}
