import { promises as fs } from 'node:fs';
import { freemem, tmpdir } from 'node:os';

/**
 * The folder for a test that writes gigabytes, or thousands of times: memory where it has room, because waiting for a
 * busy disk takes a minute and proves nothing. Elsewhere, on Windows and macOS for example, the ordinary folder for temporary files.
 */
export async function placeForLargeFiles(bytes: number): Promise<string> {
  const room = await fs.statfs('/dev/shm').then(({ bavail, bsize }) => bavail * bsize, () => 0);
  return Math.min(room, freemem() / 2) > bytes ? '/dev/shm' : tmpdir();
}
