import { PersonaRecoveryDestinationError, PersonaRecoveryError } from './personaRecoveryError';
import { constants, promises as fs, type Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import {
  getWorkspaceDir, getWorkspacesDir, withWorkspaceNamespaceMutation, WORKSPACE_SUBTREES,
} from '@/utils/workspace';
import { atomicWriteWithoutLinks } from '@/backend/services/workspace/backupRestoreFs';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { PersonaRecoveryFileReader } from './personaRecoveryFiles';
import { parsePersonaRecoveryJson } from './personaRecoveryArchive';
import {
  getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive, type RuntimeProcessIdentity,
} from './runtimeLock';
import {
  PERSONA_RECOVERY_SOURCE, planPersonaRecoveryRestore, type PersonaRecoveryPlanOptions, type PersonaRecoveryRestorePlan, type PersonaRecoveryRestorePreview,
} from './personaRecoveryPlan';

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
  status: 'restored' | 'already_restored';
  workspace: string;
  preview: PersonaRecoveryRestorePreview;
}

async function* noted(chunks: AsyncIterable<Buffer>, note: (bytes: number) => void): AsyncGenerator<Buffer> {
  let bytes = 0;
  for await (const chunk of chunks) {
    yield chunk;
    note(bytes += chunk.length);
  }
}

async function requireDirectory(directory: string): Promise<Stats> {
  const stats = await fs.lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new PersonaRecoveryError('Persona recovery publication requires real directories.');
  return stats;
}

/** Publish a validated, frozen workspace once. Never merge with an existing tree. */
export async function restorePersonaRecovery(
  archive: string,
  destinationWorkspace: string,
  previewToken: string,
  options: PersonaRecoveryRestoreOptions = {},
): Promise<PersonaRecoveryRestoreResult> {
  if (isWorkerMode()) throw new PersonaRecoveryError('Persona recovery is unavailable on execution workers.');
  options.signal?.throwIfAborted();
  const { onProgress } = options;
  let checked = 0;
  const plan = await planPersonaRecoveryRestore(archive, destinationWorkspace, {
    ...options, onProgress: (done, total) => { checked = total; onProgress?.(done, 2 * total); },
  });
  try {
    if (plan.preview.previewToken !== previewToken) throw new PersonaRecoveryError('Recovery preview changed; inspect the archive and destination again.');
    return await publish(plan, archive, destinationWorkspace, {
      ...options, onProgress: (done, total) => onProgress?.(checked + done, checked + total),
    });
  } finally { await plan.close(); }
}

export interface PersonaRecoveryRestoreOptions extends PersonaRecoveryPlanOptions {
  /** The archive belongs to the restored workspace afterwards. The caller only removes its own name of it. */
  giveArchive?: boolean;
  /** Internal fault-injection seam; routes never accept this from a caller. */
  onCheckpoint?: (checkpoint: PersonaRecoveryRestoreCheckpoint, fileIndex?: number) => Promise<void>;
}

async function publish(
  plan: PersonaRecoveryRestorePlan,
  archive: string,
  destinationWorkspace: string,
  options: PersonaRecoveryRestoreOptions,
): Promise<PersonaRecoveryRestoreResult> {
  await options.onCheckpoint?.('validated');
  const root = path.resolve(getWorkspacesDir());
  await fs.mkdir(root, { recursive: true });
  const rootStats = await requireDirectory(root);
  const destination = getWorkspaceDir(destinationWorkspace);

  const existingResult = async (): Promise<PersonaRecoveryRestoreResult | undefined> => {
    const aliases = (await fs.readdir(root)).filter((name) => name.toLowerCase() === destinationWorkspace.toLowerCase());
    if (!aliases.length) return undefined;
    if (aliases.length !== 1 || aliases[0] !== destinationWorkspace) throw new PersonaRecoveryDestinationError('A case-equivalent recovery workspace already exists.');
    await requireDirectory(destination);
    const reader = new PersonaRecoveryFileReader(root, { signal: options.signal });
    const receipt = await reader.read(`${destinationWorkspace}/db/persona-recovery/restore.json`);
    if (!receipt) throw new PersonaRecoveryDestinationError('The recovery destination already exists; choose a new workspace name.');
    const value = parsePersonaRecoveryJson(receipt, 'restore receipt');
    if (value.version !== 1 || value.previewToken !== plan.preview.previewToken
      || value.archiveSha256 !== plan.preview.archiveSha256 || value.destinationWorkspace !== destinationWorkspace) {
      throw new PersonaRecoveryDestinationError('The destination contains a different recovery or existing workspace.');
    }
    await reader.verifyUnchanged();
    return { status: 'already_restored', workspace: destinationWorkspace, preview: plan.preview };
  };
  const prior = await withWorkspaceNamespaceMutation(existingResult);
  if (prior) return prior;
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
    let written = 0;
    for (let index = 0; index < plan.files.length; index++) {
      options.signal?.throwIfAborted();
      const file = plan.files[index];
      const target = path.resolve(staging, ...file.path.split('/'));
      if (!target.startsWith(`${staging}${path.sep}`)) throw new PersonaRecoveryError('Recovery plan escaped its private staging directory.');
      const isGiven = options.giveArchive && file.path === PERSONA_RECOVERY_SOURCE && await fs.link(archive, target).then(() => true, () => false);
      if (!isGiven) await atomicWriteWithoutLinks(staging, target, noted(file.chunks(), bytes => options.onProgress?.(written + bytes, plan.bytes)));
      options.onProgress?.(written += file.size ?? 0, plan.bytes);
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
      const existing = await existingResult();
      if (existing) return existing;
      await options.onCheckpoint?.('before_publish');
      options.signal?.throwIfAborted();
      // Managed create/rename/delete operations hold this same namespace lock.
      // An external filesystem mutation is outside the registered-writer contract.
      if (await existingResult()) throw new PersonaRecoveryError('Recovery destination appeared before publication.');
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
      return { status: 'restored', workspace: destinationWorkspace, preview: plan.preview };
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
