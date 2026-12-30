import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyChangingFile } from '@/utils/copyChangingFile';

describe('copying a file another program still writes', () => {
  let root: string;
  let source: string;
  let copy: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-copy-changing-'));
    source = path.join(root, 'record.db-wal');
    copy = path.join(root, 'copy.db-wal');
    await fs.writeFile(source, Buffer.alloc(1024 * 1024, 'a'));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('copies the whole file', async () => {
    await copyChangingFile(source, copy);
    expect((await fs.readFile(copy)).equals(await fs.readFile(source))).toBe(true);
  });

  it.each([0, 10])('ends at the new end when the file shrinks to %i bytes after the copy began', async size => {
    const open = fs.open.bind(fs);
    jest.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const handle = await open(...args);
      await fs.truncate(source, size);
      return handle;
    });
    await copyChangingFile(source, copy);
    expect((await fs.stat(copy)).size).toBe(size);
  });

  it('leaves nothing behind when there is no file to copy', async () => {
    await expect(copyChangingFile(path.join(root, 'missing'), copy)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(copy)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
