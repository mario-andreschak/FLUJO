import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { PERSONA_CLEANUP_TEST_FILES, ISOLATED_TEST_FILES } from '../jest.testMatch.mjs';
import { assertRequiredCheckWorkflow, REQUIRED_SUITES } from './required-check-workflow.mjs';
import { assertWorkflowContract } from './workflow-contract.mjs';
const directory = new URL('../.github/workflows/', import.meta.url);
const actual = () => YAML.parse(fs.readFileSync(new URL('verify.yml', directory), 'utf8'));
const step = (value, job, command) => value.jobs[job].steps.find(item => item.run?.includes(command));
const drop = (value, job, command) => { value.jobs[job].steps = value.jobs[job].steps.filter(item => item !== step(value, job, command)); };
test('genuine main integration checks and manual broad workflow agree', () => {
  assertRequiredCheckWorkflow(actual());
  const files = Object.fromEntries(fs.readdirSync(directory).filter(file => /\.ya?ml$/.test(file)).map(file => [file, YAML.parse(fs.readFileSync(new URL(file, directory), 'utf8'))]));
  assertWorkflowContract(files);
});
for (const [label, mutate] of [
  ['extra status-only job', value => { value.jobs.other = structuredClone(value.jobs.verification); }],
  ['verification that waits for a machine after its run was cancelled', value => { value.jobs.verification.if = 'always()'; }],
  ['skipped prerequisite', value => { value.jobs.test.if = 'false'; }],
  ['renamed check', value => { value.jobs.verification.name = 'optional'; }],
  ['tolerated failure', value => { value.jobs.verification['continue-on-error'] = true; }],
  ['omitted prerequisite', value => { value.jobs.verification.needs.pop(); }],
  ['status-only aggregate', value => { value.jobs.verification.steps.at(-1).run = 'echo success'; }],
  ['a test part that is left out', value => { value.jobs['test-part'].strategy.matrix.part.pop(); }],
  ['parts cut for more machines than there are', value => { step(value, 'test-part', 'test:ci').run = 'npm run test:ci -- --shard=${{ matrix.part }}/5'; }],
  ['a part that runs only some suites', value => { step(value, 'test-part', 'test:ci').run += ' __tests__/flow'; }],
  ['a part that stops when another one failed', value => { value.jobs['test-part'].strategy['fail-fast'] = true; }],
  ['a part whose failed tests are not judged', value => { drop(value, 'test-part', 'verify:test-baseline'); }],
  ['a part that hides its failed tests', value => { step(value, 'test-part', 'verify:test-baseline')['continue-on-error'] = true; }],
  ['a part that does not keep its results', value => { value.jobs['test-isolated-part'].steps = value.jobs['test-isolated-part'].steps.filter(item => !item.uses?.startsWith('actions/upload-artifact@')); }],
  ['another command that may fail', value => { step(value, 'test-part', 'build:mcp')['continue-on-error'] = true; }],
  ['a joining job that GitHub skips when a part fails', value => { delete value.jobs.test.if; }],
  ['a joining job that never waits for its parts', value => { value.jobs.test.needs = 'lint'; }],
  ['a joining job that ignores a failed part', value => { drop(value, 'test', 'PARTS_RESULT'); }],
  ['a step that moves results under a name release-failure.mjs does not know', value => { value.jobs.test.steps.find(item => item.uses?.startsWith('actions/download-artifact@')).name = 'Download'; }],
  ['a joining job that expects fewer parts', value => { step(value, 'test-isolated', '--parts=3').run = step(value, 'test-isolated', '--parts=3').run.replace('--parts=3', '--parts=2'); }],
  ['a joining job that tolerates a lost suite', value => { step(value, 'test', '--parts=4')['continue-on-error'] = true; }],
  ['a joining job that does not count the tests', value => { drop(value, 'test', '--parts=4'); }],
  ['a gate that does not wait for the test parts', value => { value.jobs.verification.needs = value.jobs.verification.needs.filter(id => id !== 'test-part'); }],
  ['no real scanner', value => { value.jobs.codeql.steps.pop(); }],
  ['filtered PR', value => { value.on.pull_request = { paths: ['src/**'] }; }],
  ['unrelated PR base', value => { value.on.pull_request.branches = ['feature']; }],
  ['intermediate PRs', value => { value.on.pull_request = null; }],
  ['filtered main push', value => { value.on.push.paths = ['src/**']; }],
  ['gate that does not wait for the container smoke', value => { value.jobs.verification.needs = value.jobs.verification.needs.filter(id => id !== 'container-smoke'); }],
  ['removed container smoke job', value => { delete value.jobs['container-smoke']; }],
  ['skipped container smoke job', value => { value.jobs['container-smoke'].if = 'false'; }],
  ['tolerated container smoke', value => { value.jobs['container-smoke'].steps.find(step => step.run?.includes('smoke-container-image.mjs'))['continue-on-error'] = true; }],
]) test('reject ' + label, () => { const value = actual(); mutate(value); assert.throws(() => assertRequiredCheckWorkflow(value)); });

