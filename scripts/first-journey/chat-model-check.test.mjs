import assert from 'node:assert/strict';
import test from 'node:test';
import { STAGES, main } from './chat-model-check.mjs';

test('the check about who answers walks every promise of the setup', () => {
  assert.deepEqual(STAGES.map((stage) => stage.id), [
    'first-ai', 'settings', 'reload', 'another-ai', 'while-answering', 'copy', 'agent-to-ai', 'agents-only',
  ]);
  for (const stage of STAGES) assert.ok(stage.title && typeof stage.run === 'function', stage.id);
});

test('never drives the everyday FLUJO on port 4200', async () => {
  await assert.rejects(main(['--base-url', 'http://127.0.0.1:4200/'], () => {}), /port 4200/);
});

test('prints help without starting anything', async () => {
  const lines = [];
  assert.equal(await main(['--help'], (line) => lines.push(line)), 0);
  assert.match(lines.join('\n'), /npm run drive -- launch/);
});
