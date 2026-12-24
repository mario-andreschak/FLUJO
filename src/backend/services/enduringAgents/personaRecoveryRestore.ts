import { PersonaRecoveryError } from './personaRecoveryError';
import { constants, promises as fs, type Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import {
  getWorkspaceDir, getWorkspacesDir, runWithWorkspace, withWorkspaceNamespaceMutation, WORKSPACE_SUBTREES,
} from '@/utils/workspace';
import { atomicWriteWithoutLinks } from '@/backend/services/workspace/backupRestoreFs';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { addPersonaRecovery, personasStillThere } from './personaRecoveryMerge';
import {
  getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive, type RuntimeProcessIdentity,
} from './runtimeLock';
import { planPersonaRecoveryRestore } from './personaRecoveryPlan';
import type { PersonaRecoveryRestorePreview } from '@/shared/types/personaRecovery';

const log = createLogger('backend/services/enduringAgents/personaRecoveryRestore');

const STAGING_PREFIX = '.persona-restore-';
/** Names the process that fills a staging folder; removed just before the folder is published. */
const STAGING_OWNER_FILE = '.owner.json';

async function readStagingOwner(staging: string): Promise<RuntimeProcessIdentity | undefined> {
  try {
    const owner = JSON.parse(await fs.readFile(path.join(staging, STAGING_OWNER_FILE), 'utf8')) as RuntimeProcessIdentity | null;
    return Number.isSafeInteger(owner?.pid) && typeof owner?.processInstanceId === 'string' ? owner : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Remove staging folders whose recovery was killed. A folder that names no
 * owner goes once the computer was restarted after its last change; until then
 * a running recovery could still own it.
 */
export async function removeAbandonedPersonaRecoveries(): Promise<void> {
  const root = path.resolve(getWorkspacesDir());
  const names = await fs.readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const name of names.filter(entry => entry.startsWith(STAGING_PREFIX))) {
    const staging = path.join(root, name);
    try {
      const stats = await requireDirectory(staging);
      const owner = await readStagingOwner(staging);
      const abandoned = owner
        ? !await isRuntimeProcessIdentityAlive(owner)
        : stats.mtimeMs < Date.now() - os.uptime() * 1000;
      if (!abandoned) continue;
      await fs.rm(staging, { recursive: true, force: true, maxRetries: 3 });
      log.info('Removed the unfinished copy of a Persona recovery that was stopped.');
    } catch (error) {
      log.warn('An unfinished Persona recovery folder could not be removed; the next sweep tries again.', error);
    }
  }
}

export type PersonaRecoveryRestoreCheckpoint = 'validated' | 'file_written' | 'staged' | 'before_publish' | 'published';
export interface PersonaRecoveryRestoreResult {
  workspace: string;
  /** Personas that were still there, by name. They stayed as they were. */
  kept: string[];
}

async function requireDirectory(directory: string): Promise<Stats> {
  const stats = await fs.lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new PersonaRecoveryError('Persona recovery publication requires real directories.');
  return stats;
}

/** The workspace a name means: one that is there under a name that differs only in capitals counts too. */
async function existingWorkspace(root: string, name: string): Promise<string | undefined> {
  const names = (await fs.readdir(root)).filter((other) => other.toLowerCase() === name.toLowerCase());
  const found = names.find((other) => other === name) ?? names[0];
  if (found) await requireDirectory(path.join(root, found));
  return found;
}

/** What a restore would do, without doing it. */
export async function previewPersonaRecovery(archive: Buffer, destinationWorkspace: string): Promise<PersonaRecoveryRestorePreview> {
  const { preview, files } = planPersonaRecoveryRestore(archive, destinationWorkspace);
  const root = path.resolve(getWorkspacesDir());
  await fs.mkdir(root, { recursive: true });
  const workspace = await existingWorkspace(root, destinationWorkspace);
  return {
    ...preview,
    destinationExists: workspace !== undefined,
    keptPersonas: workspace ? (await runWithWorkspace(workspace, () => personasStillThere(files))).map(({ name }) => name) : [],
  };
}

/** Brings a backup back: as a new workspace, or into one that is there, where only what is missing is added. */
export async function restorePersonaRecovery(
  archive: Buffer,
  destinationWorkspace: string,
  options: {
    signal?: AbortSignal;
    /** Internal fault-injection seam; routes never accept this from a caller. */
    onCheckpoint?: (checkpoint: PersonaRecoveryRestoreCheckpoint, fileIndex?: number) => Promise<void>;
  } = {},
): Promise<PersonaRecoveryRestoreResult> {
  if (isWorkerMode()) throw new PersonaRecoveryError('Persona recovery is unavailable on execution workers.');
  options.signal?.throwIfAborted();
  const plan = planPersonaRecoveryRestore(archive, destinationWorkspace);
  await options.onCheckpoint?.('validated');
  const root = path.resolve(getWorkspacesDir());
  await fs.mkdir(root, { recursive: true });
  const rootStats = await requireDirectory(root);
  const destination = getWorkspaceDir(destinationWorkspace);

  const addToExisting = async (): Promise<PersonaRecoveryRestoreResult | undefined> => {
    const workspace = await existingWorkspace(root, destinationWorkspace);
    if (!workspace) return undefined;
    const { kept } = await runWithWorkspace(workspace, () => addPersonaRecovery(plan, options.signal));
    return { workspace, kept: kept.map(({ name }) => name) };
  };
  const added = await withWorkspaceNamespaceMutation(addToExisting);
  if (added) return added;
  // A leading dot fails the workspace-name grammar, so no route, worker or
  // workspace picker can select the staged files while they are incomplete.
  const staging = await fs.mkdtemp(path.join(root, STAGING_PREFIX));
  const stagingStats = await requireDirectory(staging);
  let published = false;
  try {
    await fs.chmod(staging, 0o700);
    await fs.writeFile(path.join(staging, STAGING_OWNER_FILE), JSON.stringify(await getRuntimeProcessIdentity()));
    for (const subtree of WORKSPACE_SUBTREES) await fs.mkdir(path.join(staging, subtree));
    await atomicWriteWithoutLinks(staging, path.join(staging, '.workspace.json'), Buffer.from('{"roots":[]}'));
    for (let index = 0; index < plan.files.length; index++) {
      options.signal?.throwIfAborted();
      const file = plan.files[index];
      const target = path.resolve(staging, ...file.path.split('/'));
      if (!target.startsWith(`${staging}${path.sep}`)) throw new PersonaRecoveryError('Recovery plan escaped its private staging directory.');
      await atomicWriteWithoutLinks(staging, target, file.bytes);
      await options.onCheckpoint?.('file_written', index);
    }
    await options.onCheckpoint?.('staged');
    return await withWorkspaceNamespaceMutation(async () => {
      options.signal?.throwIfAborted();
      const currentRoot = await requireDirectory(root);
      const currentStage = await requireDirectory(staging);
      if (rootStats.dev !== currentRoot.dev || rootStats.ino !== currentRoot.ino
        || stagingStats.dev !== currentStage.dev || stagingStats.ino !== currentStage.ino) {
        throw new PersonaRecoveryError('Recovery publication directory changed.');
      }
      await options.onCheckpoint?.('before_publish');
      options.signal?.throwIfAborted();
      // Managed create/rename/delete operations hold this same namespace lock.
      const appeared = await addToExisting();
      if (appeared) return appeared;
      await fs.rm(path.join(staging, STAGING_OWNER_FILE));
      await fs.rename(staging, destination);
      published = true;
      if (process.platform !== 'win32') {
        const parent = await fs.open(root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0)
          | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          if (!(await parent.stat()).isDirectory()) throw new PersonaRecoveryError('Recovery parent is not a real directory.');
          await parent.sync();
        } finally { await parent.close(); }
      }
      await options.onCheckpoint?.('published');
      return { workspace: destinationWorkspace, kept: [] };
    });
  } finally {
    if (!published) {
      const current = await fs.lstat(staging).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (current && current.isDirectory() && !current.isSymbolicLink()
        && current.dev === stagingStats.dev && current.ino === stagingStats.ino
        && path.dirname(staging) === root && path.basename(staging).startsWith(STAGING_PREFIX)) {
        await fs.rm(staging, { recursive: true, force: true });
      }
    }
  }
}
