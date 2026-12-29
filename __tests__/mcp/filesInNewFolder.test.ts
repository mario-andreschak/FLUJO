/**
 * An AI often writes or moves several files at once into a folder that is not there yet. Whichever call makes the folder,
 * the others find it, and a link that leads nowhere is still no folder.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { confineFilesystemPath } from '../../mcp-servers/filesystem/src/pathConfinement';

let root: string;
beforeEach(async () => { root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-new-folder-'))); });
afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

it('finds the folder that another call makes between two looks', async () => {
  const folder = path.join(root, 'guides');
  const realpath = fs.realpath;
  jest.spyOn(fs, 'realpath').mockImplementation((async (place: string) => realpath(place).catch(async error => {
    if (place === folder) await fs.mkdir(folder);
    throw error;
  })) as typeof fs.realpath);
  const file = path.join(folder, 'handbook.md');
  await expect(confineFilesystemPath(file, [root])).resolves.toBe(file);
});

it('refuses a place behind a link that leads nowhere', async () => {
  const link = path.join(root, 'link');
  await fs.symlink(path.join(root, 'nowhere'), link, 'junction');
  await expect(confineFilesystemPath(path.join(link, 'handbook.md'), [root])).rejects.toThrow('outside the configured filesystem roots');
  await expect(confineFilesystemPath(link, [root])).rejects.toThrow('outside the configured filesystem roots');
});
