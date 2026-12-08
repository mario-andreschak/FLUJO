import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  JOBS, LEFT_OUT, NARROWED, WHEN_CHANGED, WORKFLOW, describeFailures, plannedChecks, runChecks, workflowCommands,
} from './repository-checks.mjs';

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

test('ESLint runs on the changed files only, and not at all when none can be linted', () => {
  const [lint] = plannedChecks(FAKE, ['src/a.ts', 'docs/b.md', 'scripts/c.mjs', '__tests__/d.test.tsx']);
  assert.equal(lint.label, 'ESLint on the changed files');
  assert.deepEqual(lint.argv.slice(2), ['--max-warnings=0', '--no-warn-ignored', 'src/a.ts', 'scripts/c.mjs', '__tests__/d.test.tsx']);
  assert.ok(!commandsOf(plannedChecks(FAKE, ['docs/b.md'])).some((command) => command.includes('eslint')));
});

test('the route check runs only when an API route or its inventory changed', () => {
  assert.ok(!commandsOf(plannedChecks(FAKE, ['src/backend/x.ts'])).includes('npm run check:routes'));
  assert.ok(commandsOf(plannedChecks(FAKE, ['src/app/api/flows/route.ts'])).includes('npm run check:routes'));
  assert.ok(commandsOf(plannedChecks(FAKE, ['docs/api-reference/routes.md'])).includes('npm run check:routes'));
});

test('a renamed or removed CI job fails with what to change, instead of silently running nothing', () => {
  assert.throws(() => workflowCommands('jobs:\n  lint:\n    steps: []\n'), /no "workflow-contract" job.*Update JOBS/);
});

test('the list follows the real CI workflow: the checks that turned main red run, and every left-out command is still in it', () => {
  const commands = workflowCommands(workflow);
  const planned = commandsOf(plannedChecks(workflow, ['src/app/api/flows/route.ts']));
  for (const check of ['npm run check:hotspots', 'npm run check:boundaries', 'npm run check:corrections', 'npm run check:repo-hygiene',
    'npm run lint:ratchet', 'npm run check:routes', 'npm run test:dependency-glob']) {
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
