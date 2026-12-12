import assert from 'node:assert/strict';
import test from 'node:test';
import { STAGES, main, planUltracode } from './ultracode-check.mjs';

test('a helper still gets its answer when FLUJO adds the time it was sent under the message', async () => {
  const body = { messages: [{ role: 'user', content: 'Check alpha\n\n[FLUJO] Sent Thu 2026-12-11 14:03 (UTC-06:00)' }] };
  const message = await planUltracode(body, { slowHelpers: new Set() });
  assert.equal(message.content, 'alpha is fine');
});

test('after continuing a stopped workflow, the check reloads the page and looks for the run log label again', () => {
  const ids = STAGES.map((stage) => stage.id);
  assert.equal(ids.indexOf('reload-run-log'), ids.indexOf('stop-continue') + 1);
  for (const stage of STAGES) assert.ok(stage.title && typeof stage.run === 'function', stage.id);
});

test('never drives the everyday FLUJO on port 4200', async () => {
  await assert.rejects(main(['--base-url', 'http://127.0.0.1:4200/'], () => {}), /port 4200/);
});
