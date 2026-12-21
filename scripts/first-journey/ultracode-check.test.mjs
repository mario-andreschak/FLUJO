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

test('chain-chat stage asserts stopped helpers show Stopped (not Error) alongside Completed retries (#1760)', async () => {
  const stage = STAGES.find((candidate) => candidate.id === 'chain-chat');
  assert.ok(stage);
  assert.deepEqual(STOPPED_HELPERS, ['slow one', 'slow two']);

  const makePage = (cards) => {
    const makeLocator = (items) => ({
      filter({ hasText, has } = {}) {
        let next = items;
        if (hasText) next = next.filter((item) => item.name.includes(hasText) || item.status.includes(hasText));
        if (has) next = next.filter((item) => item.status === has.exactText);
        return makeLocator(next);
      },
      first() {
        return {
          async waitFor() {
            if (items.length === 0) throw new Error('locator did not match any visible card');
          },
        };
      },
      async count() {
        return items.length;
      },
    });
    return {
      async goto() {},
      async waitForLoadState() {},
      async waitForTimeout() {},
      async waitForFunction() {},
      async evaluate() {},
      getByText(value) {
        const matched = cards.filter((card) => card.name.includes(value) || card.status === value);
        return Object.assign(makeLocator(matched), { exactText: value });
      },
      locator(selector) {
        return selector === '.chain-identity' ? makeLocator(cards) : makeLocator([]);
      },
    };
  };

  const healthyCards = [
    { name: 'alpha', status: 'Completed' },
    { name: 'beta', status: 'Completed' },
    { name: 'gamma', status: 'Completed' },
    { name: 'slow one', status: 'Stopped' },
    { name: 'slow two', status: 'Stopped' },
    { name: 'slow one', status: 'Completed' },
    { name: 'slow two', status: 'Completed' },
  ];
  await stage.run({ page: makePage(healthyCards), baseUrl: 'http://127.0.0.1:4999', log: () => {} });

  const regressedCards = [
    { name: 'alpha', status: 'Completed' },
    { name: 'beta', status: 'Completed' },
    { name: 'gamma', status: 'Completed' },
    { name: 'slow one', status: 'Error' },
    { name: 'slow two', status: 'Error' },
    { name: 'slow one', status: 'Completed' },
    { name: 'slow two', status: 'Completed' },
  ];
  await assert.rejects(
    stage.run({ page: makePage(regressedCards), baseUrl: 'http://127.0.0.1:4999', log: () => {} }),
  );
});
