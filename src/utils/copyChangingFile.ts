import { createWriteStream, promises as fs } from 'node:fs';
import { pipeline } from 'node:stream/promises';

/**
 * Copy a file that another program may still be writing, up to the end it has while it is read. On Linux
 * `fs.copyFile` never ends, and keeps a CPU core busy, when the file gets shorter after the copy began.
 */
export async function copyChangingFile(source: string, destination: string): Promise<void> {
  const file = await fs.open(source, 'r');
  await pipeline(file.createReadStream(), createWriteStream(destination, { mode: 0o600 }));
}
