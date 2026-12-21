import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * Owner-only checks on file permissions (#1942).
 *
 * FLUJO refuses a private file (a key, a lock, an owner record) when its group or other permission bits are set.
 * Some cloud storage cannot keep those bits: RunPod keeps a pod's `/workspace` on MooseFS, which shows every file as
 * 0666 and every folder as 0777 whatever FLUJO asks for, so a Fleet machine there refused its own files and never
 * finished starting. On such storage the bits say nothing about who can read a file.
 *
 * `learnDataFolderPermissions` runs once at startup. Only on a machine that Fleet made (a container whose only user
 * is FLUJO) and only when FLUJO just watched the data folder's file system drop the bits of a file it made with
 * 0600, that file system is remembered. `grantsOthers` then ignores group and other bits for files on it, and
 * nowhere else: on every other computer, and for every other file system of that machine, the checks are unchanged.
 */

type ModeStat = { mode: number | bigint; dev: number | bigint };

export interface DataFolderPermissions {
  keepsPermissions: boolean;
  /** Why the checks changed, or why they could not be looked at; for the log. */
  note?: string;
}

/** Fleet machine kinds that Fleet itself runs as a container of the FLUJO image, with FLUJO as the only user. */
const CONTAINER_KINDS = new Set(['docker', 'modal', 'runpod', 'fly']);
const PRIVATE_FILE = 0o600;
const GROUP_AND_OTHER = 0o077;
const STATE_KEY = Symbol.for('flujo.privateFileMode.v1');

interface PermissionState { devices: Set<bigint> }

function state(): PermissionState {
  const holder = globalThis as typeof globalThis & { [STATE_KEY]?: PermissionState };
  holder[STATE_KEY] ??= { devices: new Set() };
  return holder[STATE_KEY];
}

/**
 * True when `stat` gives the group or others any of the bits in `mask` (all of them by default) on a file system
 * that keeps permissions. Callers keep their own platform and owner checks; this only answers the bit question.
 */
export function grantsOthers(stat: ModeStat, mask: number = GROUP_AND_OTHER): boolean {
  if ((BigInt(stat.mode) & BigInt(mask & GROUP_AND_OTHER)) === BigInt(0)) return false;
  return !state().devices.has(BigInt(stat.dev));
}

async function nearestExistingDirectory(directory: string): Promise<string | null> {
  for (let current = path.resolve(directory); ; current = path.dirname(current)) {
    try {
      const stat = await fs.lstat(current);
      return stat.isDirectory() && !stat.isSymbolicLink() ? current : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(current) === current) return null;
    }
  }
}

/**
 * Make a file with 0600 in the data folder (or the nearest folder above it that exists), set 0600 again and read the
 * mode back. When the group and other bits stay set, the file system drops permissions; on a Fleet container machine
 * it is then remembered (see the module comment). Never throws: when the probe fails, the checks stay strict.
 */
export async function learnDataFolderPermissions(dataDir: string, options: {
  machineKind: string;
  platform?: NodeJS.Platform;
  uid?: number;
}): Promise<DataFolderPermissions> {
  const platform = options.platform ?? process.platform;
  const uid = options.uid ?? process.getuid?.();
  if (platform === 'win32' || uid === undefined || !CONTAINER_KINDS.has(options.machineKind)) return { keepsPermissions: true };
  const directory = await nearestExistingDirectory(dataDir);
  if (!directory) return { keepsPermissions: true };
  const probe = path.join(directory, `.flujo-permission-probe-${process.pid}-${randomBytes(6).toString('hex')}`);
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(probe, 'wx', PRIVATE_FILE);
    await handle.chmod(PRIVATE_FILE);
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(uid) || (stat.mode & BigInt(GROUP_AND_OTHER)) === BigInt(0)) {
      return { keepsPermissions: true };
    }
    state().devices.add(stat.dev);
    return {
      keepsPermissions: false,
      note: `The data folder ${directory} is on a file system that does not keep file permissions: a file made with 0600 `
        + `shows 0${(stat.mode & BigInt(0o777)).toString(8)}. This ${options.machineKind} machine runs FLUJO as its only user, so `
        + 'the owner-only checks accept the permissions this file system always shows, for files on it only.',
    };
  } catch (error) {
    return {
      keepsPermissions: true,
      note: `Could not check whether the data folder keeps file permissions, so the owner-only checks stay strict: ${(error as Error).message}`,
    };
  } finally {
    await handle?.close().catch(() => undefined);
    await fs.rm(probe, { force: true }).catch(() => undefined);
  }
}

/** For tests: forget what `learnDataFolderPermissions` found. */
export function forgetLearnedPermissionsForTests(): void {
  state().devices.clear();
}