test('every critical suite exists, is named once and belongs to the stage that must run it', () => {
  const isolated = new Set(ISOLATED_TEST_FILES);
  const all = Object.values(REQUIRED_SUITES).flat();
  assert.equal(new Set(all).size, all.length);
  for (const file of all) assert.ok(fs.existsSync(new URL(`../${file}`, import.meta.url)), `${file} is gone: put the suite that replaced it into requiredSuites in test-baseline.json`);
  assert.deepEqual(REQUIRED_SUITES.ci.filter(file => isolated.has(file)), []);
  assert.deepEqual(REQUIRED_SUITES.isolated.filter(file => !isolated.has(file)), []);
  for (const file of PERSONA_CLEANUP_TEST_FILES) assert.ok(REQUIRED_SUITES.isolated.includes(file), `a release waits for ${file}`);
  assert.ok(REQUIRED_SUITES.ci.length >= 63 && REQUIRED_SUITES.isolated.length >= 6, 'the list of critical suites only grows; name a replacement instead of removing one, and raise these numbers when you add one');
});

const MAIN_CHECKS = /Main-check concurrency: /;
const BY_NUMBER = "(github.event_name == 'pull_request' && format('pull request {0}', github.event.pull_request.number)) ||";
const RELEASE_SAFE_GROUP = "verify-${{ github.workflow }}-${{ (github.event_name == 'pull_request' && format('pull request {0}', github.event.pull_request.number)) || ((github.event_name != 'push' || github.run_attempt != '1' || startsWith(github.event.head_commit.message, 'Bump version to ')) && format('main run {0}', github.run_id)) || 'main push' }}";
const NAMED_BY_BRANCH = RELEASE_SAFE_GROUP.replace(BY_NUMBER, 'github.head_ref ||');
for (const [label, mutate, why] of [
  // #1659: a newer merge cut the version commit's check short.
  ['main pushes that cancel each other', value => { value.concurrency = { group: 'verify-${{ github.workflow }}-${{ github.head_ref || github.ref }}', 'cancel-in-progress': true }; }, /version run shares its group/],
  ['one fixed group for every run', value => { value.concurrency.group = 'verify'; }, /version run shares its group/],
  // #1679: a group per main push lets 13-job checks pile up behind each other for hours.
  ['a group of its own for every main push', value => { value.concurrency = { group: 'verify-${{ github.workflow }}-${{ github.head_ref || github.run_id }}', 'cancel-in-progress': true }; }, /ordinary main pushes need one shared group/],
  ['a group keyed on the commit', value => { value.concurrency = { group: 'verify-${{ github.head_ref || github.sha }}' }; }, /version run shares its group with dispatch/],
  ['no concurrency at all', value => { delete value.concurrency; }, /pile up/],
  ['a shared main group that cancels the running check', value => { value.concurrency = { group: RELEASE_SAFE_GROUP, 'cancel-in-progress': true }; }, /cancels the running check/],
  ['a version commit kept in the shared group', value => { value.concurrency = { group: "verify-${{ github.head_ref || ((github.event_name != 'push' || github.run_attempt != '1') && format('main run {0}', github.run_id)) || 'main push' }}" }; }, /version run shares its group/],
  ['a version check found by a word anywhere in the message', value => { value.concurrency = { group: "verify-${{ github.head_ref || ((github.event_name != 'push' || github.run_attempt != '1' || contains(github.event.head_commit.message, 'Bump version to ')) && format('main run {0}', github.run_id)) || 'main push' }}" }; }, /ordinary main pushes need one shared group/],
  ['a rerun that a newer merge can replace', value => { value.concurrency = { group: "verify-${{ github.head_ref || ((github.event_name != 'push' || startsWith(github.event.head_commit.message, 'Bump version to ')) && format('main run {0}', github.run_id)) || 'main push' }}" }; }, /rerun run shares its group/],
  ['pull requests in the main group', value => { value.concurrency = { group: "verify-${{ ((github.event_name != 'push' || github.run_attempt != '1' || startsWith(github.event.head_commit.message, 'Bump version to ')) && github.event_name != 'pull_request' && format('main run {0}', github.run_id)) || 'main push' }}" }; }, /a pull request would share the merge group/],
  ['a main group a branch could be named after', value => { value.concurrency = { group: NAMED_BY_BRANCH.replace("'main push'", "'main-push'"), 'cancel-in-progress': "${{ github.event_name == 'pull_request' }}" }; }, /from a branch named "main-push" would share the merge group/],
  // Git refuses only the plain space, so a non-breaking space still makes a valid branch name.
  ['a main group named with a non-breaking space', value => { value.concurrency.group = NAMED_BY_BRANCH.replace("'main push'", "'main push'"); }, /would share the merge group/],
  ['own groups keyed on the commit, which a manual run on the version commit shares', value => { value.concurrency = { group: RELEASE_SAFE_GROUP.replace('github.run_id))', 'github.sha))') }; }, /version run shares its group with dispatch/],
  ['a cancel setting that is on in other words', value => { value.concurrency = { group: RELEASE_SAFE_GROUP, 'cancel-in-progress': "${{ github.event_name == 'pull_request' || 'yes' }}" }; }, /cancels the running check/],
  ['a job with its own concurrency', value => { value.jobs.test.concurrency = { group: 'test-${{ github.run_id }}' }; }, /job test sets its own concurrency/],
  ['a group this check cannot read', value => { value.concurrency.group = "verify-${{ hashFiles('package.json') }}"; }, /cannot evaluate/],
  // #1685: run numbers are public, so a pull request from a branch named "101" took the version check's group.
  ['groups named by the bare run number', value => { value.concurrency.group = NAMED_BY_BRANCH.replace("format('main run {0}', github.run_id)", 'github.run_id'); }, /from a branch named "101" would share the version group/],
  ['a group that uses the branch name twice', value => { value.concurrency.group = NAMED_BY_BRANCH + '-${{ github.head_ref }}'; }, /uses the branch name more than once/],
  ['a group chosen by a test on the branch name', value => { value.concurrency.group = NAMED_BY_BRANCH.replace('github.head_ref ||', "(startsWith(github.head_ref, 'zz') && 'main push') || github.head_ref ||"); }, /from a branch named "zz" would share the merge group/],
  ['a main group a branch with a leading dash could have', value => { value.concurrency.group = NAMED_BY_BRANCH.replace("'main push'", "'-mainpush'"); }, /from a branch named "-mainpush" would share the merge group/],
  ['run groups whose name a branch can have', value => { value.concurrency.group = NAMED_BY_BRANCH.replace("'main run {0}'", "'main-run-{0}'"); }, /from a branch named "main-run-101" would share the version group/],
  ['groups named after the branch, which two forks can share', value => { value.concurrency.group = NAMED_BY_BRANCH; }, /in two forks, share a group/],
]) test('reject ' + label, () => {
  const value = actual(); mutate(value);
  assert.throws(() => assertRequiredCheckWorkflow(value), why);
});
test('a refused group says how to fix it', () => {
  const value = actual(); delete value.concurrency;
  assert.throws(() => assertRequiredCheckWorkflow(value), (error) => MAIN_CHECKS.test(error.message) && error.message.includes(RELEASE_SAFE_GROUP.slice(0, 40)));
});

