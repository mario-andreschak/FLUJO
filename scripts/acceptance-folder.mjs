// Where the checks that install the packed or published FLUJO keep their throwaway folder.
import { mkdtemp, realpath } from 'node:fs/promises';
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
