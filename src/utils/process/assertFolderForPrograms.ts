/** `CreateProcess` takes no longer folder, whatever Windows is set to, and Node.js then says that the program is missing. */
const LONGEST_ON_WINDOWS = 258;

export function assertFolderForPrograms(folder: string | undefined): void {
  if (process.platform !== 'win32' || !folder || folder.length <= LONGEST_ON_WINDOWS) return;
  throw new Error(`Windows starts programs only in folders with up to ${LONGEST_ON_WINDOWS} characters. This one has ${folder.length}: ${folder}`);
}
