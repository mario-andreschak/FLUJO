/** @jest-environment node */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newFolder } from '@/utils/newFolder';

it('creates a folder in one far too deep for the short paths of Windows, and gives the usual path back', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-new-folder-'));
  try {
    const deep = path.join(root, ...Array.from({ length: 6 }, () => 'a long name of a folder'.repeat(2)));
    await fs.mkdir(deep, { recursive: true });
    const prefix = path.join(deep, 'made-');
    const folder = await newFolder(prefix);
    expect(folder.startsWith(prefix)).toBe(true);
    await fs.writeFile(path.join(folder, 'file'), 'content');
    await expect(fs.readdir(deep)).resolves.toEqual([path.basename(folder)]);
    await expect(newFolder(prefix)).resolves.not.toBe(folder);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
