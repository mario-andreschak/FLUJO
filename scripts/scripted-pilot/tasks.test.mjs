import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { debuggerMovedOn, debuggerStop, lastToolResultShows } from './tasks.mjs';

/** Just enough of a page for the debugger checks: the stop row and the control buttons. */
function showDebugger({ stop = null, buttons = [] }) {
  const row = stop === null ? null : { textContent: ` ${stop} ` };
  const elements = buttons.map(([label, disabled]) => ({ textContent: label, disabled }));
  globalThis.document = {
    querySelector: (selector) => (selector === '[data-testid="debug-boundary-row"]' ? row : null),
    querySelectorAll: (selector) => (selector === 'button' ? elements : []),
  };
}

afterEach(() => {
  delete globalThis.document;
});

const on = [['One step further', false], ['Go on', false]];
const off = [['One step further', true], ['Go on', true]];

test('lit buttons on the same stop are not a new stop (#1647)', () => {
  showDebugger({ stop: 'Paused before the AI is asked', buttons: on });
  assert.equal(debuggerMovedOn({ before: 'Paused before the AI is asked' }), false);
});

test('a new stop with its controls on counts as moved on', () => {
  showDebugger({ stop: 'Paused before a tool is used: Reading note.md', buttons: on });
  assert.equal(debuggerMovedOn({ before: 'Paused before the AI is asked' }), true);
  assert.equal(debuggerStop(), 'Paused before a tool is used: Reading note.md');
});

test('a new stop whose controls are still off has not settled', () => {
  showDebugger({ stop: 'Paused before a tool is used: Reading note.md', buttons: off });
  assert.equal(debuggerMovedOn({ before: 'Paused before the AI is asked' }), false);
});

test('a closed debugger counts as moved on only when the caller allows it', () => {
  showDebugger({});
  assert.equal(debuggerMovedOn({ before: 'Paused before the AI is asked' }), true);
  assert.equal(debuggerMovedOn({ before: null, orClosed: false }), false);
  assert.equal(debuggerStop(), null);
});

test('the panel waiting for its first stop is not a stop yet', () => {
  showDebugger({ buttons: off });
  assert.equal(debuggerMovedOn({ before: null }), false);
});

const modelInput = (...wireMessages) => JSON.stringify({ systemMessage: null, wireMessages }, null, 2);
const phrase = 'Receipt phrase: pocket-garden-042';

test('the receipt counts only as the last tool result of this run', () => {
  const older = { role: 'tool', content: `Practice note\n${phrase}` };
  const folders = { role: 'tool', content: 'Allowed directories: /practice' };
  assert.equal(lastToolResultShows(modelInput(older, { role: 'assistant', content: 'again' }, folders), phrase), false);
  assert.equal(lastToolResultShows(modelInput(folders, older), phrase), true);
  assert.equal(lastToolResultShows(modelInput(folders, { role: 'tool', content: [{ type: 'text', text: phrase }] }), phrase), true);
  assert.equal(lastToolResultShows(modelInput({ role: 'user', content: phrase }), phrase), false);
  assert.equal(lastToolResultShows('not json', phrase), false);
});
