import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  JOBS, LEFT_OUT, LINTED_FOLDERS, MAX_LINTED_FILES, NARROWED, WHEN_CHANGED, WORKFLOW, describeFailures, lintedFolders, plannedChecks, checkedSuites,
  runChecks, withThisNode, workflowCommands,
} from './repository-checks.mjs';
import { lintScope } from './test-related.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const workflow = readFileSync(`${ROOT}${WORKFLOW}`, 'utf8');
const commandsOf = (checks) => checks.map((check) => check.command);

const FAKE = `
jobs:
  lint:
    steps:
      - run: npm ci --include=dev
      - run: npm run lint:all
      - name: Two at once
        run: npm run check:hotspots && npm run check:boundaries
      - run: |
          # a comment
          npm run check:new-thing
  workflow-contract:
    steps:
      - run: node --test scripts/a.test.mjs
  test:
    steps:
      - run: npm run test:ci
`;

test('reads every command of the lint and workflow-contract jobs, splitting && chains and multi-line steps', () => {
  assert.deepEqual(workflowCommands(FAKE), [
    'npm ci --include=dev', 'npm run lint:all', 'npm run check:hotspots', 'npm run check:boundaries',
    'npm run check:new-thing', 'node --test scripts/a.test.mjs',
  ]);
});

test('a check CI gains later runs before merging too, and slow jobs are left out', () => {
  const planned = commandsOf(plannedChecks(FAKE, []));
  assert.deepEqual(planned, ['npm run check:hotspots', 'npm run check:boundaries', 'npm run check:new-thing', 'node --test scripts/a.test.mjs']);
});

test('ESLint runs on the changed files and their importers only, and not at all when none can be linted', () => {
  const [lint] = plannedChecks(FAKE, ['src/a.ts', 'docs/b.md', 'scripts/c.mjs', '__tests__/d.test.tsx'], { importers: ['src/uses-a.ts', 'src/a.ts'] });
  assert.equal(lint.label, 'ESLint on the changed files and their importers');
  assert.deepEqual(lint.argv.slice(2), ['--max-warnings=0', '--no-warn-ignored', 'src/a.ts', 'scripts/c.mjs', '__tests__/d.test.tsx', 'src/uses-a.ts']);
  assert.ok(!commandsOf(plannedChecks(FAKE, ['docs/b.md'])).some((command) => command.includes('eslint') || command.includes('lint:all')));
});

test('the narrowed ESLint run and its importer search cover exactly the folders lint:all lints', () => {
  const packageJson = JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8'));
  assert.deepEqual(LINTED_FOLDERS, lintedFolders(packageJson));
  assert.ok(LINTED_FOLDERS.includes('bin'));
  const changed = LINTED_FOLDERS.map((folder) => `${folder}/changed.mjs`);
  assert.deepEqual(plannedChecks(FAKE, [...changed, 'docs/x.mjs'])[0].argv.slice(4), changed);
  const calls = [];
  lintScope({ mergeBase: 'abc', paths: ['bin/a.mjs'], git: (args) => { calls.push(args); return ''; } });
  assert.deepEqual(calls[1].slice(calls[1].indexOf('--') + 1), LINTED_FOLDERS);
  assert.deepEqual(lintedFolders({ scripts: { 'lint:all': 'eslint src bin --max-warnings=0' } }), ['src', 'bin']);
  assert.throws(() => lintedFolders({ scripts: { 'lint:all': 'node lint.mjs' } }), /must be `eslint <folders> <options>`/);
});

test('the whole repository is linted, as CI does, when a narrow run could miss what CI catches', () => {
  const whole = (paths, lint) => plannedChecks(FAKE, paths, lint).find((check) => check.command === 'npm run lint:all')?.label;
  assert.match(whole(['eslint.config.mjs']), /lint setup changed/);
  assert.match(whole(['tooling/eslint-plugin-flujo/rules/x.mjs']), /lint setup changed/);
  assert.match(whole(['package-lock.json']), /lint setup changed/);
  assert.match(whole(['src/new.ts'], { removed: ['src/old.ts'] }), /deleted or renamed/);
  assert.match(whole(Array.from({ length: MAX_LINTED_FILES + 1 }, (_, index) => `src/f${index}.ts`)), /301 files/);
  assert.equal(whole(['src/a.ts', 'package.json']), undefined);
});

