import { PersonaRecoveryError, PersonaRecoverySourceChangedError } from './personaRecoveryError';
import { constants, promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isPortableName, PERSONA_RECOVERY_ZIP_LIMITS, personaRecoveryFileByteLimit } from './personaRecoveryZip';
import { canonicalRealpath } from '../../../utils/realpath';

type Fingerprint = Pick<Stats, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs' | 'nlink'>;
const same = (a: Fingerprint, b: Fingerprint) => a.dev === b.dev && a.ino === b.ino
  && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.nlink === b.nlink;

const SETTLING_READS = 3;

/**
 * Strict, read-only input collector. Registered writers are stopped by the
 * caller's capture boundary. These checks additionally reject links and changes
 * observed during capture; they do not claim to lock arbitrary external writers.
 *
 * With `othersWrite`, files are taken as they are while other programs go on
 * writing. What cannot be taken is named in `leftOut`.
 *
 * With `before`, a file that did not change since that reader took it is not
 * read again.
 */
export class PersonaRecoveryFileReader {
  private readonly files = new Map<string, { stats: Stats; bytes: Buffer }>();
  private readonly directories = new Map<string, { stats: Stats; names?: string[] }>();
  private readonly absent = new Set<string>();
  private bytes = 0;
  readonly leftOut: string[] = [];
  readonly root: string;

