import assert from 'node:assert/strict';
import test from 'node:test';
import { STAGES, STOPPED_HELPERS, main, planUltracode } from './ultracode-check.mjs';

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

test('a stopped helper stands in the map of connected chats as stopped, beside its second try that is done (#1760)', async () => {
  const stage = STAGES.find((candidate) => candidate.id === 'connected-chats');
  assert.ok(stage);
  assert.deepEqual(STOPPED_HELPERS, ['slow one', 'slow two']);

  const makePage = (cards) => {
    const makeLocator = (items) => ({
      filter: () => makeLocator(items),
      first: () => makeLocator(items),
      async waitFor() {
        if (items.length === 0) throw new Error('locator did not match any visible card');
      },
      getByRole: (_role, { name }) => makeLocator(cards.filter((card) => name.test(`${card.name} ${card.status}`))),
      getByText: (value) => makeLocator(cards.filter((card) => card.status === value)),
      async count() {
        return items.length;
      },
    });
    return {
      url: () => 'http://127.0.0.1:4999/chat?conversation=ultracode',
      async goto() {},
      async waitForLoadState() {},
      async waitForTimeout() {},
      async waitForFunction() {},
      async evaluate() {},
      locator: () => makeLocator([]),
      getByRole: () => makeLocator(cards),
      getByText: () => makeLocator(cards),
    };
  };

  const healthyCards = [
    { name: 'alpha', status: 'Done' },
    { name: 'beta', status: 'Done' },
    { name: 'gamma', status: 'Done' },
    { name: 'slow one', status: 'Stopped' },
    { name: 'slow two', status: 'Stopped' },
    { name: 'slow one', status: 'Done' },
    { name: 'slow two', status: 'Done' },
  ];
  await stage.run({ page: makePage(healthyCards), baseUrl: 'http://127.0.0.1:4999', log: () => {} });

  const regressedCards = [
    { name: 'alpha', status: 'Done' },
    { name: 'beta', status: 'Done' },
    { name: 'gamma', status: 'Done' },
    { name: 'slow one', status: 'Failed' },
    { name: 'slow two', status: 'Failed' },
    { name: 'slow one', status: 'Done' },
    { name: 'slow two', status: 'Done' },
  ];
  await assert.rejects(
    stage.run({ page: makePage(regressedCards), baseUrl: 'http://127.0.0.1:4999', log: () => {} }),
  );
});