test('a step this script cannot run the way CI does stops it with what to change', () => {
  const job = (step) => `jobs:\n  lint:\n    steps:\n${step}\n  workflow-contract:\n    steps: []\n`;
  assert.throws(() => workflowCommands(job('      - run: npm test\n        working-directory: app')), /uses "working-directory".*npm script/);
  assert.throws(() => workflowCommands(job('      - run: npm test\n        env:\n          A: b')), /uses "env"/);
  for (const command of ['FOO=1 npm run x', 'cd app', 'npm run a || true', 'npm run a | tee log', 'npm run a; npm run b', 'npm run ${{ matrix.check }}']) {
    assert.throws(() => workflowCommands(job(`      - run: ${JSON.stringify(command)}`)), /shell syntax/, command);
  }
});

test('npm run checks use the Node running this script, whatever the PATH key is called', () => {
  const execPath = path.join(path.sep, 'node22', 'node');
  assert.equal(withThisNode({ Path: 'x' }, execPath).Path, `${path.dirname(execPath)}${path.delimiter}x`);
  assert.equal(withThisNode({}, execPath).PATH, path.dirname(execPath));
});

test('the lint scope lists deleted files and the files importing a changed one', () => {
  const calls = [];
  const git = (args) => {
    calls.push(args);
    if (args[0] === 'diff') return 'src/old.ts\n';
    return 'src/uses-a.ts\n';
  };
  assert.deepEqual(lintScope({ mergeBase: 'abc', paths: ['src/lib/a.ts', 'docs/x.md'], git }), { removed: ['src/old.ts'], importers: ['src/uses-a.ts'] });
  assert.deepEqual(calls[0], ['diff', '--name-only', '--no-renames', '--diff-filter=D', 'abc']);
  assert.ok(calls[1].includes('src') && calls[1].join(' ').includes('lib/a'));
  assert.deepEqual(lintScope({ mergeBase: 'abc', paths: ['docs/x.md'], git: () => '' }), { removed: [], importers: [] });
});

test('the route check runs only when an API route or its inventory changed', () => {
  assert.ok(!commandsOf(plannedChecks(FAKE, ['src/backend/x.ts'])).includes('npm run check:routes'));
  assert.ok(commandsOf(plannedChecks(FAKE, ['src/app/api/flows/route.ts'])).includes('npm run check:routes'));
  assert.ok(commandsOf(plannedChecks(FAKE, ['src/app/v1/chat/conversations/[conversationId]/search/route.ts'])).includes('npm run check:routes'), 'not every route is under api/');
  assert.ok(commandsOf(plannedChecks(FAKE, ['docs/api-reference/routes.md'])).includes('npm run check:routes'));
  assert.ok(commandsOf(plannedChecks(FAKE, [], { removed: ['src/app/api/flows/route.ts'] })).includes('npm run check:routes'), 'a deleted route leaves the list out of date too');
});

test('code that no longer fits its types is caught before merging, whichever file made it wrong (#1984)', () => {
  const typechecks = (paths, lint) => commandsOf(plannedChecks(workflow, paths, lint)).includes('npm run typecheck');
  for (const file of ['src/a.ts', '__tests__/flow/callerToolsInRuns.test.ts', 'src/frontend/b.tsx', 'scripts/anthropic-stand-in.mjs', 'tsconfig.json', 'package-lock.json']) {
    assert.ok(typechecks([file]), file);
  }
  assert.ok(typechecks([], { removed: ['src/gone.ts'] }), 'a deleted file breaks the ones that still import it');
  assert.ok(!typechecks(['docs/npm-release.md', '.github/workflows/verify.yml']));
  assert.ok(YAML.parse(workflow).jobs.typecheck.steps.some((step) => step.run === 'npm run typecheck'), 'CI runs the same command');
});

