import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { heldAt, isResultWith, moreMessagesThan } from './tasks.mjs';

/** Just enough of a page: the card of the held work with its button, and the lines that open. */
function showSteps({ place, isBusy = false, lines = [] }) {
  const card = { querySelector: () => ({ textContent: place }) };
  const buttons = place ? [{ textContent: 'Next step', disabled: isBusy, closest: () => card }] : [];
  globalThis.document = {
    querySelectorAll: (selector) => (selector === 'aside button' ? buttons : lines.map((textContent) => ({ textContent }))),
  };
}

afterEach(() => {
  delete globalThis.document;
});

test('work that is held where it was is not a new step (#1647)', () => {
  showSteps({ place: 'Next: “Reader”' });
  assert.equal(heldAt('Next: “Reader”'), null);
  assert.equal(heldAt(null), 'Next: “Reader”');
  assert.equal(heldAt('The agent is about to begin'), 'Next: “Reader”');
});

test('a step whose buttons are still off has not come yet, and neither has one while the work goes on', () => {
  showSteps({ place: 'Next: “Reader”', isBusy: true });
  assert.equal(heldAt(null), null);
  showSteps({});
  assert.equal(heldAt(null), null);
});

test('what the AI gets next counts once it is more than at the step before', () => {
  showSteps({ lines: ['The question', 'What the AI gets next · 4 messages'] });
  assert.equal(moreMessagesThan(4), null);
  assert.equal(moreMessagesThan(1), 4);
  showSteps({ lines: ['The question'] });
  assert.equal(moreMessagesThan(0), null);
});

test('the phrase counts only in the result of a tool', () => {
  const phrase = 'Receipt phrase: pocket-garden-042';
  assert.equal(isResultWith(`Tool{"text":"${phrase}"}`, phrase), true);
  assert.equal(isResultWith(`You${phrase}`, phrase), false);
  assert.equal(isResultWith('Tool{"text":"Allowed directories: /practice"}', phrase), false);
});
