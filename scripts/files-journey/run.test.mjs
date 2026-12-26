import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { SAID, STAGES, callsFor, filesPlan, main, verdict } from './run.mjs';

const folder = path.join('tmp', 'Invoices');
const fetcher = { type: 'function', function: { name: 'register_tools' } };
const writer = { type: 'function', function: { name: 'filesystem_write_file' } };
const call = (name) => ({ role: 'assistant', tool_calls: [{ id: name, function: { name, arguments: '{}' } }] });
const nameOf = (message) => message.tool_calls?.[0].function.name;

test('the journey covers every way a file changes, one file, a restart and the file FLUJO cannot keep', () => {
  assert.deepEqual(callsFor(SAID.tidy, folder).map(([, tool]) => tool), ['write_file', 'write_file', 'move', 'delete', 'run']);
  assert.deepEqual(STAGES.map(({ id }) => id), ['home', 'connect-ai', 'folder', 'tidy', 'one-file', 'restart', 'pdf', 'beside', 'for-good']);
});

test('the stand-in AI fetches a tool it does not have, calls one after the other, and says it is done', () => {
  const messages = [{ role: 'user', content: `<sent at="now"/>${SAID.again}` }];
  assert.equal(nameOf(filesPlan({ messages, tools: [fetcher] }, folder)), 'register_tools');
  messages.push(call('register_tools'), { role: 'tool', content: 'ok' });
  const write = filesPlan({ messages, tools: [fetcher, writer] }, folder);
  assert.equal(nameOf(write), 'filesystem_write_file');
  assert.equal(JSON.parse(write.tool_calls[0].function.arguments).path, path.join(folder, 'R-1002 Schulz.txt'));
  messages.push(write, { role: 'tool', content: 'written' });
  assert.equal(filesPlan({ messages, tools: [fetcher, writer] }, folder).content, 'Done. The last answer was: written');
  assert.equal(typeof filesPlan({ messages: [{ role: 'user', content: 'Hello' }] }, folder).content, 'string');
});

test('it fails on a failed stage, a missing stage or a page crash', () => {
  const all = STAGES.map(({ id }) => ({ id, ok: true }));
  assert.equal(verdict({ stages: all, problems: ['console error: noise'] }).passed, true);
  assert.equal(verdict({ stages: all.slice(1), problems: [] }).passed, false);
  assert.equal(verdict({ stages: [...all.slice(0, -1), { id: 'x', ok: false }], problems: [] }).passed, false);
  assert.equal(verdict({ stages: all, problems: ['page error: boom'] }).passed, false);
});

test('it explains itself and only writes into its own evidence folder', async () => {
  const said = [];
  assert.equal(await main(['--help'], (line) => said.push(line)), 0);
  assert.match(said.join('\n'), /brings them back in the browser/);
  await assert.rejects(main(['--out', '../elsewhere'], () => {}), /plain folder name/);
});
