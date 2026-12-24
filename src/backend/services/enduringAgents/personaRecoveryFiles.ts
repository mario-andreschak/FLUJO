import { constants, promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { canonicalRealpath } from '@/utils/realpath';
import { isNotThere, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { PersonaRecoveryChangedError, PersonaRecoveryError } from './personaRecoveryError';
import { personaRecoveryBytes, type PersonaRecoveryFile } from './personaRecoveryZip';

const BLOCK = 1024 * 1024;
const FINGERPRINT = ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs', 'nlink'] as const;
const stampOf = (stats: Stats) => FINGERPRINT.map(field => stats[field]).join(':');
const same = (a: Stats, b: Stats) => stampOf(a) === stampOf(b);

/** A file of this workspace, as it was when it was looked at. Reading it ends with an error when it is another one by then. */
export interface PersonaRecoverySource extends PersonaRecoveryFile {
  /** Another one when the content may have changed. */
  stamp: string;
  /** About how many bytes will be read. */
  weight: number;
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

  /** The file under the name it has in the archive, or nothing when it is not there. */
  async file(relative: string, name = relative): Promise<PersonaRecoverySource | undefined> {
    const target = this.resolve(relative);
    let stats = this.files.get(target);
    if (!stats) {
      stats = await this.directory(path.dirname(target)) ? await this.statOptional(target) : undefined;
      if (!stats) return undefined;
      if (stats.isSymbolicLink() || !stats.isFile() || stats.nlink !== 1) throw new PersonaRecoveryError(`Recovery input is not an unlinked regular file: ${relative}`);
      this.files.set(target, stats);
    }
    const found = stats;
    return { path: name, size: found.size, weight: found.size, stamp: stampOf(found), chunks: () => this.chunks(target, found) };
  }

  async required(relative: string, name = relative): Promise<PersonaRecoverySource> {
    const file = await this.file(relative, name);
    if (!file) throw new PersonaRecoveryError(`Persona recovery is missing ${relative}.`);
    return file;
  }

  async read(relative: string): Promise<Buffer | undefined> {
    const file = await this.file(relative);
    return file && personaRecoveryBytes(file);
  }

  private async *chunks(target: string, found: Stats): AsyncGenerator<Buffer> {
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
      if (!opened.isFile() || !same(found, opened)) throw changed();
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
      if (offset !== found.size || !same(opened, await handle.stat()) || !same(opened, now)) throw changed();
    } finally { await handle.close(); }
  }

  /**
   * Return files only, while remembering even empty directory inventories. Whatever is no ordinary file ends the
   * search, unless the caller takes note of it and goes on without it; that caller also takes files with several names.
   */
  async scan(relative: string, leaveOut?: (relative: string) => void): Promise<string[]> {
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
        else if (stats.isFile() && (stats.nlink === 1 || leaveOut)) { this.files.set(child, stats); result.push(childRelative); }
        else if (leaveOut) leaveOut(childRelative);
        else throw new PersonaRecoveryError(`Recovery input contains a ${stats.isSymbolicLink() ? 'symbolic link or junction' : 'hard link or non-regular file'}.`);
      }
    }
    return result.sort();
  }

  async verifyUnchanged(): Promise<void> {
    for (const [target, original] of this.files) {
      const current = await this.statOptional(target);
      if (!current?.isFile() || !same(original, current)) throw new PersonaRecoveryChangedError('Recovery file changed during capture.');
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