test('a change to any JSON file that TypeScript imports is type checked too', () => {
  const imports = execFileSync('git', ['grep', '-oE', "from +['\"][^'\"]+[.]json['\"]", '--', 'src/*.ts', 'src/*.tsx', '__tests__/*.ts', '__tests__/*.tsx'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(Boolean).map((line) => /^([^:]+):from +['"](.+)['"]$/.exec(line).slice(1));
  const files = new Set(imports.map(([importer, name]) => (name.startsWith('@/') ? `src/${name.slice(2)}` : path.posix.join(path.posix.dirname(importer), name))));
  assert.ok(files.has('src/shared/snapshotTransfer.json') && files.has('githubpages/oauth/client-metadata.json'), 'the search finds them');
  for (const file of files) assert.ok(commandsOf(plannedChecks(workflow, [file])).includes('npm run typecheck'), file);
});

test('a renamed or removed CI job fails with what to change, instead of silently running nothing', () => {
  assert.throws(() => workflowCommands('jobs:\n  lint:\n    steps: []\n'), /no "workflow-contract" job.*Update JOBS/);
});

test('the Node suites the checks run are known, so the tests after them do not run those again', () => {
  const suites = checkedSuites(plannedChecks(workflow, []));
  assert.ok(suites.includes('scripts/workflow-contract.test.mjs'), suites.join(', '));
  assert.ok(suites.every((suite) => /\.test\.mjs$/.test(suite)), suites.join(', '));
});

test('the list follows the real CI workflow: the checks that turned main red run, and every left-out command is still in it', () => {
  const commands = workflowCommands(workflow);
  const planned = commandsOf(plannedChecks(workflow, ['src/app/api/flows/route.ts']));
  for (const check of ['npm run check:hotspots', 'npm run check:boundaries', 'npm run check:corrections', 'npm run check:repo-hygiene',
    'npm run lint:ratchet', 'npm run check:routes', 'npm run check:browser-checks', 'npm run test:dependency-glob']) {
    assert.ok(planned.includes(check), `${check} must run before merging`);
  }
  assert.ok(planned.some((command) => command.startsWith('node --test ') && command.includes('scripts/workflow-contract.test.mjs')));
  for (const { command } of [...LEFT_OUT, ...NARROWED]) {
    assert.ok(commands.some((ci) => ci === command || ci.startsWith(`${command} `)), `"${command}" is no longer in the ${JOBS.join(' or ')} job; remove it from scripts/repository-checks.mjs`);
  }
  for (const { command } of WHEN_CHANGED) assert.ok(!commands.includes(command), `${command} is now a CI step of its own; remove it from WHEN_CHANGED`);
});

test('a failure names the check and the command that fixes it, in plain words', async () => {
  const lines = [];
  const checks = [
    { label: 'npm run check:hotspots', command: 'npm run check:hotspots', fix: 'run `npm run check:hotspots -- --write`' },
    { label: 'npm run check:boundaries', command: 'npm run check:boundaries', fix: 'unused' },
  ];
  const run = async (check) => ({ ...check, ok: check.command !== 'npm run check:hotspots', output: 'src/big.ts 900 -> 800\n', seconds: 0.4 });
  const failed = await runChecks(checks, { run, log: (line) => lines.push(line), parallel: 2 });
  assert.equal(failed, 1);
  const text = lines.join('\n');
  assert.match(text, /FAILED npm run check:hotspots/);
  assert.match(text, /ok {5}npm run check:boundaries/);
  assert.match(text, /--- npm run check:hotspots ---\nsrc\/big\.ts 900 -> 800/);
  assert.match(text, /1 repository check\(s\) CI runs on every pull request failed[\s\S]*- npm run check:hotspots\n {2}run `npm run check:hotspots -- --write`/);
  assert.deepEqual(describeFailures([]), []);
  assert.match(describeFailures([checks[0]], ['scripts/new.test.mjs']).at(-1), /1 new file\(s\) are not added to git yet \(scripts\/new\.test\.mjs\).*`git add`/);
});

test('every check CI runs today has its own fix, not the generic advice', () => {
  for (const check of plannedChecks(workflow, ['src/app/api/flows/route.ts', 'src/a.ts'])) {
    assert.doesNotMatch(check.fix, /^Read the message above/, `${check.command} needs an entry in FIXES`);
  }
});
