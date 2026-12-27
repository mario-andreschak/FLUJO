import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

test('the published marketing site keeps its page, link, anchor and release contracts', () => {
  const [command, before] = process.platform === 'win32' ? ['py', ['-3']] : ['python3', []];
  const result = spawnSync(command, [...before, 'scripts/check-marketing-site.py'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});
