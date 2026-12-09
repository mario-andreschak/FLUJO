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

const MAIN_PUSH_CANCELS = /Main-push verification must never cancel another main-push run/;
for (const [label, mutate] of [
  ['main pushes that cancel each other', value => { value.concurrency.group = 'verify-${{ github.workflow }}-${{ github.head_ref || github.ref }}'; }],
  ['one fixed group for every run', value => { value.concurrency.group = 'verify'; }],
  ['a group keyed on the commit', value => { value.concurrency.group = 'verify-${{ github.sha }}'; }],
  ['a group that falls back to the run id only by name', value => { value.concurrency.group = 'verify-${{ github.ref }}-github.run_id'; }],
  ['a job that cancels its older main-push run', value => { value.jobs.test.concurrency = { group: 'test-${{ github.ref }}', 'cancel-in-progress': true }; }],
  // GitHub keeps one waiting run per group and drops it when a newer one queues, whatever cancel-in-progress says.
  ['a shared group that only queues', value => { value.concurrency = { group: 'verify-${{ github.ref }}', 'cancel-in-progress': false }; }],
  ['a shared group as a plain string', value => { value.concurrency = 'verify-${{ github.ref }}'; }],
  ['a job sharing one group without cancel-in-progress', value => { value.jobs.test.concurrency = { group: 'test-${{ github.ref }}' }; }],
]) test('reject ' + label, () => { const value = actual(); mutate(value); assert.throws(() => assertRequiredCheckWorkflow(value), MAIN_PUSH_CANCELS); });

test('accept no concurrency at all', () => { const value = actual(); delete value.concurrency; assertRequiredCheckWorkflow(value); });
test('accept a plain-string group with its own key per main run', () => {
  const value = actual(); value.concurrency = 'verify-${{ github.head_ref || github.run_id }}'; assertRequiredCheckWorkflow(value);
});

test('a second PR workflow is refused even when integration verification passes', () => {
 const files = Object.fromEntries(fs.readdirSync(directory).filter(file => /\.ya?ml$/.test(file)).map(file => [file, YAML.parse(fs.readFileSync(new URL(file, directory), 'utf8'))]));
 files['scorecard-source.yml'].on.pull_request = {};
 assert.throws(() => assertWorkflowContract(files), /Only main integration verification/);
});
