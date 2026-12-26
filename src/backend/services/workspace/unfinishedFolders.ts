import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { otherInstances } from '../../../../scripts/local-instance.mjs';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { abandonedPrivateFiles } from '@/utils/privateFile';
import { processAlive } from '@/utils/process/processAlive';
import { getWorkspacesDir } from '@/utils/workspace';
import { removeWithRetry } from '@/utils/transientFileRetry';
import { accountsDirectory } from '@/backend/services/accounts/store';
import { fleetDir } from '@/backend/services/fleet/store';
import { newFolder } from '@/utils/newFolder';

const log = createLogger('backend/services/workspace/unfinishedFolders');

const host = globalThis as typeof globalThis & { __flujoUnfinishedFolders?: Set<string> };
const madeHere = host.__flujoUnfinishedFolders ??= new Set();

export const copiesFolder = () => path.join(getDataDir(), 'snapshots-in-progress');
export const TRANSFER_PREFIX = '.credential-transfer';
export const RESTORE_PREFIX = '.worker-restore';

/** A private folder for what counts only once it is complete. Its name says which FLUJO fills it. */
export async function createUnfinishedFolder(parent: string, purpose: string): Promise<string> {
  const folder = await newFolder(path.join(parent, `${purpose}-${process.pid}-`));
  madeHere.add(folder);
  await fs.chmod(folder, 0o700);
  return folder;
}

/** The number of an ended FLUJO can belong to another program by now, or to this one: in a container it is always the same. */
async function isLeftBehind(folder: string): Promise<boolean> {
  if (madeHere.has(folder)) return false;
  const owner = Number(/-(\d+)-[^-]+$/.exec(path.basename(folder))?.[1]);
  if (!owner) return (await otherInstances({ dataRoot: getDataDir() })).length === 0;
  if (owner === process.pid || !processAlive(owner)) return true;
  const startOfComputer = Date.now() - os.uptime() * 1000;
  return (await fs.stat(folder)).mtimeMs < startOfComputer;
}

async function sweep(parent: string, isUnfinished: (name: string) => boolean): Promise<void> {
  const names = await fs.readdir(parent).catch(() => []);
  for (const folder of names.filter(isUnfinished).map(name => path.join(parent, name))) {
    try {
      if (await isLeftBehind(folder)) await removeWithRetry(folder);
    } catch (error) { log.warn('A half-finished folder is removed with a later look', { folder, error }); }
  }
}

/** Removes what a FLUJO left behind that was stopped in the middle of a snapshot, a restore, a transfer of keys or a save. */
export async function sweepUnfinished(): Promise<void> {
  await sweep(copiesFolder(), () => true);
  await sweep(getWorkspacesDir(), name => name.startsWith(`${TRANSFER_PREFIX}-`) || name.startsWith(`${RESTORE_PREFIX}-`));
  for (const folder of [fleetDir(), accountsDirectory()]) {
    for (const file of await abandonedPrivateFiles(folder)) {
      await removeWithRetry(file).catch(error => log.warn('A half-written file is removed with a later look', { file, error }));
    }
  }
}
