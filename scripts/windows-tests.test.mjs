import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';

const { isWindowsTest, windowsTests } = createRequire(import.meta.url)('./windows-tests.cjs');

test('a new test about programs, files or locks is in by its folder, its name or what it imports', () => {
  assert.ok(isWindowsTest('__tests__/process/anything.test.ts', ''));
  assert.ok(isWindowsTest('__tests__/flow/someLock.test.ts', ''));
  assert.ok(isWindowsTest('__tests__/flow/x.test.ts', "import { spawn } from 'node:child_process';"));
  assert.ok(isWindowsTest('__tests__/flow/x.test.ts', "import { killProcessTree } from '@/utils/process/killProcessTree';"));
  assert.ok(!isWindowsTest('__tests__/flow/processNode.test.ts', "import { ProcessNode } from '@/backend/execution/flow/nodes/ProcessNode';"));
});

test('a file with tests only for Mac and Linux stays out, and one with a single test for Windows does not', () => {
  const skipped = "const posix = process.platform === 'win32' ? describe.skip : describe;\nposix('links', () => {\n  it('works', () => {});\n});";
  assert.ok(!isWindowsTest('__tests__/mcp/someLock.test.ts', skipped));
  assert.ok(isWindowsTest('__tests__/mcp/someLock.test.ts', `${skipped}\nit('also here', () => {});`));
  assert.ok(isWindowsTest('__tests__/mcp/someLock.test.ts', `${skipped}\nconst onWindows = process.platform === 'win32' ? it : it.skip;`));
});

test('the tests of starting, stopping, updating, backups and unfinished folders run on Windows', () => {
  const chosen = windowsTests();
  for (const file of ['process/killProcessTree', 'process/windowsPrograms', 'newVersions/newVersions', 'storage/heldRecords', 'storage/launcher',
    'settings/backupsOfAnySize', 'workspace/unfinishedFolders', 'mcp/protectedPackageRunner', 'earlierFiles/earlierFiles']) {
    assert.ok(chosen.includes(`__tests__/${file}.test.ts`), file);
  }
});

test('the nightly full check runs all parts of them on Windows and marks each red test on GitHub', () => {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const job = YAML.parse(read('.github/workflows/verify-full.yml')).jobs['windows-programs-and-files'];
  assert.equal(job['runs-on'], 'windows-latest');
  const { part } = job.strategy.matrix;
  assert.deepEqual(part, part.map((_, index) => index + 1));
  assert.ok(job.steps.some(({ run }) => run === `npm run test:windows -- --ci --shard=\${{ matrix.part }}/${part.length}`));
  assert.match(JSON.parse(read('package.json')).scripts['test:windows'], /^node scripts\/windows-tests\.cjs .*--reporters=github-actions$/);
});