  constructor(root: string, private readonly options: {
    signal?: AbortSignal; othersWrite?: boolean; before?: PersonaRecoveryFileReader; fileBytes?: number; totalBytes?: number; entries?: number;
  } = {}) {
    this.root = path.resolve(root);
    for (const [key, value, maximum] of [
      ['fileBytes', options.fileBytes ?? PERSONA_RECOVERY_ZIP_LIMITS.fileBytes, PERSONA_RECOVERY_ZIP_LIMITS.fileBytes],
      ['totalBytes', options.totalBytes ?? PERSONA_RECOVERY_ZIP_LIMITS.totalBytes, PERSONA_RECOVERY_ZIP_LIMITS.totalBytes],
      ['entries', options.entries ?? PERSONA_RECOVERY_ZIP_LIMITS.members, PERSONA_RECOVERY_ZIP_LIMITS.members],
    ] as const) {
      if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) throw new PersonaRecoveryError(`Invalid recovery ${key} limit.`);
    }
  }

  private check(): void {
    this.options.signal?.throwIfAborted();
    if (this.files.size + this.directories.size + this.absent.size > (this.options.entries ?? PERSONA_RECOVERY_ZIP_LIMITS.members)) {
      throw new PersonaRecoveryError('Persona recovery capture exceeds the entry limit.');
    }
  }

  private resolve(relative: string): string {
    if (!relative.split('/').every(isPortableName)) throw new PersonaRecoveryError('Unsafe Persona recovery source path.');
    const result = path.resolve(this.root, ...relative.split('/'));
    if (!result.startsWith(`${this.root}${path.sep}`)) throw new PersonaRecoveryError('Recovery source escaped its workspace.');
    return result;
  }

  private async statOptional(target: string): Promise<Stats | undefined> {
    try { return await fs.lstat(target); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { this.absent.add(target); return undefined; }
      throw error;
    }
  }

  private async directory(target: string): Promise<boolean> {
    this.check();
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
        throw new PersonaRecoverySourceChangedError('Recovery directory changed during capture.');
      }
      if (!prior) this.directories.set(current, { stats });
    }
    const canonicalRoot = await canonicalRealpath(this.root);
    const canonical = await canonicalRealpath(target);
    const canonicalRelative = path.relative(canonicalRoot, canonical);
    if (canonicalRelative.startsWith('..') || path.isAbsolute(canonicalRelative)) throw new PersonaRecoveryError('Recovery directory resolves outside its workspace.');
    return true;
  }

  async read(relative: string, required = false): Promise<Buffer | undefined> {
    this.check();
    const target = this.resolve(relative);
    const cached = this.files.get(target);
    if (cached) return cached.bytes;
    const parentExists = await this.directory(path.dirname(target));
    const stats = parentExists ? await this.statOptional(target) : undefined;
    if (!stats) {
      if (required) throw new PersonaRecoveryError(`Persona recovery is missing ${relative}.`);
      return undefined;
    }
    if (stats.isSymbolicLink() || !stats.isFile() || (stats.nlink !== 1 && !this.options.othersWrite)) throw new PersonaRecoveryError(`Recovery input is not an unlinked regular file: ${relative}`);
    const fileLimit = this.options.fileBytes ?? personaRecoveryFileByteLimit(
      relative === 'db/persona-recovery/source.zip' ? 'evidence/recovery-source.zip' : relative.replace(/^db\//, ''));
    if (stats.size > fileLimit
      || this.bytes + stats.size > (this.options.totalBytes ?? PERSONA_RECOVERY_ZIP_LIMITS.totalBytes)) {
      throw new PersonaRecoveryError('Persona recovery capture exceeds the byte limit.');
    }
    const known = this.options.before?.files.get(target);
    if (known && same(known.stats, stats)) {
      this.bytes += known.bytes.length;
      this.files.set(target, known);
      return known.bytes;
    }
    const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const opened = await handle.stat();
      const { othersWrite } = this.options;
      if (!opened.isFile() || (!othersWrite && !same(stats, opened))) throw new PersonaRecoverySourceChangedError('Recovery file changed before it could be read.');
      const bytes = Buffer.alloc(stats.size);
      let offset = 0;
      while (offset < bytes.length) {
        this.check();
        const { bytesRead } = await handle.read(bytes, offset, Math.min(bytes.length - offset, 1024 * 1024), offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (!othersWrite && (offset !== bytes.length || !same(opened, await handle.stat()) || !same(opened, await fs.lstat(target)))) {
        throw new PersonaRecoverySourceChangedError('Recovery file changed while being read.');
      }
      const content = bytes.subarray(0, offset);
      this.bytes += content.length;
      this.files.set(target, { stats: opened, bytes: content });
      this.check();
      return content;
    } finally { await handle.close(); }
  }

  /** One file of a folder other programs go on writing in: again until it held still, or as it is if it never does. */
  async readWhileOthersWrite(relative: string): Promise<Buffer | undefined> {
    const target = this.resolve(relative);
    try {
      for (let tries = 1;; tries++) {
        const bytes = await this.read(relative);
        const taken = this.files.get(target);
        if (!bytes || !taken || tries === SETTLING_READS || same(taken.stats, await fs.lstat(target))) return bytes;
        this.files.delete(target);
        this.bytes -= bytes.length;
        await delay(tries * 100, undefined, { signal: this.options.signal });
      }
    } catch (error) {
      this.options.signal?.throwIfAborted();
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT') return undefined;
      if (!code) throw error;
      this.leftOut.push(relative);
      return undefined;
    }
  }

  /** Return files only, while remembering even empty directory inventories. */
  async scan(relative: string): Promise<string[]> {
    const target = this.resolve(relative);
    if (!await this.directory(target)) return [];
    const result: string[] = [];
    const pending = [{ target, relative, depth: 0 }];
    while (pending.length) {
      this.check();
      const current = pending.pop()!;
      if (current.depth > 32) throw new PersonaRecoveryError('Recovery directory nesting exceeds the limit.');
      if (!await this.directory(current.target)) throw new PersonaRecoverySourceChangedError('Recovery directory disappeared during capture.');
      const names = (await fs.readdir(current.target)).sort();
      const state = this.directories.get(current.target)!;
      if (state.names && JSON.stringify(state.names) !== JSON.stringify(names)) throw new PersonaRecoverySourceChangedError('Recovery directory changed during capture.');
      state.names = names;
      for (const name of names) {
        const childRelative = `${current.relative}/${name}`;
        if (this.options.othersWrite) {
          const child = path.join(current.target, name);
          const stats = await this.statOptional(child);
          if (!stats) continue;
          const tooLarge = stats.size > (this.options.fileBytes ?? PERSONA_RECOVERY_ZIP_LIMITS.fileBytes);
          if (!isPortableName(name) || !(stats.isDirectory() || (stats.isFile() && !tooLarge))) {
            this.leftOut.push(childRelative);
            continue;
          }
        }
        const child = this.resolve(childRelative);
        const stats = await this.statOptional(child);
        if (!stats) throw new PersonaRecoverySourceChangedError('Recovery directory changed during capture.');
        if (stats.isSymbolicLink()) throw new PersonaRecoveryError('Recovery input contains a symbolic link or junction.');
        if (stats.isDirectory()) pending.push({ target: child, relative: childRelative, depth: current.depth + 1 });
        else if (stats.isFile() && (stats.nlink === 1 || this.options.othersWrite)) result.push(childRelative);
        else throw new PersonaRecoveryError('Recovery input contains a hard link or non-regular file.');
        if (result.length + pending.length > (this.options.entries ?? PERSONA_RECOVERY_ZIP_LIMITS.members)) {
          throw new PersonaRecoveryError('Persona recovery capture exceeds the entry limit.');
        }
      }
    }
    return result.sort();
  }

  async verifyUnchanged(): Promise<void> {
    for (const [target, original] of this.files) {
      this.check();
      const current = await fs.lstat(target);
      if (!current.isFile() || current.isSymbolicLink() || !same(original.stats, current)) throw new PersonaRecoverySourceChangedError('Recovery file changed during capture.');
    }
    for (const [target, original] of this.directories) {
      this.check();
      const current = await fs.lstat(target);
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== original.stats.dev || current.ino !== original.stats.ino) {
        throw new PersonaRecoverySourceChangedError('Recovery directory changed during capture.');
      }
      if (original.names && JSON.stringify((await fs.readdir(target)).sort()) !== JSON.stringify(original.names)) {
        throw new PersonaRecoverySourceChangedError('Recovery directory inventory changed during capture.');
      }
    }
    for (const target of this.absent) {
      this.check();
      if (await this.statOptional(target)) throw new PersonaRecoverySourceChangedError('Recovery input appeared during capture.');
    }
  }
}
