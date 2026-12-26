import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { forgetLockedFile } from './storage/lockedFiles';

const host = globalThis as typeof globalThis & { __flujoFilesOfAnswer?: AsyncLocalStorage<Set<string>>; __flujoAnswersOfFile?: Map<string, Set<Seen>> };
const filesOfAnswer = host.__flujoFilesOfAnswer ??= new AsyncLocalStorage<Set<string>>();
/** The last look at the files of an answer, and the lock it was made under. */
interface Seen { seen?: { under: unknown; isSame: Promise<boolean> } }
const answersOfFile = host.__flujoAnswersOfFile ??= new Map<string, Set<Seen>>();
/** A file that changed this recently may change again without its times telling: they move in steps of up to 16 ms. */
const TOO_YOUNG_MS = 50;

/** Everything that reads a stored file, or finds that it is not there, says so here before it looks. */
export function noteFileOfAnswer(file: string): void {
  filesOfAnswer.getStore()?.add(path.resolve(file));
}

/** Everything of this FLUJO that writes or removes a stored file, or a folder of them, says so here. */
export function noteFileChanged(changed: string): void {
  const target = path.resolve(changed);
  forgetLockedFile(target);
  for (const [file, answers] of answersOfFile) {
    if (file === target || file.startsWith(target + path.sep)) answers.forEach(answer => { answer.seen = undefined; });
  }
}

const look = (file: string): Promise<BigIntStats | undefined> => fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return undefined;
  throw error;
});
const nameOf = ({ dev, ino, mode, uid, gid }: BigIntStats) => [dev, ino, mode, uid, gid].join(':');
const markOfFile = (file?: BigIntStats) => file ? `${nameOf(file)}:${file.nlink}:${file.size}:${file.mtimeNs}:${file.ctimeNs}` : '-';

/**
 * What tells whether any of these files, or a folder they lie in, is another one by now, and whether one of them is too
 * young to tell. `undefined` when they cannot be looked at just now.
 */
async function marksOf(files: readonly string[]): Promise<{ marks: string; isYoung: boolean } | undefined> {
  const now = Date.now();
  const lookAtAll = (paths: readonly string[]) => Promise.all(paths.map(look));
  try {
    const [seen, folders] = await Promise.all([lookAtAll(files), lookAtAll([...new Set(files.map(file => path.dirname(file)))])]);
    return {
      marks: [...seen.map(markOfFile), ...folders.map(folder => folder ? nameOf(folder) : '-')].join('|'),
      isYoung: seen.some(file => file && Math.abs(now - Number(file.ctimeNs / BigInt(1_000_000))) <= TOO_YOUNG_MS),
    };
  } catch {
    return undefined;
  }
}

interface Known<Answer> extends Seen { answer: Answer; files: string[]; marks?: string }

/**
 * Answers that are read from several stored files and asked for again and again. An answer stands for as long as each file
 * it was read from is the very same one, so asking again costs one look at each of them instead of reading them all.
 */
export class UnchangedAnswers<Answer> {
  private readonly known = new Map<string, Known<Answer>>();

  /**
   * The answer of the last `read`, when nothing it was read from has changed. `lock` stands for a lock the caller holds
   * and everybody needs who changes these files: they are looked at once while it is held, and again only when this
   * FLUJO changed one of them.
   */
  async standing(key: string, lock?: unknown): Promise<{ answer: Answer } | undefined> {
    const known = this.known.get(key);
    if (!known?.marks) return undefined;
    if (lock === undefined || known.seen?.under !== lock) {
      known.seen = { under: lock, isSame: marksOf(known.files).then(now => now?.marks === known.marks) };
    }
    if (!await known.seen!.isSame) return undefined;
    known.files.forEach(noteFileOfAnswer);
    return known;
  }

  /** Reads the answer. `isWhole`: all files were the same before and after, so they belong together even without a lock. */
  async read(key: string, read: () => Promise<Answer>): Promise<{ answer: Answer; isWhole: boolean }> {
    const last = this.known.get(key);
    this.forget(key);
    const before = last && await marksOf(last.files);
    const files = new Set<string>();
    const answer = await filesOfAnswer.run(files, read);
    files.forEach(noteFileOfAnswer);
    const known: Known<Answer> = { answer, files: [...files] };
    if (last && before && files.size && !before.isYoung && known.files.every(file => last.files.includes(file))
      && (await marksOf(last.files))?.marks === before.marks) Object.assign(known, { files: last.files, marks: before.marks });
    this.keep(key, known);
    return { answer, isWhole: known.marks !== undefined };
  }

  /** The standing answer, or else a new one. */
  async ask(key: string, read: () => Promise<Answer>, lock?: unknown): Promise<Answer> {
    return (await this.standing(key, lock) ?? await this.read(key, read)).answer;
  }

  private keep(key: string, known: Known<Answer>): void {
    this.forget(key);
    this.known.set(key, known);
    for (const file of known.files) {
      const answers = answersOfFile.get(file) ?? new Set();
      answersOfFile.set(file, answers.add(known));
    }
  }

  private forget(key: string): void {
    const known = this.known.get(key);
    this.known.delete(key);
    for (const file of known?.files ?? []) {
      const answers = answersOfFile.get(file);
      answers?.delete(known!);
      if (!answers?.size) answersOfFile.delete(file);
    }
  }
}
