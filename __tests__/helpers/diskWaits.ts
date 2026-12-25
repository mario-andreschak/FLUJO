import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

/**
 * A write is there for the next reader at once, also after this process was killed. Waiting until the disk itself has
 * it only matters when the computer loses its power, which no test does: hundreds of such waits took most of the time
 * of a test on a busy disk. What FLUJO does when the wait fails is still tried by the tests that let it fail.
 */
export async function writesDoNotWaitForTheDisk(): Promise<void> {
  const handle = await fs.promises.open(__filename);
  const all = Object.getPrototypeOf(handle) as FileHandle;
  all.sync = all.datasync = async () => undefined;
  fs.fsync = Object.assign((file: number, done: fs.NoParamCallback) => { fs.fstat(file, error => done(error)); }, { __promisify__: async () => undefined });
  await handle.close();
}
