import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as testRelated from './test-related.mjs';
import {
  OPT_IN_JEST_SUITES,
  batches,
  changedFiles,
  changedPaths,
  directTests,
  importName,
  importPattern,
  jestOwn,
  neighbourTests,
  nodeTests,
  parseArgs,
  partitionRunnableJestTests,
  testFiles,
} from './test-related.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
  assert.equal(importName('src/frontend/components/Fleet/index.tsx'), 'components/Fleet');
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

test('every search pattern means the same on macOS: engine-specific shorthand is refused, before git is asked (#2004)', (t) => {
  for (const shorthand of ['b', 'B', 'w', 'W', 's', 'S', 'd', 'D', '<', '>', '`', "'"]) {
    assert.throws(() => testRelated.portablePattern(`x\\.js\\${shorthand}`), /differently on macOS.*Spell it out/, shorthand);
  }
  for (const plain of ['\\.js([^[:alnum:]_]|$)', '\\\\b', importPattern('shared/src'), String.raw`a\$b\(c\)`]) assert.equal(testRelated.portablePattern(plain), plain);

  const { root, git } = smallRepository(t);
  const patterns = [];
  const recording = (args) => {
    if (args[0] === 'grep') {
      assert.ok(args.includes('-E'));
      const from = args.indexOf('-e');
      assert.ok(from > 0 && args.slice(1, from).every((arg) => arg.startsWith('-')), 'every pattern goes in with -e');
      patterns.push(...args.filter((_, index) => args[index - 1] === '-e'));
    }
    return git(args);
  };
  const changed = ['tools/deep.mjs', 'package.json', '.github/workflows/verify.yml'];
  directTests(changed, recording);
  testRelated.nodeSelection(changed, recording, root);
  testRelated.startedJestTests(changed, recording, root);
  testRelated.lintScope({ mergeBase: 'HEAD', paths: changed, git: (args) => (args[0] === 'diff' ? '' : recording(args)) });
  assert.ok(patterns.length >= 8, patterns.join('\n'));
  for (const pattern of patterns) assert.doesNotMatch(pattern, /\\[A-Za-z0-9<>`']/);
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

test('changed paths keep package files; changed code keeps code only', () => {
  const git = (args) => (args[0] === 'merge-base' ? 'abc\n' : args[0] === 'diff' ? 'package-lock.json\nsrc/a.ts\n' : '');
  assert.deepEqual(changedPaths({ git }), ['package-lock.json', 'src/a.ts']);
  assert.deepEqual(changedFiles({ git }), ['src/a.ts']);
});

function fakeRepo({ suites, importers = [], neighbours = [], scripted = [], manifestReaders = [] }) {
  const asked = [];
  const git = (args) => {
    asked.push(args.join(' '));
    if (args.includes('-o')) return scripted.join('\n');
    if (args.some((arg) => arg.includes('node:test'))) return suites.join('\n');
    if (args.some((arg) => arg.includes('package(-lock)'))) return manifestReaders.join('\n');
    if (args.includes('--untracked')) return neighbours.join('\n');
    return importers.join('\n');
  };
  return { git, asked };
}

const realGit = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const thisRepository = testRelated.checkout([], realGit);
const selectionHere = (paths) => testRelated.nodeSelection(paths, realGit, ROOT, thisRepository);

test('a lockfile change runs the Node suites an npm script runs that read package files, and no others', () => {
  const { git, asked } = fakeRepo({
    suites: ['scripts/next-lint-glob.test.mjs', 'scripts/packed.test.mjs', 'scripts/other.test.mjs'],
    scripted: ['scripts/next-lint-glob.test.mjs', 'scripts/other.test.mjs', 'scripts/check-repo-hygiene.test.mjs'],
    manifestReaders: ['scripts/next-lint-glob.test.mjs', 'scripts/packed.test.mjs', '__tests__/jest-owned.test.ts'],
  });
  assert.deepEqual(nodeTests(['package-lock.json'], git), ['scripts/next-lint-glob.test.mjs']);
  assert.deepEqual(nodeTests(['package.json', 'docs/readme.md'], git), ['scripts/next-lint-glob.test.mjs']);
  assert.ok(asked.filter((call) => call.includes('-o')).every((call) => call.endsWith('-- package.json')), 'only npm scripts count');
});

test('changed code runs the Node suites that import it, by path or as a neighbour, or changed; package pins stay out', () => {
  const { git, asked } = fakeRepo({
    suites: ['scripts/check-corrections.test.mjs', 'scripts/own.test.mjs', 'tooling/x/rules.test.mjs'],
    importers: ['tooling/x/rules.test.mjs', '__tests__/jest.test.ts'],
    neighbours: ['scripts/check-corrections.test.mjs'],
  });
  assert.deepEqual(nodeTests(['scripts/check-corrections.mjs', 'scripts/own.test.mjs'], git),
    ['scripts/check-corrections.test.mjs', 'scripts/own.test.mjs', 'tooling/x/rules.test.mjs']);
  assert.ok(!asked.some((call) => call.includes('-o')), 'no package scan without a package file change');
});

test('neighbour imports are searched once per folder, in that folder only, untracked files included', () => {
  const asked = [];
  const git = (args) => { asked.push(args); return ''; };
  neighbourTests(['scripts/a.mjs', 'scripts/b.cjs', 'tooling/c.mjs', 'scripts/a.test.mjs'], git);
  assert.equal(asked.length, 2);
  const [scripts, tooling] = asked;
  assert.ok(scripts.includes('--untracked'));
  assert.ok(scripts.includes(':(glob)scripts/*.test.mjs') && !scripts.some((arg) => arg.includes('tooling')));
  const patterns = scripts.filter((arg, index) => scripts[index - 1] === '-e').map((pattern) => new RegExp(pattern));
  assert.ok(patterns.some((pattern) => pattern.test("import { x } from './a.mjs';")));
  assert.ok(patterns.some((pattern) => pattern.test("require('./b')")));
  assert.ok(!patterns.some((pattern) => pattern.test("import { x } from './ab.mjs';")));
  assert.ok(tooling.includes(':(glob)tooling/*.test.mjs'));
});

test('no Node suites means nothing to run', () => {
  const nothing = () => { throw Object.assign(new Error('exit 1'), { status: 1 }); };
  assert.deepEqual(nodeTests(['package-lock.json', 'src/a.ts'], nothing), []);
});

test('in this repository a new, changed or removed source file runs the suites that go through the source folders', () => {
  const suites = testRelated.sourceFolderTests(['src/utils/brandNew.ts'], realGit);
  for (const suite of ['accounts/hostAccessStartPoints', 'accounts/routeCapabilities', 'security/routeGuardDrift', 'frontend/partsClassNames', 'meta/noOrphanedTests']) {
    assert.ok(suites.includes(`__tests__/${suite}.test.ts`), suite);
  }
  assert.ok(!suites.includes('__tests__/process/windowsPrograms.test.ts'));
  assert.deepEqual(testRelated.sourceFolderTests(['docs/readme.md', 'scripts/release.mjs'], realGit), []);
});

test('in this repository a changed file outside src runs the suites of what imports it in src', () => {
  const suites = testRelated.testsBehindSources(['bin/process-tree.mjs'], realGit);
  assert.ok(suites.includes('__tests__/process/windowsPrograms.test.ts'), suites.join(', '));
  assert.deepEqual(testRelated.testsBehindSources(['src/utils/process/windowsPrograms.ts', '__tests__/process/windowsPrograms.test.ts'], realGit), []);
});

test('in this repository a lockfile change runs the reviewed pins and skips suites that need a build or packing', () => {
  const suites = selectionHere(['package-lock.json']).run;
  assert.ok(suites.includes('scripts/next-lint-glob.test.mjs'), suites.join(', '));
  assert.ok(suites.includes('scripts/typescript-versions.test.mjs'), suites.join(', '));
  assert.ok(suites.includes('scripts/published-dependencies.test.mjs'), suites.join(', '));
  assert.ok(!suites.includes('scripts/antigravity-cli-consumer.test.mjs'), 'it needs a build and a packed install');
});

test('in this repository a change to a script runs the suite beside it that imports it', () => {
  const suites = selectionHere(['scripts/test-related.mjs']).run;
  assert.ok(suites.includes('scripts/test-related.test.mjs'), suites.join(', '));
  assert.ok(!suites.includes('scripts/next-lint-glob.test.mjs'), 'package pins only run for package changes');
});

test('in this repository a release script or its stand-in runs the suite that starts release.mjs (#1999)', () => {
  for (const changed of ['scripts/npm-release.mjs', 'scripts/release-failure.mjs', 'scripts/fixtures/release-command-stubs.mjs']) {
    const suites = selectionHere([changed]).run;
    assert.ok(suites.includes('scripts/release-arguments.test.mjs'), `${changed}: ${suites.join(', ')}`);
  }
});

test('in this repository a change reaches the suites that load it further down, through createRequire or by reading a workflow', () => {
  for (const [changed, suite] of [
    ['tooling/eslint-plugin-flujo/rules/no-sync-fs.mjs', 'tooling/eslint-plugin-flujo/rules.test.mjs'],
    ['scripts/npm-release.mjs', 'scripts/smoke-file-locks.test.mjs'],
    ['scripts/verify-test-baseline.cjs', 'scripts/qualify-conversation-recovery.test.mjs'],
    ['.github/workflows/verify-full.yml', 'scripts/ci-suites.test.mjs'],
    ['.github/workflows/verify.yml', 'scripts/repository-checks.test.mjs'],
    ['.github/workflows/publish-npm.yml', 'scripts/release-supervisor.test.mjs'],
    ['.github/workflows/installer.yml', 'scripts/release-supervisor.test.mjs'],
    ['scripts/ci-node-binaries.json', 'scripts/smoke-container-image.test.mjs'],
    ['mcp-servers/embed-shared.mjs', 'scripts/flujo-drive.test.mjs'],
  ]) {
    const suites = selectionHere([changed]).run;
    assert.ok(suites.includes(suite), `${changed}: ${suites.join(', ')}`);
  }
});

const RUNS_IN_CI = `jobs:
  checks:
    steps:
      - run: npm ci
      - run: node --test tests/starts.test.mjs tests/helper.test.mjs tests/imports.test.mjs tests/unrelated.test.mjs
      - run: npm run build
      - run: node --test tests/packed.test.mjs
`;
const NODE_SUITE = "import test from 'node:test';\nimport path from 'node:path';\nimport { spawnSync } from 'node:child_process';\n";

/** A small git repository: a program with a library two imports down, and suites that reach it in different ways. */
function smallRepository(t) {
  const parent = tmpdir();
  const root = mkdtempSync(path.join(parent, 'flujo-test-related-'));
  t.after(() => {
    assert.equal(path.dirname(root), parent);
    rmSync(root, { recursive: true, force: true });
  });
  const files = {
    'package.json': '{ "scripts": {} }',
    '.github/workflows/verify.yml': RUNS_IN_CI,
    'tools/program.mjs': "import { step } from './step.mjs';\nstep();\n",
    'tools/step.mjs': "export { step } from './deep.mjs';\n",
    'tools/deep.mjs': 'export const step = () => {};\n',
    'tests/fixtures/preload.mjs': 'globalThis.stubbed = true;\n',
    'tests/fixtures/run-program.mjs': "import { spawnSync } from 'node:child_process';\nexport const run = () => spawnSync(process.execPath, ['tools/program.mjs']);\n",
    'tests/starts.test.mjs': `${NODE_SUITE}const program = new URL('../tools/program.mjs', import.meta.url);\nconst stubs = new URL('./fixtures/preload.mjs', import.meta.url).href;\ntest('it', () => spawnSync(process.execPath, ['--import', stubs, program]));\n`,
    'tests/helper.test.mjs': `${NODE_SUITE}import { run } from './fixtures/run-program.mjs';\ntest('it', () => run());\n`,
    'tests/imports.test.mjs': `${NODE_SUITE}import { step } from '../tools/step.mjs';\ntest('it', () => step());\n`,
    'tests/unrelated.test.mjs': `${NODE_SUITE}// Not tools/program.mjs.\nconst copy = (folder) => path.join(folder, 'program.mjs');\ntest('it', () => copy('elsewhere'));\n`,
    'tests/packed.test.mjs': `${NODE_SUITE}test('it', () => spawnSync('node', [path.join(process.cwd(), 'tools', 'program.mjs')]));\n`,
    'tests/nobody.test.mjs': `${NODE_SUITE}test('it', () => spawnSync('node', ['tools/program.mjs']));\n`,
    '__tests__/starts.test.ts': "import { spawnSync } from 'node:child_process';\nimport path from 'node:path';\nit('runs', () => { spawnSync('node', [path.join(process.cwd(), 'tools', 'program.mjs')]); });\n",
    'tests/wrapped.test.mjs': `${NODE_SUITE}import { step } from '../tools/program.mjs';\ntest('it', () => step());\n`,
    '__tests__/wrapper.test.ts': "import { spawnSync } from 'node:child_process';\nit('runs', () => { spawnSync(process.execPath, ['--test', 'tests/wrapped.test.mjs']); });\n",
    '__tests__/reads.test.ts': "import { readFileSync } from 'node:fs';\nit('reads', () => { readFileSync('.github/workflows/verify.yml'); });\n",
    '__tests__/other.test.ts': "it('adds', () => { expect(1 + 1).toBe(2); });\n",
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  git(['init', '--quiet']);
  git(['add', '--all']);
  return { root, git };
}

test('a change runs the suites that start a script using it, however deep, and names those CI prepares or never runs', (t) => {
  const { root, git } = smallRepository(t);
  assert.deepEqual(nodeTests(['tools/deep.mjs'], git, root), ['tests/helper.test.mjs', 'tests/imports.test.mjs', 'tests/starts.test.mjs']);
  assert.deepEqual(nodeTests(['tests/fixtures/preload.mjs'], git, root), ['tests/starts.test.mjs']);

  const { through, leftOut, wrappers } = testRelated.nodeSelection(['tools/deep.mjs'], git, root);
  assert.deepEqual(through.get('tests/starts.test.mjs'), ['tools/program.mjs', 'tools/step.mjs', 'tools/deep.mjs']);
  assert.deepEqual(leftOut, [
    { suite: 'tests/nobody.test.mjs', why: 'no CI job runs it, so nothing says what it needs', chain: ['tools/program.mjs', 'tools/step.mjs', 'tools/deep.mjs'] },
    { suite: 'tests/packed.test.mjs', why: 'CI runs "npm run build" first', chain: ['tools/program.mjs', 'tools/step.mjs', 'tools/deep.mjs'] },
  ]);
  assert.deepEqual([...wrappers], [['__tests__/wrapper.test.ts', ['tests/wrapped.test.mjs', 'tools/program.mjs', 'tools/step.mjs', 'tools/deep.mjs']]]);
  const printed = testRelated.describeStarted(through, leftOut).join('\n');
  assert.match(printed, /tests\/starts\.test\.mjs \(through tools\/program\.mjs > tools\/step\.mjs > tools\/deep\.mjs\)/);
  assert.match(printed, /NOT run: 2 more .*\n.*tests\/nobody.*\n.*tests\/packed\.test\.mjs \(CI runs "npm run build" first; through tools\/program\.mjs/);
});

test('Jest suites that start a script using a change run too, and app code alone starts no search', (t) => {
  const { root, git } = smallRepository(t);
  assert.deepEqual([...testRelated.startedJestTests(['tools/deep.mjs'], git, root).keys()].sort(), ['__tests__/wrapper.test.ts', '__tests__/starts.test.ts'].sort());
  assert.deepEqual([...testRelated.startedJestTests(['.github/workflows/verify.yml'], git, root).keys()], ['__tests__/reads.test.ts']);
  assert.equal(testRelated.startedJestTests(['src/app/page.tsx', 'docs/readme.md'], git, root).size, 0);
  assert.ok(testRelated.startedJestTests(['scripts/accounts-cli.mjs'], realGit, ROOT, thisRepository).has('__tests__/accounts/accountsCli.test.ts'));
});

test('a script the branch deleted or renamed still runs the suites that start it by its old path', (t) => {
  const { root, git } = smallRepository(t);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', 'one']);
  git(['mv', 'tools/program.mjs', 'tools/renamed.mjs']);
  rmSync(path.join(root, 'tests/fixtures/preload.mjs'));
  const removed = testRelated.removedPaths({ base: 'HEAD', git });
  assert.deepEqual(removed, ['tests/fixtures/preload.mjs', 'tools/program.mjs']);
  assert.deepEqual(changedPaths({ base: 'HEAD', git }), ['tools/renamed.mjs']);
  const { run, through } = testRelated.nodeSelection(['tools/renamed.mjs', ...removed], git, root);
  assert.deepEqual(run, ['tests/helper.test.mjs', 'tests/nobody.test.mjs', 'tests/starts.test.mjs', 'tests/wrapped.test.mjs']);
  assert.deepEqual(through.get('tests/helper.test.mjs'), ['tests/fixtures/run-program.mjs', 'tools/program.mjs']);
  assert.ok(testRelated.startedJestTests(removed, git, root).has('__tests__/starts.test.ts'));
});

test('in this repository a suite that needs a build is named, not started, when a script it starts changed', () => {
  const suite = 'scripts/persona-goal-acceptance/terminal-fixture.test.mjs';
  const { run, leftOut } = selectionHere(['scripts/persona-goal-acceptance/browser-observer.cjs']);
  assert.ok(!run.includes(suite), run.join(', '));
  assert.equal(leftOut.find((item) => item.suite === suite)?.why, 'CI runs "npm run build:mcp" first');
});

test('partitionRunnableJestTests omits unset opt-in suites and includes them when their env settings are active (#1754)', () => {
  const winRoot = 'C:\\repo';
  const endurance = 'C:\\repo\\__tests__\\enduringAgents\\goalEnduranceAcceptance.test.ts';
  const ordinary = 'C:\\repo\\__tests__\\model\\codexAdapter.test.ts';
  const emptyOrdinary = 'C:\\repo\\__tests__\\model\\brokenEmptySuite.test.ts';

  const unset = partitionRunnableJestTests([endurance, ordinary, emptyOrdinary], {
    root: winRoot,
    env: {},
    platform: 'win32',
  });
  assert.deepEqual(unset.runnable, [ordinary, emptyOrdinary]);
  assert.deepEqual(unset.skipped.map((item) => item.suite), ['__tests__/enduringAgents/goalEnduranceAcceptance.test.ts']);

  const enabled = partitionRunnableJestTests([endurance, ordinary], {
    root: winRoot,
    env: { PERSONA_GOAL_ENDURANCE_PHASE: 'bootstrap' },
    platform: 'win32',
  });
  assert.deepEqual(enabled.runnable, [endurance, ordinary]);
  assert.deepEqual(enabled.skipped, []);

  const posixSkipped = partitionRunnableJestTests(
    ['/repo/__tests__/mcp/sandboxShutdownPaths.test.ts', '/repo/__tests__/mcp/bashNpmRunEnv.test.ts'],
    { root: '/repo', env: {}, platform: 'linux' },
  );
  assert.deepEqual(posixSkipped.runnable, ['/repo/__tests__/mcp/sandboxShutdownPaths.test.ts']);
  assert.deepEqual(posixSkipped.skipped.map((item) => item.suite), ['__tests__/mcp/bashNpmRunEnv.test.ts']);

  const agyLocal = partitionRunnableJestTests(
    ['/repo/__tests__/model/antigravityCliIntegration.test.ts'],
    { root: '/repo', env: { FLUJO_TEST_AGY: '/tmp/agy' }, platform: 'linux' },
  );
  assert.deepEqual(agyLocal.runnable, ['/repo/__tests__/model/antigravityCliIntegration.test.ts']);
  assert.deepEqual(agyLocal.skipped, []);
});

test('a change to codexAdapter skips opt-in acceptance/live suites unless enabled, keeping ordinary suites (#1754)', () => {
  const covering = directTests(['src/backend/services/model/adapters/codexAdapter.ts'], realGit);
  assert.ok(covering.includes('__tests__/enduringAgents/goalEnduranceAcceptance.test.ts'));
  assert.ok(covering.includes('__tests__/enduringAgents/goalAcceptance.test.ts'));
  assert.ok(covering.includes('__tests__/model/codexAdapter.test.ts'));

  const unset = partitionRunnableJestTests(covering, { env: {}, platform: 'win32' });
  assert.ok(!unset.runnable.includes('__tests__/enduringAgents/goalEnduranceAcceptance.test.ts'));
  assert.ok(!unset.runnable.includes('__tests__/enduringAgents/goalAcceptance.test.ts'));
  assert.ok(!unset.runnable.includes('__tests__/model/codexOrdinary.live.test.ts'));
  assert.ok(!unset.runnable.includes('__tests__/model/codexUserInput.live.test.ts'));
  assert.ok(unset.runnable.includes('__tests__/model/codexAdapter.test.ts'));

  const withEndurance = partitionRunnableJestTests(covering, {
    env: { PERSONA_GOAL_ENDURANCE_PHASE: 'recover' },
    platform: 'win32',
  });
  assert.ok(withEndurance.runnable.includes('__tests__/enduringAgents/goalEnduranceAcceptance.test.ts'));
});

test('OPT_IN_JEST_SUITES stays in sync with every whole-file conditionally skipped Jest suite in __tests__/', () => {
  const registered = OPT_IN_JEST_SUITES.map((entry) => entry.file);
  assert.equal(new Set(registered).size, registered.length, 'OPT_IN_JEST_SUITES must not contain duplicates');
  for (const file of registered) {
    assert.ok(existsSync(path.join(ROOT, file)), `OPT_IN_JEST_SUITES entry no longer exists: ${file}`);
  }
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.test\.tsx?$/.test(entry.name) ? [path.relative(ROOT, full).replaceAll('\\', '/')] : [];
  });
  const wholeFileGated = walk(path.join(ROOT, '__tests__')).filter((file) => {
    const source = readFileSync(path.join(ROOT, file), 'utf8');
    if (!/(?:describe|it|test)\.skip\b/.test(source)) return false;
    const hasTopLevelUnconditional = /^(?:describe|it|test)(?:\.each)?\s*\(/m.test(source);
    const hasAnyUnconditionalCase = /^\s*(?:it|test)(?:\.each)?\s*\(/m.test(source);
    return !(hasTopLevelUnconditional && hasAnyUnconditionalCase);
  });
  const missing = wholeFileGated.filter((file) => !registered.includes(file));
  assert.deepEqual(missing, [], `Register whole-file opt-in/platform-gated suites in OPT_IN_JEST_SUITES: ${missing.join(', ')}`);
});

test('every OPT_IN_JEST_SUITES entry toggles on and off with its documented env or platform', () => {
  const cases = [
    ['__tests__/approvals/realShell.test.ts', {}, 'linux', 'win32'],
    ['__tests__/enduringAgents/goalAcceptance.test.ts', { PERSONA_GOAL_ACCEPTANCE_MODE: 'offline' }, 'linux', 'linux'],
    ['__tests__/enduringAgents/goalEnduranceAcceptance.test.ts', { PERSONA_GOAL_ENDURANCE_PHASE: 'bootstrap' }, 'linux', 'linux'],
    ['__tests__/enduringAgents/memoryScanPerf.test.ts', { FLUJO_PERF_TESTS: '1' }, 'linux', 'linux'],
    ['__tests__/enduringAgents/memorySemanticRecallPerf.test.ts', { FLUJO_PERF_TESTS: '1' }, 'linux', 'linux'],
    ['__tests__/fleet/machines/runpodLive.test.ts', { FLUJO_RUNPOD_LIVE_KEY_FILE: '/tmp/runpod.key' }, 'linux', 'linux'],
    ['__tests__/flow/nativeOriginalHost.live.test.ts', { FLUJO_LIVE_CODEX_ORIGINAL_RECEIPT: '/tmp/r.json' }, 'linux', 'linux'],
    ['__tests__/mcp/isolatedMcpContainerSource.test.ts', { FLUJO_RUN_ISOLATION_SOURCE_PROBE: '1' }, 'linux', 'linux'],
    ['__tests__/model/antigravityCliIntegration.test.ts', { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }, 'linux', 'linux'],
    ['__tests__/model/codexAppServerProcess.live.test.ts', { FLUJO_LIVE_CODEX_PATH: '/bin/codex', FLUJO_LIVE_CODEX_HOME: '/tmp/h', FLUJO_LIVE_CODEX_RECEIPT: '/tmp/r.json' }, 'linux', 'linux'],
    ['__tests__/model/codexNativeQualification.live.test.ts', { FLUJO_LIVE_CODEX_CATALOG: '/tmp/c.json', FLUJO_LIVE_CODEX_RECEIPT: '/tmp/r.json' }, 'linux', 'linux'],
    ['__tests__/model/codexOrdinary.live.test.ts', { FLUJO_CODEX_ORDINARY_ACCEPTANCE: '1', FLUJO_CODEX_ORDINARY_ACCEPTANCE_ROOT: '/tmp/root' }, 'linux', 'linux'],
    ['__tests__/model/codexUserInput.live.test.ts', { FLUJO_CODEX_USER_INPUT_ACCEPTANCE: '1', FLUJO_CODEX_USER_INPUT_ACCEPTANCE_ROOT: '/tmp/root' }, 'linux', 'linux'],
    ['__tests__/model/conversationRecovery.live.test.ts', { FLUJO_RECOVERY_ACCEPTANCE: '1', FLUJO_RECOVERY_ACCEPTANCE_ROOT: '/tmp/root' }, 'linux', 'linux'],
    ['__tests__/mcp/sandboxShutdownPaths.test.ts', {}, 'linux', 'win32'],
    ['__tests__/mcp/bashNpmRunEnv.test.ts', {}, 'win32', 'linux'],
  ];
  assert.deepEqual(cases.map(([file]) => file).sort(), OPT_IN_JEST_SUITES.map((entry) => entry.file).sort());
  for (const [file, enabledEnv, enabledPlatform, disabledPlatform] of cases) {
    const disabled = partitionRunnableJestTests([file], { root: '/repo', env: {}, platform: disabledPlatform });
    assert.deepEqual(disabled.runnable, [], `${file} should be skipped when disabled`);
    assert.equal(disabled.skipped.length, 1, `${file} should report skip reason`);
    const enabled = partitionRunnableJestTests([file], { root: '/repo', env: enabledEnv, platform: enabledPlatform });
    assert.deepEqual(enabled.runnable, [file], `${file} should run when enabled`);
    assert.deepEqual(enabled.skipped, []);
  }
});
