import { constants, createReadStream, promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { copyChangingFile } from '@/utils/copyChangingFile';
import { canonicalRealpath } from '@/utils/realpath';
import { isNotThere, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { noteFileOfAnswer } from '@/utils/unchangedAnswer';
import { PersonaRecoveryChangedError, PersonaRecoveryError } from './personaRecoveryError';
import { personaRecoveryBytes, type PersonaRecoveryFile } from './personaRecoveryZip';

const BLOCK = 1024 * 1024;
const FINGERPRINT = ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs', 'nlink'] as const;
const stampOf = (stats: Stats) => FINGERPRINT.map(field => stats[field]).join(':');

/** A file of this workspace, as it was when it was looked at. Reading it ends with an error when it is another one by then. */
export interface PersonaRecoverySource extends PersonaRecoveryFile {
  /** Another one when the content may have changed. */
  stamp: string;
  /** About how many bytes will be read. */
  weight: number;
  changedAt: number;
}

interface FileOptions {
  /** Nobody ever changes what the file holds: it gets longer, or another file takes its place. It may have more than one name. */
  grows?: boolean;
}

/**
 * Strict, read-only input collector. Registered writers are stopped by the
 * caller's capture boundary. These checks additionally reject links and changes
 * observed during capture; they do not claim to lock arbitrary external writers.
 */
export class PersonaRecoveryFileReader {
  private readonly files = new Map<string, Stats>();
  private readonly directories = new Map<string, { stats: Stats; names?: string }>();
  private readonly absent = new Set<string>();
  private readonly growing = new Set<string>();
  /** Files whose content is read later, and where it was copied to. */
  private readonly given = new Map<string, string | undefined>();
  readonly root: string;

  constructor(root: string, private readonly options: { signal?: AbortSignal } = {}) {
    this.root = path.resolve(root);
  }

  private resolve(relative: string): string {
    if (!relative || relative.includes('\\') || relative.split('/').some((part) => !part || part === '.' || part === '..'
      || /[\u0000-\u001f:<>"|?*]/.test(part))) throw new PersonaRecoveryError('Unsafe Persona recovery source path.');
    const result = path.resolve(this.root, ...relative.split('/'));
    if (!result.startsWith(`${this.root}${path.sep}`)) throw new PersonaRecoveryError('Recovery source escaped its workspace.');
    return result;
  }

  private async statOptional(target: string): Promise<Stats | undefined> {
    this.options.signal?.throwIfAborted();
    try { return await fs.lstat(target); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { this.absent.add(target); return undefined; }
      throw error;
    }
  }

  private async directory(target: string): Promise<boolean> {
    const relative = path.relative(this.root, target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new PersonaRecoveryError('Recovery directory escaped its workspace.');
    let current = this.root;
    for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
      if (part) current = path.join(current, part);
      const stats = await this.statOptional(current);
      if (!stats) return false;
      if (stats.isSymbolicLink() || !stats.isDirectory()) throw new PersonaRecoveryError('Recovery input contains a linked or non-directory path.');
      const prior = this.directories.get(current);
      if (prior && (prior.stats.dev !== stats.dev || prior.stats.ino !== stats.ino)) {
        throw new PersonaRecoveryChangedError('Recovery directory changed during capture.');
      }
      if (!prior) this.directories.set(current, { stats });
    }
    const canonicalRoot = await canonicalRealpath(this.root);
    const canonical = await canonicalRealpath(target);
    const canonicalRelative = path.relative(canonicalRoot, canonical);
    if (canonicalRelative.startsWith('..') || path.isAbsolute(canonicalRelative)) throw new PersonaRecoveryError('Recovery directory resolves outside its workspace.');
    return true;
  }

  private isUnchanged(target: string, found: Stats, now: Stats): boolean {
    if (!now.isFile()) return false;
    return this.growing.has(target) ? now.dev === found.dev && now.ino === found.ino && now.size >= found.size : stampOf(now) === stampOf(found);
  }

  private async find(relative: string, { grows = false }: FileOptions = {}): Promise<{ target: string; stats: Stats } | undefined> {
    const target = this.resolve(relative);
    noteFileOfAnswer(target);
    if (grows) this.growing.add(target);
    const known = this.files.get(target);
    const stats = known ?? (await this.directory(path.dirname(target)) ? await this.statOptional(target) : undefined);
    if (!stats) return undefined;
    if (!known && (stats.isSymbolicLink() || !stats.isFile() || (stats.nlink !== 1 && !grows))) {
      throw new PersonaRecoveryError(`Recovery input is not an unlinked regular file: ${relative}`);
    }
    this.files.set(target, stats);
    return { target, stats };
  }

  /** The file under the name it has in the archive, or nothing when it is not there. */
  async file(relative: string, name = relative, options: FileOptions = {}): Promise<PersonaRecoverySource | undefined> {
    const found = await this.find(relative, options);
    if (!found) return undefined;
    const { target, stats } = found;
    this.given.set(target, undefined);
    const stamp = options.grows ? [stats.dev, stats.ino, stats.size, stats.mtimeMs].join(':') : stampOf(stats);
    return { path: name, size: stats.size, weight: stats.size, changedAt: stats.mtimeMs, stamp, chunks: () => this.chunks(target, stats) };
  }

  async required(relative: string, name = relative, options: FileOptions = {}): Promise<PersonaRecoverySource> {
    const file = await this.file(relative, name, options);
    if (!file) throw new PersonaRecoveryError(`Persona recovery is missing ${relative}.`);
    return file;
  }

  async read(relative: string): Promise<Buffer | undefined> {
    const found = await this.find(relative);
    return found && personaRecoveryBytes({ path: relative, chunks: () => this.chunks(found.target, found.stats) });
  }

  /** All files of this look, each with what tells whether it changed. */
  stamps(): Map<string, string> {
    return new Map([...this.files].map(([target, stats]) => [target, stampOf(stats)]));
  }

  /** Copies what somebody has worked on since an earlier look, because it may change again before it is read. */
  async copyChanged(since: ReadonlyMap<string, string>, folder: string): Promise<void> {
    for (const [index, target] of [...this.given.keys()].entries()) {
      if (this.growing.has(target) || since.get(target) === stampOf(this.files.get(target)!)) continue;
      const copy = path.join(folder, String(index));
      await copyChangingFile(target, copy).catch(error => {
        throw isNotThere(error) ? new PersonaRecoveryChangedError('Recovery file disappeared during capture.') : error;
      });
      this.given.set(target, copy);
    }
  }

  private async *chunks(target: string, found: Stats): AsyncGenerator<Buffer> {
    const copy = this.given.get(target);
    if (copy) return yield* createReadStream(copy, { signal: this.options.signal, highWaterMark: BLOCK }) as AsyncIterable<Buffer>;
    const changed = (error?: unknown) => {
      if (error && !isNotThere(error)) throw error;
      return new PersonaRecoveryChangedError('Recovery file changed while being read.');
    };
    const handle = await retryTransientFileOperation(
      () => fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)),
      { label: 'persona-recovery-open', signal: this.options.signal },
    ).catch(error => { throw changed(error); });
    try {
      const opened = await handle.stat();
      if (!this.isUnchanged(target, found, opened)) throw changed();
      let offset = 0;
      while (offset < found.size) {
        this.options.signal?.throwIfAborted();
        const bytes = Buffer.allocUnsafe(Math.min(found.size - offset, BLOCK));
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
        if (!bytesRead) break;
        offset += bytesRead;
        yield bytes.subarray(0, bytesRead);
      }
      const now = await fs.lstat(target).catch(error => { throw changed(error); });
      if (offset !== found.size || ![await handle.stat(), now].every(stats => this.isUnchanged(target, opened, stats))) throw changed();
    } finally { await handle.close(); }
  }

  /** Return files only, while remembering even empty directory inventories. */
  async scan(relative: string): Promise<string[]> {
    const target = this.resolve(relative);
    if (!await this.directory(target)) return [];
    const result: string[] = [];
    const pending = [{ target, relative }];
    while (pending.length) {
      const current = pending.pop()!;
      if (!await this.directory(current.target)) throw new PersonaRecoveryChangedError('Recovery directory disappeared during capture.');
      const names = (await fs.readdir(current.target)).sort();
      const state = this.directories.get(current.target)!;
      if (state.names !== undefined && state.names !== JSON.stringify(names)) throw new PersonaRecoveryChangedError('Recovery directory changed during capture.');
      state.names = JSON.stringify(names);
      for (const name of names) {
        this.options.signal?.throwIfAborted();
        const childRelative = `${current.relative}/${name}`;
        const child = path.join(current.target, name);
        const stats = await fs.lstat(child);
        if (stats.isDirectory()) pending.push({ target: child, relative: childRelative });
        else if (stats.isFile() && stats.nlink === 1) { this.files.set(child, stats); result.push(childRelative); }
        else throw new PersonaRecoveryError(`Recovery input contains a ${stats.isSymbolicLink() ? 'symbolic link or junction' : 'hard link or non-regular file'}.`);
      }
    }
    return result.sort();
  }

  async verifyUnchanged(): Promise<void> {
    for (const [target, original] of this.files) {
      const current = await this.statOptional(target);
      if (!current || !this.isUnchanged(target, original, current)) throw new PersonaRecoveryChangedError('Recovery file changed during capture.');
    }
    for (const [target, original] of this.directories) {
      const current = await this.statOptional(target);
      if (!current?.isDirectory() || current.dev !== original.stats.dev || current.ino !== original.stats.ino) {
        throw new PersonaRecoveryChangedError('Recovery directory changed during capture.');
      }
      if (original.names !== undefined && JSON.stringify((await fs.readdir(target)).sort()) !== original.names) {
        throw new PersonaRecoveryChangedError('Recovery directory inventory changed during capture.');
      }
    }
    for (const target of [...this.absent]) {
      if (await this.statOptional(target)) throw new PersonaRecoveryChangedError('Recovery input appeared during capture.');
    }
  }
}
