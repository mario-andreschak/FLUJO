import { constants, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

const CHANGES = ['rename', 'unlink', 'rm', 'mkdir', 'writeFile', 'appendFile'] as const;

/**
 * A write is there for the next reader at once; waiting until the disk itself has it only matters when the computer
 * loses its power, and `powerCutAt` ends the process alone. Thousands of such waits took most of the time on a busy disk.
 */
export async function writesDoNotWaitForTheDisk(): Promise<void> {
  const handle = await fs.open(__filename);
  jest.spyOn(Object.getPrototypeOf(handle) as FileHandle, 'sync').mockResolvedValue();
  await handle.close();
}

/**
 * From change number `step` on nothing reaches the disk any more, as if the process had ended
 * there. A write it ends in is half done, and nothing waits any more.
 */
export function powerCutAt(step: number) {
  let changes = 0;
  const change = async <T>(run: () => Promise<T>, half?: () => Promise<unknown>): Promise<T> => {
    changes++;
    if (changes < step) return run();
    if (changes === step) await half?.();
    throw new Error('the power went out');
  };
  const spies: jest.SpyInstance[] = CHANGES.map(name => {
    const run = fs[name].bind(fs) as (...args: unknown[]) => Promise<unknown>;
    return jest.spyOn(fs, name).mockImplementation(((...args: unknown[]) => change(() => run(...args))) as never);
  });

  const later = globalThis.setTimeout;
  spies.push(jest.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, wait?: number) =>
    later(run, changes < step ? wait : 0)) as never));

  const open = fs.open.bind(fs);
  spies.push(jest.spyOn(fs, 'open').mockImplementation(async (file, flags = 'r', mode) => {
    const reads = typeof flags === 'number' ? (flags & (constants.O_WRONLY | constants.O_RDWR)) === 0 : flags === 'r';
    if (reads) return open(file, flags, mode);
    const handle = await change(() => open(file, flags, mode));
    const write = handle.write.bind(handle) as (buffer: Uint8Array, offset?: number, length?: number, position?: number | null) => Promise<unknown>;
    handle.write = ((buffer: Uint8Array, offset = 0, length = buffer.length - offset, position: number | null = null) => change(
      () => write(buffer, offset, length, position),
      () => write(buffer, offset, Math.floor(length / 2), position),
    )) as unknown as FileHandle['write'];
    const writeFile = handle.writeFile.bind(handle), truncate = handle.truncate.bind(handle);
    handle.writeFile = ((...args: Parameters<typeof writeFile>) => change(() => writeFile(...args))) as FileHandle['writeFile'];
    handle.truncate = length => change(() => truncate(length));
    return handle;
  }));
  return { changes: () => changes, restore: () => spies.forEach(spy => spy.mockRestore()) };
}
