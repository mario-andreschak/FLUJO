import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { earlierFilesFolder } from './earlierFilesWorker';

const OPENERS: Partial<Record<NodeJS.Platform, string>> = { win32: 'explorer.exe', darwin: 'open', linux: 'xdg-open' };

export const canOpenFolder = (): boolean => OPENERS[process.platform] !== undefined;

/** Shows a folder in the file window of this computer. */
export async function openFolder(folder: string): Promise<void> {
  const opener = OPENERS[process.platform];
  if (!opener) throw new Error('This computer has no file window FLUJO knows.');
  await fs.mkdir(folder, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(opener, [folder], { shell: false, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export const openEarlierFilesFolder = () => openFolder(earlierFilesFolder());
