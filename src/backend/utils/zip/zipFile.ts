import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { evenWrites } from '@/backend/utils/evenWrites';
import { ZipFormatError, type ZipInput } from './zipReader';
import type { ZipOutput } from './zipWriter';

const BLOCK = 256 * 1024;

async function writeAll(file: FileHandle, bytes: Buffer, position: number): Promise<void> {
  for (let offset = 0; offset < bytes.length;) {
    offset += (await file.write(bytes, offset, bytes.length - offset, position + offset)).bytesWritten;
  }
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

async function* rangeOf(file: FileHandle, position: number, length: number): AsyncGenerator<Buffer> {
  for (let offset = 0; offset < length; offset += BLOCK) yield await readExactly(file, position + offset, Math.min(BLOCK, length - offset));
}

/** A ZIP file being written to disk. Opened at a position it forgets everything after it. */
export async function openZipOutput(filename: string, position = 0): Promise<ZipOutput & Pick<ZipInput, 'range'> & { save(): Promise<void>; close(): Promise<void> }> {
  const file = await fs.open(filename, position ? 'r+' : 'w+', 0o600);
  try { await file.truncate(position); } catch (error) { await file.close(); throw error; }
  const { wrote, save } = evenWrites(file);
  return {
    get position() { return position; },
    async write(bytes) {
      await writeAll(file, bytes, position);
      position += bytes.length;
      await wrote(bytes.length);
    },
    rewrite: (at, bytes) => writeAll(file, bytes, at),
    async rewind(to) {
      await file.truncate(to);
      position = to;
    },
    range: (at, length) => rangeOf(file, at, length),
    save,
    close: () => file.close(),
  };
}

export async function openZipInput(filename: string): Promise<ZipInput & { close(): Promise<void> }> {
  const file = await fs.open(filename, 'r');
  try {
    const { size } = await file.stat();
    return {
      size,
      read: (position, length) => readExactly(file, position, length),
      range: (position, length) => rangeOf(file, position, length),
      close: () => file.close(),
    };
  } catch (error) { await file.close(); throw error; }
}
