import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { BIG_FILE, END_MARKER, FULL_REPLY, MOVED_REPLY, ONCE_REPLY, STAGES, bigLog, describeArrival, planLimitCompletion } from './tool-result-limit-check.mjs';

const tool = (name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } });
const tools = [tool('filesystem__get_allowed_directories'), tool('filesystem__read_text_file'), tool('filesystem__write_file')];
const question = { role: 'user', content: `Read ${BIG_FILE} with read_file and tell me how it ends.` };

const read = { path: path.join('C:\\sandbox', BIG_FILE), from: 1, to: 2603, totalLines: 2603, truncated: false, content: bigLog(), contentHash: 'h'.repeat(64) };
const readText = JSON.stringify(read, null, 2);

test('the model gets the big log as about 110 KB of text: over the 32 KB the check sets, under the 256 KB safety net', () => {
  assert.ok(Buffer.byteLength(bigLog()) > 100_000, 'over the filesystem app\'s large-file threshold, so it needs pattern "*"');
  assert.ok(Buffer.byteLength(readText) > 100 * 1024);
  assert.ok(Buffer.byteLength(readText) < 120 * 1024);
  assert.ok(bigLog().trimEnd().endsWith(END_MARKER));
});

test('tells a result that came once and escaped once from the whole saved envelope', () => {
  const envelope = JSON.stringify({ content: [{ type: 'text', text: readText }], structuredContent: read });
  assert.equal(describeArrival(readText), ONCE_REPLY);
  assert.equal(describeArrival(envelope), 'It came twice, escaped twice.');
});

test('reads the big log in the folder the app may read, then says how the result arrived', () => {
  const first = planLimitCompletion({ tools, messages: [question] }, 'C:\\sandbox');
  assert.equal(first.tool_calls[0].function.name, 'filesystem__read_text_file');
  assert.deepEqual(JSON.parse(first.tool_calls[0].function.arguments), { path: path.join('C:\\sandbox', BIG_FILE), pattern: '*' });

  const moved = planLimitCompletion({ tools, messages: [question, first, { role: 'tool', content: 'head\n…[stored as run resource flujo://run/conv-1/res-2]…\ntail' }] }, 'C:\\sandbox');
  assert.equal(moved.content, `${MOVED_REPLY} \`flujo://run/conv-1/res-2\``);

  const whole = planLimitCompletion({ tools, messages: [question, first, { role: 'tool', content: JSON.stringify({ text: bigLog() }) }] }, 'C:\\sandbox');
  assert.ok(whole.content.startsWith(FULL_REPLY));
  assert.ok(whole.content.includes(END_MARKER));
});

test('leaves every other request to the first-use journey\'s stand-in', () => {
  const other = planLimitCompletion({ tools, messages: [{ role: 'user', content: 'Hello' }] }, 'C:\\sandbox');
  assert.ok(!other.tool_calls || other.tool_calls[0].function.name !== 'filesystem__read_text_file');
});

test('checks the default, a whole result, the Settings slider, a moved result, the step\'s own choice, and that the size stays', () => {
  assert.deepEqual(STAGES.map((stage) => stage.id), [
    'default-off', 'connect-ai', 'big-result-whole-by-default', 'settings-limit', 'big-result-moved', 'step-keeps-full', 'settings-after-reload',
  ]);
});
