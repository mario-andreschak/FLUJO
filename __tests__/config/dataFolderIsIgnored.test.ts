/** @jest-environment node */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { DATA_PARTS } from '../../bin/take-along.mjs';

const ROOT = path.join(__dirname, '../..');

/** scripts/install.sh keeps the data in the Git copy itself, and neither it nor FLUJO renews a copy with files Git does not know. */
it('a Git copy that also holds the data stays clean for Git', () => {
  const inTheFolder = [...DATA_PARTS, 'snapshots', 'snapshots-in-progress', 'running', 'last-start.json', '.env.local'];
  const ignored = execFileSync('git', ['check-ignore', ...inTheFolder], { cwd: ROOT, encoding: 'utf8' }).trim().split(/\r?\n/);
  expect(ignored).toEqual(inTheFolder);
});
