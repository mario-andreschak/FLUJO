import { folderTooLong } from '@/utils/mcp/startupFailureHint';

/** `CreateProcess` takes no longer folder, whatever Windows is set to, and Node.js then says that the program is missing. */
const LONGEST_ON_WINDOWS = 258;

export function assertFolderForPrograms(folder: string | undefined): void {
  if (process.platform !== 'win32' || !folder || folder.length <= LONGEST_ON_WINDOWS) return;
  throw new Error(folderTooLong(folder, LONGEST_ON_WINDOWS));
}