test('accept the release-safe group as a plain string', () => {
  const value = actual(); value.concurrency = RELEASE_SAFE_GROUP; assertRequiredCheckWorkflow(value);
});
test('pull requests still replace their own older run', () => {
  const value = actual();
  assert.equal(value.concurrency['cancel-in-progress'], "${{ github.event_name == 'pull_request' }}");
});

test('a second PR workflow is refused even when integration verification passes', () => {
 const files = Object.fromEntries(fs.readdirSync(directory).filter(file => /\.ya?ml$/.test(file)).map(file => [file, YAML.parse(fs.readFileSync(new URL(file, directory), 'utf8'))]));
 files['scorecard-source.yml'].on.pull_request = {};
 assert.throws(() => assertWorkflowContract(files), /Only main integration verification/);
});

const allWorkflows = () => Object.fromEntries(fs.readdirSync(directory).filter(file => /\.ya?ml$/.test(file)).map(file => [file, YAML.parse(fs.readFileSync(new URL(file, directory), 'utf8'))]));
for (const [label, mutate, why] of [
  ['another group than the checks', value => { value.concurrency.group = 'verify-verify-${{ github.event.pull_request.number }}'; }, /the one verify\.yml gives/],
  ['the group of whatever pull request comes along', value => { value.concurrency.group = 'verify-verify-pull request 8'; }, /the one verify\.yml gives/],
  ['a run that lets the running check finish', value => { value.concurrency['cancel-in-progress'] = false; }, /end the running check too/],
  ['a run for every push', value => { value.on.pull_request.types.push('synchronize'); }, /only then/],
  ['a job that waits for a machine', value => { delete value.jobs.ended.if; }, /not wait for a machine/],
]) test('a closed pull request ends its checks: reject ' + label, () => {
  const files = allWorkflows(); mutate(files['end-closed-pull-request-checks.yml']);
  assert.throws(() => assertWorkflowContract(files), why);
});
test('the workflow that ends checks of closed pull requests cannot be lost', () => {
  const files = allWorkflows(); delete files['end-closed-pull-request-checks.yml'];
  assert.throws(() => assertWorkflowContract(files), /Checks of closed pull requests/);
});
