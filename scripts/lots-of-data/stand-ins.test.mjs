import assert from 'node:assert/strict';
import test from 'node:test';
import { standInOf } from '../first-journey/stub-model.mjs';
import { startStandIns } from './stand-ins.mjs';

async function standIns(t) {
  const { url, close } = await startStandIns();
  t.after(close);
  const ask = (model, content, more = {}) => fetch(`${url}/chat/completions`, {
    method: 'POST', body: JSON.stringify({ model, messages: [{ role: 'user', content }], ...more }), signal: more.signal,
  });
  return { url, ask, app: (name, message) => fetch(url.replace(/\/v1$/, `/apps/${name}`), { method: 'POST', body: JSON.stringify(message) }) };
}

test('speaks at the speed its name says, word by word', async (t) => {
  const { ask } = await standIns(t);
  assert.deepEqual(standInOf('stand-in-50-words-a-second'), { wordsPerSecond: 50 });
  const started = performance.now();
  const response = await ask('stand-in-200-words-a-second', 'Say it in 100 words.', { stream: true });
  const pieces = (await response.text()).split('\n\n').filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice(6)));
  const took = performance.now() - started;
  const said = pieces.map(({ choices }) => choices[0]?.delta.content ?? '').join('');
  assert.equal(said.trim().split(/\s+/).length, 100);
  assert.ok(pieces.length > 10, `${pieces.length} pieces`);
  assert.ok(took >= 450, `100 words took ${took} ms`);
});

test('fails, stays silent, and works through many tools before it answers', async (t) => {
  const { ask } = await standIns(t);
  assert.equal((await ask('stand-in-error', 'Hello')).status, 500);
  await assert.rejects(ask('stand-in-never', 'Hello', { signal: AbortSignal.timeout(300) }), { name: 'TimeoutError' });

  const tools = ['handoff_to_finish', 'find_mail_1'].map((name) => ({ type: 'function', function: { name } }));
  const messages = [{ role: 'user', content: 'Look around, then answer in 3 words.' }];
  let answer;
  for (let round = 0; round < 60 && answer === undefined; round += 1) {
    const { choices: [{ message }] } = await (await ask('stand-in-many-tools', '', { messages, tools })).json();
    answer = message.content ?? undefined;
    for (const call of message.tool_calls ?? []) assert.equal(call.function.name, 'find_mail_1');
    messages.push(message, ...(message.tool_calls ?? []).map(({ id }) => ({ role: 'tool', tool_call_id: id, content: '/projects' })));
  }
  assert.equal(messages.filter(({ role }) => role === 'tool').length, 40);
  assert.equal(answer.trim().split(/\s+/).length, 3);
});

test('plays any number of connected apps, also one that is out of order and one that wants a login', async (t) => {
  const { app } = await standIns(t);
  const call = async (method, params) => (await (await app('mail-7', { jsonrpc: '2.0', id: 1, method, params })).json()).result;
  assert.equal((await call('initialize', { protocolVersion: '2025-06-18' })).serverInfo.name, 'mail-7');
  assert.ok((await call('tools/list')).tools.some(({ name }) => name === 'find_mail_7'));
  assert.match((await call('tools/call', { name: 'find_mail_7' })).content[0].text, /mail-7/);
  assert.equal((await app('broken-3', {})).status, 500);
  assert.equal((await app('sign-in-4', {})).status, 401);
});
