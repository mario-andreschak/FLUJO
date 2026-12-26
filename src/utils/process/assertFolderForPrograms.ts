import path from 'node:path';
import { folderTooLong } from '@/utils/mcp/startupFailureHint';

/** `CreateProcess` takes no longer folder, whatever Windows is set to, and Node.js then says that the program is missing. */
const LONGEST_ON_WINDOWS = 258;

const startsPrograms = (folder: string) => process.platform !== 'win32' || folder.length <= LONGEST_ON_WINDOWS;

/** This folder, or the nearest one above it in which the system starts programs. */
export const nearestFolderForPrograms = (folder: string): string =>
  startsPrograms(folder) ? folder : nearestFolderForPrograms(path.dirname(folder));

export function assertFolderForPrograms(folder: string | undefined): void {
  if (!folder || startsPrograms(folder)) return;
  throw new Error(folderTooLong(folder, LONGEST_ON_WINDOWS));
}
