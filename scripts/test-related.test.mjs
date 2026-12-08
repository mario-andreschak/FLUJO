import assert from 'node:assert/strict';
import test from 'node:test';
import { batches, changedFiles, directTests, importName, importPattern, jestOwn, parseArgs, testFiles } from './test-related.mjs';

test('changed code: committed since the merge base, uncommitted and untracked, each once, code files only', () => {
  const calls = [];
  const git = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'merge-base') return 'abc123\n';
    if (args[0] === 'diff') return 'src/a.ts\r\ndocs/readme.md\nsrc/b.tsx\n';
    return 'scripts/new.mjs\nsrc/a.ts\n';
  };
  assert.deepEqual(changedFiles({ base: 'origin/main', git }), ['src/a.ts', 'src/b.tsx', 'scripts/new.mjs']);
  assert.deepEqual(calls, ['merge-base origin/main HEAD', 'diff --name-only --diff-filter=ACMR abc123', 'ls-files --others --exclude-standard']);
});

test('an import names a file by its folder and name, and an index by its two folders', () => {
  assert.equal(importName('src/frontend/components/shared/AllowanceBar.tsx'), 'shared/AllowanceBar');
  assert.equal(importName('src/app/api/workspaces/route.ts'), 'workspaces/route');
  assert.equal(importName('src/frontend/components/Chat/index.tsx'), 'components/Chat');
  assert.equal(importName('mcp-servers\\shared\\src\\index.ts'), 'shared/src');
  assert.equal(importName('setup.ts'), 'setup');
});

test('the import pattern matches quoted import paths that end in the name, and nothing else', () => {
  const matches = (name, line) => new RegExp(importPattern(name)).test(line);
  assert.ok(matches('shared/AllowanceBar', "import { AllowanceBar } from '@/frontend/components/shared/AllowanceBar';"));
  assert.ok(matches('shared/AllowanceBar', 'jest.mock("../src/frontend/components/shared/AllowanceBar.tsx")'));
  assert.ok(matches('shared/src', "import { workingBaseDir } from '../../mcp-servers/shared/src/index.js';"));
  assert.ok(matches('workspaces/route', "const route = await import('@/app/api/workspaces/route');"));
  assert.ok(!matches('shared/AllowanceBar', "import { AllowanceBarSkeleton } from './shared/AllowanceBarSkeleton';"));
  assert.ok(!matches('mcp/tools', "import { runTool } from '../../mcp-servers/bash/src/tools';"));
});

test('direct tests: changed test files plus every test that imports a changed file', () => {
  const asked = [];
  const git = (args) => {
    asked.push(args);
    return '__tests__/frontend/components/AllowanceBar.test.tsx\n__tests__/model/allowance.test.ts\n';
  };
  const files = ['src/frontend/components/shared/AllowanceBar.tsx', '__tests__/flow/own.test.ts'];
  assert.deepEqual(directTests(files, git), ['__tests__/flow/own.test.ts', '__tests__/frontend/components/AllowanceBar.test.tsx', '__tests__/model/allowance.test.ts']);
  assert.equal(asked[0][0], 'grep');
  assert.ok(asked[0].includes(importPattern('shared/AllowanceBar')));
  assert.deepEqual(directTests(['__tests__/flow/own.test.ts'], () => assert.fail('no grep without changed code')), ['__tests__/flow/own.test.ts']);
});

test('git grep finding nothing is an empty answer, any other failure is an error', () => {
  const nothing = () => { throw Object.assign(new Error('exit 1'), { status: 1 }); };
  assert.deepEqual(directTests(['src/a.ts'], nothing), []);
  const broken = () => { throw Object.assign(new Error('fatal'), { status: 128 }); };
  assert.throws(() => directTests(['src/a.ts'], broken), /fatal/);
});

test('only files Jest itself runs are kept, as Jest names them; Windows ignores case', () => {
  const jestList = ['C:\\repo\\__tests__\\a.test.ts', 'C:\\repo\\__tests__\\b.test.tsx'];
  assert.deepEqual(jestOwn(['__tests__/A.test.ts', 'scripts/check.test.mjs'], jestList, 'C:\\repo', 'win32'), ['C:\\repo\\__tests__\\a.test.ts']);
  const linuxList = ['/repo/__tests__/a.test.ts', '/repo/__tests__/b.test.tsx'];
  assert.deepEqual(jestOwn(['__tests__/b.test.tsx', '__tests__/A.test.ts'], linuxList, '/repo', 'linux'), ['/repo/__tests__/b.test.tsx']);
});

test('the test listing keeps test files once', () => {
  assert.deepEqual(testFiles('C:\\r\\a.test.ts\nC:\\r\\a.test.ts\n\nnote\n/r/b.test.tsx\n/r/src/helper.ts\n'), ['C:\\r\\a.test.ts', '/r/b.test.tsx']);
});

test('a long selection runs in batches so the command line stays short', () => {
  assert.deepEqual(batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(batches([], 2), []);
});

test('--base picks the ref, --transitive widens the selection, every other option goes to Jest', () => {
  assert.deepEqual(parseArgs([]), { base: 'origin/main', transitive: false, jestArgs: [] });
  assert.deepEqual(parseArgs(['--base', 'main', '--transitive', '--runInBand']), { base: 'main', transitive: true, jestArgs: ['--runInBand'] });
  assert.throws(() => parseArgs(['--base']), /needs a git ref/);
});
