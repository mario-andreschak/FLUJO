import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { suitesInCi, whyNotHere } from './ci-suites.mjs';
import { testsRunBy } from './script-references.mjs';
import { checkout } from './test-related.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });

/** The files of this repository, and the suites its workflows run: all of them, or only the named ones. */
function thisRepository(workflows = readdirSync(path.join(ROOT, '.github', 'workflows'))) {
  const repository = checkout([], git);
  const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const suites = suitesInCi(workflows.map((name) => readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8')), scripts,
    { exists: repository.exists, testsRunBy: (script) => testsRunBy(script, repository) });
  return { suites, files: git(['ls-files']).split('\n').filter((file) => file && repository.exists(file)) };
}
const job = (steps, settings = '') => `jobs:\n  one:\n${settings}    steps:\n${steps.map((step) => `      - ${step}\n`).join('')}`;

test('a suite runs here when any CI job runs it in a plain checkout, npm scripts included', () => {
  const suites = suitesInCi([
    job(['uses: actions/checkout@v7', 'run: npm ci', 'run: npm run test:checks', 'run: npm run build', 'run: node --test scripts/late.test.mjs scripts/both.test.mjs']),
    job(['run: node --test scripts/both.test.mjs']),
  ], { 'test:checks': 'node --test scripts/early.test.mjs' });
  assert.deepEqual([...suites], [['scripts/early.test.mjs', null], ['scripts/late.test.mjs', 'CI runs "npm run build" first'], ['scripts/both.test.mjs', null]]);
});

test('downloads, Docker, browsers and secrets count as preparation; a name that is not run does not count at all', () => {
  const why = (steps, settings) => whyNotHere('scripts/a.test.mjs', suitesInCi([job([...steps, 'run: node --test scripts/a.test.mjs'], settings)], {}));
  assert.equal(why(['run: npm ci']), null);
  assert.match(why(['uses: actions/download-artifact@v8']), /download-artifact/);
  assert.match(why(['uses: docker/setup-buildx-action@v4']), /docker/);
  assert.match(why(['run: npx playwright install --with-deps chromium']), /playwright/);
  assert.match(why([], '    services:\n      db: { image: postgres }\n'), /container/);
  assert.match(why([], '    env:\n      KEY: ${{ secrets.KEY }}\n'), /secret/);
  assert.match(whyNotHere('scripts/a.test.mjs', suitesInCi([job(["run: echo 'scripts/a.test.mjs'"])], {})), /no CI job runs it/);
});

test('suites are found in a checkout folder of their own, on continued lines, behind chained npm scripts and in a script CI starts', () => {
  const exists = (file) => /^scripts\/[a-e]\.test\.mjs$/.test(file);
  const suites = suitesInCi([
    job(['run: node --test --test-concurrency=1 ../tools/scripts/a.test.mjs', 'run: |\n          node --test \\\n            scripts/b.test.mjs', 'run: npm run both', 'run: node scripts/check.mjs out']),
  ], { both: 'npm run lint && node --test scripts/c.test.mjs && npm run more', more: 'npm run both; node --test scripts/d.test.mjs', lint: 'eslint src' },
  { exists, testsRunBy: (script) => (script === 'scripts/check.mjs' ? ['scripts/e.test.mjs'] : []) });
  assert.deepEqual([...suites], ['a', 'b', 'c', 'd', 'e'].map((name) => [`scripts/${name}.test.mjs`, null]));
});

test('a secret counts wherever the workflow sets it, and a build inside a chained npm script counts for what follows it', () => {
  const run = 'run: node --test scripts/a.test.mjs';
  const why = (text, npmScripts = {}) => whyNotHere('scripts/a.test.mjs', suitesInCi([text], npmScripts));
  assert.match(why(`env:\n  KEY: \${{ secrets.KEY }}\n${job([run])}`), /secret/);
  assert.match(why(job(['run: KEY=${{ secrets.KEY }} node --test scripts/a.test.mjs'])), /secret/);
  assert.match(why(job(['run: npm run all']), { all: 'npm run build && node --test scripts/a.test.mjs' }), /^CI runs "npm run all" first$/);
});

test('a pull request or a full run runs every test of a script, so none can go stale unnoticed', () => {
  const { suites, files } = thisRepository(['verify.yml', 'verify-full.yml']);
  const forgotten = files.filter((file) => /\.test\.[cm]?js$/.test(file) && !suites.has(file));
  assert.deepEqual(forgotten, [], 'Add them to "test:checks" in package.json, or to a workflow when they need a build, a browser or Docker.');
});

test('this repository: release suites run in a plain checkout, packed and built ones do not', () => {
  const { suites } = thisRepository();
  for (const name of ['release-arguments', 'image-release', 'bootstrap-launcher', 'local-instance', 'packaged-acceptance', 'test-related', 'export-worker-payload', 'validate-scorecard', 'scorecard-ci-contract']) {
    assert.equal(whyNotHere(`scripts/${name}.test.mjs`, suites), null, name);
  }
  for (const name of ['antigravity-cli-consumer', 'bash-ends-started-programs', 'programs-end-with-flujo', 'persona-browser-acceptance/environment']) {
    assert.match(whyNotHere(`scripts/${name}.test.mjs`, suites) ?? '', /^CI runs ".+" first$/, name);
  }
});
