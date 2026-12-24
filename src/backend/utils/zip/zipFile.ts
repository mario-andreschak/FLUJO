import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { ZipFormatError, type ZipInput } from './zipReader';
import type { ZipOutput } from './zipWriter';

const BLOCK = 256 * 1024;

async function writeAll(file: FileHandle, bytes: Buffer, position: number): Promise<void> {
  for (let offset = 0; offset < bytes.length;) {
    offset += (await file.write(bytes, offset, bytes.length - offset, position + offset)).bytesWritten;
  }
}

/** A ZIP file being written to disk. Opened at a position it forgets everything after it. */
export async function openZipOutput(filename: string, position = 0): Promise<ZipOutput & { save(): Promise<void>; close(): Promise<void> }> {
  const file = await fs.open(filename, position ? 'r+' : 'w+', 0o600);
  try { await file.truncate(position); } catch (error) { await file.close(); throw error; }
  return {
    get position() { return position; },
    async write(bytes) {
      await writeAll(file, bytes, position);
      position += bytes.length;
    },
    rewrite: (at, bytes) => writeAll(file, bytes, at),
    async rewind(to) {
      await file.truncate(to);
      position = to;
    },
    save: () => file.datasync(),
    close: () => file.close(),
  };
}

/** Reads one piece of an open file; fewer bytes than asked for mean that the file changed. */
export async function readExactly(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(length);
  for (let offset = 0; offset < length;) {
    const { bytesRead } = await file.read(bytes, offset, length - offset, position + offset);
    if (!bytesRead) throw new ZipFormatError();
    offset += bytesRead;
  }
  return bytes;
}

export async function openZipInput(filename: string): Promise<ZipInput & { close(): Promise<void> }> {
  const file = await fs.open(filename, 'r');
  try {
    const { size } = await file.stat();
    return {
      size,
      read: (position, length) => readExactly(file, position, length),
      async *range(position, length) {
        for (let offset = 0; offset < length; offset += BLOCK) yield await readExactly(file, position + offset, Math.min(BLOCK, length - offset));
      },
      close: () => file.close(),
    };
  } catch (error) { await file.close(); throw error; }
}
