import path from 'node:path';
import { promises as fs } from 'node:fs';
import { envRoots, isInside } from '@flujo-ai/mcp-shared';

export class FilesystemRootViolation extends Error {
  constructor(candidate: string) {
    super(`Path "${candidate}" is outside the configured filesystem roots.`);
    this.name = 'FilesystemRootViolation';
  }
}

/** Resolve existing parents too, so new files cannot follow an escaping junction. */
async function physicalDestination(candidate: string): Promise<string> {
  const missing: string[] = [];
  let current = path.resolve(candidate);
  let appeared: string | undefined;
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...missing.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A dangling link exists, but cannot be resolved. Do not treat it as a
      // missing directory and manufacture an apparently confined destination.
      // A directory that is there now was made by another call since the first look.
      try {
        if (!(await fs.lstat(current)).isSymbolicLink() && appeared !== current) {
          appeared = current;
          continue;
        }
      } catch (entryError) {
        if ((entryError as NodeJS.ErrnoException).code !== 'ENOENT') throw entryError;
        const parent = path.dirname(current);
        if (parent === current) throw error;
        missing.push(path.basename(current));
        current = parent;
        continue;
      }
      throw new FilesystemRootViolation(candidate);
    }
  }
}

const isThere = (place: string) => fs.access(place).then(() => true, () => false);

/** Windows and Mac open `.git` under other spellings too, such as `.GIT`, `.git.` or `.git::$INDEX_ALLOCATION`. */
const opensGit = (name: string) => name.replace(/\p{Cf}/gu, '').split(':')[0].replace(/[. ]+$/, '').toLowerCase() === '.git';

/** A folder Git keeps a repository in. It may have any name when a file `.git` elsewhere points to it. */
async function isRepository(folder: string): Promise<boolean> {
  return (await Promise.all(['HEAD', 'objects', 'refs'].map(part => isThere(path.join(folder, part))))).every(Boolean);
}

function withParents(place: string): string[] {
  const parent = path.dirname(place);
  return parent === place ? [place] : [place, ...withParents(parent)];
}

/** Git starts programs that are named in its own files, and FLUJO asks Git by itself which branch a project is on. */
export async function assertNotKeptByGit(candidate: string): Promise<void> {
  const places = [...new Set([...withParents(candidate), ...withParents(await physicalDestination(candidate))])];
  if (places.some(place => opensGit(path.basename(place))) || (await Promise.all(places.map(isRepository))).some(Boolean)) {
    throw new Error(`"${candidate}" is one of the files Git keeps for itself. Only people who may use this computer can change those.`);
  }
}

async function physicallyInside(roots: string[], candidate: string): Promise<boolean> {
  for (const root of roots) {
    if (isInside(await physicalDestination(root), candidate)) return true;
  }
  return false;
}

/**
 * Check logical roots and their physical destinations on every operation.
 * Keep the requested pathname: move/delete must still act on a link itself.
 * This is a pre-operation check, not atomic isolation from concurrent host
 * directory/link replacement. Do not cache the physical root or destination.
 */
export async function confineFilesystemPath(candidate: string, roots: string[]): Promise<string> {
  const resolved = path.resolve(candidate);
  const ceiling = envRoots('FLUJO_FS_ROOTS');
  if (!roots.some(root => isInside(root, resolved))
    || (ceiling && !ceiling.some(root => isInside(root, resolved)))) {
    throw new FilesystemRootViolation(resolved);
  }
  const physical = await physicalDestination(resolved);
  if (!await physicallyInside(roots, physical)
    || (ceiling && !await physicallyInside(ceiling, physical))) {
    throw new FilesystemRootViolation(resolved);
  }
  return resolved;
}
