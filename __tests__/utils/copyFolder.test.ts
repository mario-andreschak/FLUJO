/** @jest-environment node */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyFolder } from '@/utils/copyFolder';

let root: string;
beforeEach(async () => { root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-copy-folder-'))); });
afterEach(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

it('copies files with their times and rights, empty folders, and links as links', async () => {
  const source = path.join(root, 'app');
  await fs.mkdir(path.join(source, 'src', 'empty'), { recursive: true });
  const program = path.join(source, 'src', 'run.sh');
  await fs.writeFile(program, 'echo hi', { mode: 0o755 });
  await fs.utimes(program, 1_000, 2_000);
  await fs.symlink(path.join(source, 'src'), path.join(source, 'link'), 'junction');
  const copy = path.join(root, 'copy');
  await copyFolder(source, copy);
  const copied = await fs.readdir(copy, { recursive: true, withFileTypes: true });
  expect(copied.map(entry => [entry.name, entry.isDirectory() ? 'folder' : entry.isFile() ? 'file' : 'link']).sort())
    .toEqual([['empty', 'folder'], ['link', 'link'], ['run.sh', 'file'], ['src', 'folder']]);
  const stats = await fs.stat(path.join(copy, 'src', 'run.sh'));
  expect([await fs.readFile(path.join(copy, 'src', 'run.sh'), 'utf8'), stats.mtimeMs, stats.mode]).toEqual(['echo hi', 2_000_000, (await fs.stat(program)).mode]);
  expect(await fs.realpath(path.join(copy, 'link'))).toBe(path.join(source, 'src'));
});

it('ends when it is stopped', async () => {
  await fs.mkdir(path.join(root, 'app'));
  await fs.writeFile(path.join(root, 'app', 'file'), '');
  await expect(copyFolder(path.join(root, 'app'), path.join(root, 'copy'), AbortSignal.abort(new Error('stopped')))).rejects.toThrow('stopped');
});
