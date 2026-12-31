/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertFolderForPrograms, nearestFolderForPrograms } from '@/utils/process/assertFolderForPrograms';

it('refuses exactly the folders in which the system starts no program', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-long-folder-'));
  try {
    const parent = path.join(root, 'a'.repeat(100));
    for (const length of [258, 259]) {
      const folder = path.join(parent, 'b'.repeat(length - parent.length - 1));
      await fs.mkdir(folder, { recursive: true });
      const { error } = spawnSync(process.execPath, ['--version'], { cwd: folder, windowsHide: true });
      if (error) expect(() => assertFolderForPrograms(folder)).toThrow(`This one has 259: ${folder}`);
      else expect(() => assertFolderForPrograms(folder)).not.toThrow();
      expect(nearestFolderForPrograms(folder)).toBe(error ? parent : folder);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
