// The throwaway folders and the reports of the acceptance checks.
import { access, constants, lstat, mkdtemp, open, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * On GitHub's Windows machines the account's temporary folder is on the slow system disk, and installing FLUJO there took
 * up to four times as long. GitHub's own temporary folder for the job is on the fast disk and is emptied after it.
 * Everywhere else, on a user's computer too, it is the normal temporary folder.
 */
export function acceptanceParent({ platform = process.platform, env = process.env, temporary = os.tmpdir() } = {}) {
  return platform === 'win32' && env.GITHUB_ACTIONS === 'true' && env.RUNNER_TEMP ? env.RUNNER_TEMP : temporary;
}

/** A new, empty folder whose name starts with `prefix`. */
export async function makeAcceptanceFolder(prefix, parent = acceptanceParent()) {
  return realpath(await mkdtemp(path.join(parent, prefix)));
}

const isThere = (file) => access(file).then(() => true, (error) => {
  if (error.code === 'ENOENT') return false;
  throw error;
});

/**
 * Says before a long check begins that its report is there already. The report itself is written with the flag `wx`,
 * so a file that comes up in the meantime is never written over.
 */
export async function assertNewReport(...files) {
  for (const file of files) {
    if (await isThere(file)) throw new Error(`${file} is there already. Give the report a new name.`);
  }
}

/** What is in a regular file that has only this name. The open file is asked, and a link to it is refused on Windows too. */
export async function readOwnFile(filename, maxBytes) {
  const file = await open(filename, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
  try {
    const [opened, named] = [await file.stat({ bigint: true }), await lstat(filename, { bigint: true })];
    if (!opened.isFile() || opened.nlink !== 1n || opened.size > maxBytes || opened.dev !== named.dev || opened.ino !== named.ino) {
      throw new Error(`${filename} is not a plain file of at most ${maxBytes} bytes.`);
    }
    return await file.readFile();
  } finally { await file.close(); }
}
