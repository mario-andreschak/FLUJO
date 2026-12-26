import os from 'node:os';
import { folderProblemTexts as texts, type FolderProblem } from '@/shared/folderProblemTexts';
import { storageProblem } from '@/utils/durableSave';
import { getDataDir, getInstallMode } from '@/utils/paths';
import { diskErrorCode } from '@/utils/transientFileRetry';
import { languageOfComputer } from '../../../../bin/terminal-texts.mjs';

/** A container calls itself by its number, unless somebody gave it a name. */
const inContainer = () => /^[0-9a-f]{12}$/.test(os.hostname()) ? `docker exec --user root ${os.hostname()}` : 'docker compose exec --user root flujo';

/** What gives FLUJO a folder of somebody else. On a disk that only allows reading, nothing typed here helps. */
function accessCommand(error: unknown, folder: string): string | undefined {
  if (!['EACCES', 'EPERM'].includes(diskErrorCode(error) ?? '')) return undefined;
  if (getInstallMode() === 'container') return `${inContainer()} chown -R node:node ${folder}`;
  return process.platform === 'win32' ? undefined : `sudo chown -R "$(id -u):$(id -g)" "${folder}"`;
}

export function folderProblem(error: unknown): FolderProblem {
  const kind = storageProblem(error);
  const folder = getDataDir();
  return {
    kind: kind === 'full' || kind === 'permission' ? kind : 'other',
    folder,
    reason: error instanceof Error ? error.message : String(error),
    command: accessCommand(error, folder),
  };
}

let told: string | undefined;

/** In the terminal, once for each reason: FLUJO goes on trying quietly. */
export function tellFolderProblem(error: unknown): void {
  const { kind, folder, reason, command } = folderProblem(error);
  if (reason === told) return;
  told = reason;
  const language = languageOfComputer();
  console.error(['', texts[`folders.${kind}`][language].replace('{folder}', folder), ...(command ? [command] : []), reason, texts['folders.goesOn'][language], ''].join('\n'));
}
