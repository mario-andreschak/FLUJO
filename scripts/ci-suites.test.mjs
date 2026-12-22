import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { suitesInCi, whyNotHere } from './ci-suites.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

test('this repository: release suites run in a plain checkout, packed and built ones do not', () => {
  const folder = path.join(ROOT, '.github', 'workflows');
  const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const suites = suitesInCi(readdirSync(folder).map((name) => readFileSync(path.join(folder, name), 'utf8')), scripts);
  for (const name of ['release-arguments', 'image-release', 'bootstrap-launcher', 'local-instance', 'packaged-acceptance', 'test-related']) {
    assert.equal(whyNotHere(`scripts/${name}.test.mjs`, suites), null, name);
  }
  for (const name of ['antigravity-cli-consumer', 'bash-ends-started-programs', 'persona-browser-acceptance/environment']) {
    assert.match(whyNotHere(`scripts/${name}.test.mjs`, suites) ?? '', /^CI runs ".+" first$/, name);
  }
});
