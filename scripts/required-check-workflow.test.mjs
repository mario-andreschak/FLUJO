import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';
import { assertRequiredCheckWorkflow } from './required-check-workflow.mjs';
import { assertWorkflowContract } from './workflow-contract.mjs';
const directory = new URL('../.github/workflows/', import.meta.url);
const actual = () => YAML.parse(fs.readFileSync(new URL('verify.yml', directory), 'utf8'));
test('genuine main integration checks and manual broad workflow agree', () => {
  assertRequiredCheckWorkflow(actual());
  const files = Object.fromEntries(fs.readdirSync(directory).filter(file => /\.ya?ml$/.test(file)).map(file => [file, YAML.parse(fs.readFileSync(new URL(file, directory), 'utf8'))]));
  assertWorkflowContract(files);
});
for (const [label, mutate] of [
  ['extra status-only job', value => { value.jobs.other = structuredClone(value.jobs.verification); }],
  ['skipped prerequisite', value => { value.jobs.test.if = 'false'; }],
  ['renamed check', value => { value.jobs.verification.name = 'optional'; }],
  ['tolerated failure', value => { value.jobs.verification['continue-on-error'] = true; }],
  ['omitted prerequisite', value => { value.jobs.verification.needs.pop(); }],
  ['status-only aggregate', value => { value.jobs.verification.steps.at(-1).run = 'echo success'; }],
  ['removed backend regression', value => { value.jobs.test.steps.find(step => step.name === 'Critical backend regressions').run = 'node scripts/run-local-jest.cjs'; }],
  ['omitted frontend regression', value => { value.jobs.test.steps = value.jobs.test.steps.filter(step => step.name !== 'Critical frontend regressions'); }],
  ['optional critical regressions', value => { value.jobs.test.steps.find(step => step.name === 'Critical frontend regressions')['continue-on-error'] = true; }],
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

const MAIN_CHECKS = /Main-check concurrency: /;
const RELEASE_SAFE_GROUP = "verify-${{ github.workflow }}-${{ github.head_ref || ((github.event_name != 'push' || github.run_attempt != '1' || startsWith(github.event.head_commit.message, 'Bump version to ')) && format('main run {0}', github.run_id)) || 'main push' }}";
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
  ['a main group a branch could be named after', value => { value.concurrency = { group: RELEASE_SAFE_GROUP.replace("'main push'", "'main-push'"), 'cancel-in-progress': "${{ github.event_name == 'pull_request' }}" }; }, /from a branch named "main-push" would share the merge group/],
  // Git refuses only the plain space, so a non-breaking space still makes a valid branch name.
  ['a main group named with a non-breaking space', value => { value.concurrency.group = RELEASE_SAFE_GROUP.replace("'main push'", "'main push'"); }, /would share the merge group/],
  ['own groups keyed on the commit, which a manual run on the version commit shares', value => { value.concurrency = { group: RELEASE_SAFE_GROUP.replace('github.run_id))', 'github.sha))') }; }, /version run shares its group with dispatch/],
  ['a cancel setting that is on in other words', value => { value.concurrency = { group: RELEASE_SAFE_GROUP, 'cancel-in-progress': "${{ github.event_name == 'pull_request' || 'yes' }}" }; }, /cancels the running check/],
  ['a job with its own concurrency', value => { value.jobs.test.concurrency = { group: 'test-${{ github.run_id }}' }; }, /job test sets its own concurrency/],
  ['a group this check cannot read', value => { value.concurrency.group = "verify-${{ hashFiles('package.json') }}"; }, /cannot evaluate/],
  // #1685: run numbers are public, so a pull request from a branch named "101" took the version check's group.
  ['groups named by the bare run number', value => { value.concurrency.group = RELEASE_SAFE_GROUP.replace("format('main run {0}', github.run_id)", 'github.run_id'); }, /from a branch named "101" would share the version group/],
  ['a group that uses the branch name twice', value => { value.concurrency.group = RELEASE_SAFE_GROUP + '-${{ github.head_ref }}'; }, /uses the branch name more than once/],
  ['a group chosen by a test on the branch name', value => { value.concurrency.group = RELEASE_SAFE_GROUP.replace('github.head_ref ||', "(startsWith(github.head_ref, 'zz') && 'main push') || github.head_ref ||"); }, /from a branch named "zz" would share the merge group/],
  ['a main group a branch with a leading dash could have', value => { value.concurrency.group = RELEASE_SAFE_GROUP.replace("'main push'", "'-mainpush'"); }, /from a branch named "-mainpush" would share the merge group/],
  ['run groups whose name a branch can have', value => { value.concurrency.group = RELEASE_SAFE_GROUP.replace("'main run {0}'", "'main-run-{0}'"); }, /from a branch named "main-run-101" would share the version group/],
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
