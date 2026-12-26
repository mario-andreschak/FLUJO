import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';

const host = globalThis as typeof globalThis & { __flujoFilesOfAnswer?: AsyncLocalStorage<Set<string>>; __flujoAnswersOfFile?: Map<string, Set<Seen>> };
const filesOfAnswer = host.__flujoFilesOfAnswer ??= new AsyncLocalStorage<Set<string>>();
/** What an answer was last seen to stand under. */
interface Seen { seenUnder?: unknown }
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
  for (const [file, answers] of answersOfFile) {
    if (file === target || file.startsWith(target + path.sep)) answers.forEach(answer => { answer.seenUnder = undefined; });
  }
}

const look = (file: string): Promise<BigIntStats | undefined> => fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return undefined;
  throw error;
});
const nameOf = ({ dev, ino, mode, uid, gid }: BigIntStats) => [dev, ino, mode, uid, gid].join(':');
const markOfFile = (file?: BigIntStats) => file ? `${nameOf(file)}:${file.nlink}:${file.size}:${file.mtimeNs}:${file.ctimeNs}` : '-';

/** What tells whether any of these files is another one by now, and when the youngest of them changed. */
async function marksOfFiles(files: readonly string[]): Promise<{ marks: string; changedAt: number }> {
  const seen = await Promise.all(files.map(look));
  return {
    marks: seen.map(markOfFile).join('|'),
    changedAt: Math.max(0, ...seen.map(file => file ? Number(file.ctimeNs / BigInt(1_000_000)) : 0)),
  };
}

/** The same for the folders they lie in. */
async function marksOfFolders(files: readonly string[]): Promise<string> {
  const folders = await Promise.all([...new Set(files.map(file => path.dirname(file)))].map(look));
  return folders.map(folder => folder ? nameOf(folder) : '-').join('|');
}

interface Known<Answer> extends Seen { answer: Answer; files: string[]; marks?: { files: string; folders: string } }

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
    if (lock === undefined || known.seenUnder !== lock) {
      known.seenUnder = lock;
      const [files, folders] = await Promise.all([marksOfFiles(known.files), marksOfFolders(known.files)]);
      if (files.marks !== known.marks.files || folders !== known.marks.folders) return undefined;
    }
    known.files.forEach(noteFileOfAnswer);
    return known;
  }

  /** Reads the answer. `isWhole`: all files were the same before and after, so they belong together even without a lock. */
  async read(key: string, read: () => Promise<Answer>): Promise<{ answer: Answer; isWhole: boolean }> {
    const last = this.known.get(key);
    this.forget(key);
    const startedAt = Date.now();
    const before = last && await Promise.all([marksOfFiles(last.files), marksOfFolders(last.files)]);
    const files = new Set<string>();
    const answer = await filesOfAnswer.run(files, read);
    files.forEach(noteFileOfAnswer);
    const known: Known<Answer> = { answer, files: [...files] };
    if (last && before && files.size && before[0].changedAt < startedAt - TOO_YOUNG_MS && known.files.every(file => last.files.includes(file))) {
      const after = await Promise.all([marksOfFiles(last.files), marksOfFolders(last.files)]);
      if (after[0].marks === before[0].marks && after[1] === before[1]) {
        Object.assign(known, { files: last.files, marks: { files: after[0].marks, folders: after[1] } });
      }
    }
    this.keep(key, known);
    return { answer, isWhole: known.marks !== undefined };
  }

  /** The standing answer, or else a new one. */
  async ask(key: string, read: () => Promise<Answer>): Promise<Answer> {
    return (await this.standing(key) ?? await this.read(key, read)).answer;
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
