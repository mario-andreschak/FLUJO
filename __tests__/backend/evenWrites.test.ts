import type { FileHandle } from 'node:fs/promises';
import { evenWrites, writeEvenly } from '@/backend/utils/evenWrites';
import { aSave } from '@/utils/savesUnderWay';

const MB = 1024 ** 2;
const BLOCK = MB / 4;

/** A file whose disk takes `msPerMb`, on a clock of its own. */
function fileOnSlowDisk(msPerMb: number, whileSaving: () => void = () => undefined) {
  let clock = 0;
  let written = 0;
  const portions: number[] = [];
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
  const file = { datasync: async () => {
    const bytes = written;
    written = 0;
    portions.push(bytes / MB);
    clock += bytes / MB * msPerMb;
    whileSaving();
  } } as unknown as FileHandle;
  const even = evenWrites(file);
  const write = async (megabytes: number) => {
    for (let done = 0; done < megabytes; done += BLOCK / MB) {
      written += BLOCK;
      await even.wrote(BLOCK);
    }
  };
  return { portions, write, even };
}
afterEach(() => jest.restoreAllMocks());

it('puts more onto the disk at once while nobody else saves, but never more than a moment\'s work', async () => {
  const { portions, write } = fileOnSlowDisk(2);
  await write(1_000);
  expect(portions.slice(0, 3)).toEqual([0.25, 0.5, 1]);
  expect(Math.max(...portions)).toBe(50);
  expect(portions.at(-1)).toBe(50);
});

it('goes back to small portions and lets the saves of others through first while a chat works', async () => {
  let isAtWork = false;
  const through: string[] = [];
  const { portions, write } = fileOnSlowDisk(2, () => {
    if (!isAtWork) return;
    void aSave(async () => {
      await new Promise(resolve => { setImmediate(resolve); });
      through.push('message');
    });
  });
  await write(300);
  isAtWork = true;
  portions.length = 0;
  await write(200);
  expect(Math.max(...portions.slice(3))).toBeLessThanOrEqual(2.5);
  const messages = through.length;
  await write(3);
  expect(through.length).toBeGreaterThan(messages);
});

it('keeps its portions small between the saves of one message, and grows them once nobody saves any more', async () => {
  let saves = 1;
  const { portions, write } = fileOnSlowDisk(30, () => { if (saves++ % 5 === 0 && saves < 100) void aSave(async () => undefined); });
  await write(40);
  expect(Math.max(...portions.slice(5, 95))).toBe(0.25);
  await write(100);
  expect(portions.at(-1)).toBeGreaterThan(3);
});

it('tells that the disk is full instead of losing it', async () => {
  const file = { datasync: async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } } as unknown as FileHandle;
  const even = evenWrites(file);
  await even.wrote(2 * MB);
  await expect(even.wrote(2 * MB)).rejects.toMatchObject({ code: 'ENOSPC' });
  await expect(even.save()).rejects.toMatchObject({ code: 'ENOSPC' });
});

it('fails when a portion did not reach the disk, also when what comes after it does', async () => {
  let saves = 0;
  const file = {
    writeFile: async () => undefined,
    datasync: async () => { if (saves++ === 0) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); },
  } as unknown as FileHandle;
  const chunks = async function* () { yield Buffer.alloc(MB); };
  await expect(writeEvenly(file, chunks())).rejects.toMatchObject({ code: 'ENOSPC' });
});
