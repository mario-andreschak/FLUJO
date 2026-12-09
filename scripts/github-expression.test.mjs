import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateWorkflowValue } from './github-expression.mjs';

const github = { event_name: 'push', head_ref: '', run_id: '42', run_attempt: '1', event: { head_commit: { message: 'Bump version to 1.2.3' } } };

test('|| and && return the deciding value, as GitHub does', () => {
  assert.equal(evaluateWorkflowValue('${{ github.head_ref || github.run_id }}', { github }), '42');
  assert.equal(evaluateWorkflowValue("${{ (github.head_ref && 'pr') || 'main' }}", { github }), 'main');
  assert.equal(evaluateWorkflowValue("${{ github.run_attempt != '1' && github.run_id }}", { github }), false);
});

test('comparisons ignore case and compare a number with its text', () => {
  assert.equal(evaluateWorkflowValue("${{ github.event_name == 'PUSH' }}", { github }), true);
  assert.equal(evaluateWorkflowValue('${{ github.run_attempt == 1 }}', { github }), true);
  assert.equal(evaluateWorkflowValue("${{ !startsWith(github.event.head_commit.message, 'bump version to ') }}", { github }), false);
});

test('text around an expression makes the result text', () => {
  assert.equal(evaluateWorkflowValue("verify-${{ github.run_attempt != '1' }}-${{ github.run_id }}", { github }), 'verify-false-42');
  assert.equal(evaluateWorkflowValue('${{ github.event.pull_request.number }}x', { github }), 'x');
  assert.equal(evaluateWorkflowValue(true, { github }), true);
});

test('names ignore case, and only JSON-style text counts as a number', () => {
  assert.equal(evaluateWorkflowValue('${{ GitHub.Run_ID }}', { github }), '42');
  assert.equal(evaluateWorkflowValue("${{ ' 1 ' == 1 }}", { github }), false);
  assert.equal(evaluateWorkflowValue("${{ '0x1' == 1 }}", { github }), false);
  assert.equal(evaluateWorkflowValue("${{ '1e0' == 1 }}", { github }), true);
});

test('format fills numbered placeholders and keeps doubled braces', () => {
  assert.equal(evaluateWorkflowValue("${{ format('main run {0}', github.run_id) }}", { github }), 'main run 42');
  assert.equal(evaluateWorkflowValue("${{ format('{{ {1}{0}', github.run_id, 'x') }}", { github }), '{ x42');
});

test('quotes inside a string are doubled', () => {
  assert.equal(evaluateWorkflowValue("${{ 'it''s' }}", { github }), "it's");
});

test('anything this check cannot read is refused, never guessed', () => {
  assert.throws(() => evaluateWorkflowValue("${{ hashFiles('package.json') }}", { github }), /cannot evaluate/);
  assert.throws(() => evaluateWorkflowValue("${{ format('{1}', github.run_id) }}", { github }), /has no argument 1/);
  assert.throws(() => evaluateWorkflowValue("${{ format('{x}', github.run_id) }}", { github }), /brace that is not a placeholder/);
  assert.throws(() => evaluateWorkflowValue('${{ format() }}', { github }), /0 arguments instead of at least 1/);
  assert.throws(() => evaluateWorkflowValue("${{ format('{0}', github.event) }}", { github }), /list or object cannot be used as text/);
  assert.throws(() => evaluateWorkflowValue('${{ github.run_id > 1 }}', { github }), /cannot read/);
  assert.throws(() => evaluateWorkflowValue('${{ (github.run_id }}', { github }), /missing/);
  assert.throws(() => evaluateWorkflowValue('${{ github.missing }}', { github }), /reads github.missing, which this check cannot evaluate/);
  assert.throws(() => evaluateWorkflowValue('${{ vars.GROUP }}', { github }), /reads vars.GROUP/);
  assert.throws(() => evaluateWorkflowValue("${{ startsWith(github.event_name) }}", { github }), /1 arguments instead of 2/);
  assert.throws(() => evaluateWorkflowValue('${{ github.run_id github.head_ref }}', { github }), /more after its end/);
});
