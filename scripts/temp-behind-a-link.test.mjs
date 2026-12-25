import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import test from 'node:test';

const PRELOAD = '--require=./scripts/temp-behind-a-link.cjs';
const repository = new URL('..', import.meta.url);

test('the script tests have their temp folder behind a link, as on a Mac, and nothing of it stays behind', { skip: process.platform === 'win32' }, () => {
  const { stdout } = spawnSync(process.execPath, [PRELOAD, '-p', 'const temp = os.tmpdir(); JSON.stringify([temp, fs.realpathSync(temp)])'], {
    cwd: repository, encoding: 'utf8', env: { ...process.env, TMPDIR: realpathSync(os.tmpdir()) },
  });
  const [temp, real] = JSON.parse(stdout);
  assert.notEqual(temp, real);
  assert.equal(existsSync(temp) || existsSync(real), false);
});

test('"npm run test:checks" uses it', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('package.json', repository), 'utf8'));
  assert.ok(scripts['test:checks'].startsWith(`node ${PRELOAD} --test `), 'Without it a test that fails only on a Mac passes on every pull request.');
});
