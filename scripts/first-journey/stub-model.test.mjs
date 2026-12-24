import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STUB_CHAT_NAME, STUB_FINAL_PREFIX, STUB_GOAL_DONE, STUB_GOAL_ROUNDS, STUB_MODEL_ID, STUB_SCRIPT_TOOL, STUB_TEST_REPLY, planCompletion, startStubModel,
} from './stub-model.mjs';
import { clockLine, withFlujoLines } from '../../src/backend/execution/flow/messageClock.ts';
import { CHAT_NAME_INSTRUCTION } from '../../src/utils/shared/conversationTitle.ts';

const tool = (name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } });

test('answers a plain test prompt with the fixed reply', () => {
  assert.deepEqual(planCompletion({ messages: [{ role: 'user', content: 'Say hello' }] }), { role: 'assistant', content: STUB_TEST_REPLY });
});

test('calls the tool the user names, even when it carries a server prefix', () => {
  const plan = planCompletion({
    messages: [{ role: 'user', content: 'Please use list_directory now' }],
    tools: [tool('filesystem__read_file'), tool('filesystem__list_directory')],
  });
  assert.equal(plan.tool_calls[0].function.name, 'filesystem__list_directory');
  assert.equal(plan.tool_calls[0].function.arguments, '{}');
});

test('runs the program of a message that starts "run_tool_script:" in code mode, and only when the step offers code mode', () => {
  const program = 'const greeting = await tools.hello_app.hello({ name: "code mode" });\nreturn "The script got: " + greeting;';
  const messages = [{ role: 'user', content: `run_tool_script: ${program}\n` }];
  const plan = planCompletion({ messages, tools: [tool('hello_app__hello'), tool(STUB_SCRIPT_TOOL)] });
  assert.equal(plan.tool_calls[0].function.name, STUB_SCRIPT_TOOL);
  assert.deepEqual(JSON.parse(plan.tool_calls[0].function.arguments), { code: program });
  const without = planCompletion({ messages, tools: [tool('hello_app__hello')] });
  assert.notEqual(without.tool_calls?.[0].function.name, STUB_SCRIPT_TOOL);
  const prose = planCompletion({ messages: [{ role: 'user', content: `Explain run_tool_script: ${program}` }], tools: [tool(STUB_SCRIPT_TOOL)] });
  assert.notEqual(prose.tool_calls?.[0].function.name, STUB_SCRIPT_TOOL);
});

test('runs only the program, not the time line FLUJO sends after the message', () => {
  const program = 'return await tools.hello_app.hello({ name: "x" });';
  const plan = planCompletion({
    messages: [{ role: 'user', content: withFlujoLines(`${STUB_SCRIPT_TOOL}: ${program}`, { clock: clockLine(new Date(2026, 11, 13, 16, 39)), workingFolder: '/work/app' }) }],
    tools: [tool(STUB_SCRIPT_TOOL)],
  });
  assert.deepEqual(JSON.parse(plan.tool_calls[0].function.arguments), { code: program });
});

test('falls back to the preferred harmless tool, and answers with the tool result afterwards', () => {
  const tools = [tool('bash__run'), tool('filesystem__list_allowed_directories')];
  const first = planCompletion({ messages: [{ role: 'user', content: 'Which folders can you see?' }], tools });
  assert.equal(first.tool_calls[0].function.name, 'filesystem__list_allowed_directories');
  const second = planCompletion({
    tools,
    messages: [
      { role: 'user', content: 'Which folders can you see?' },
      first,
      { role: 'tool', tool_call_id: first.tool_calls[0].id, content: [{ type: 'text', text: 'Allowed directories:\nC:\\data' }] },
    ],
  });
  assert.equal(second.content, `${STUB_FINAL_PREFIX} Allowed directories: C:\\data`);
});

test('works through a FLUJO goal turn by turn: one tool call per round, then the goal is met', () => {
  const tools = [tool('filesystem__list_allowed_directories')];
  const turn = (round) => ({ role: 'user', content: `Goal (round ${round}): Tell me the folders\n\nKeep going.` });
  const call = planCompletion({ tools, messages: [turn(1)] });
  assert.equal(call.tool_calls[0].function.name, 'filesystem__list_allowed_directories');
  const result = { role: 'tool', tool_call_id: call.tool_calls[0].id, content: 'Allowed directories:\nC:\\data' };
  assert.deepEqual(planCompletion({ tools, messages: [turn(1), call, result] }), { role: 'assistant', content: 'Round 1: made progress.' });
  const last = planCompletion({ tools, messages: [turn(STUB_GOAL_ROUNDS), call, result] });
  assert.ok(last.content.endsWith(`\n${STUB_GOAL_DONE}`));
  assert.ok(planCompletion({ messages: [turn(STUB_GOAL_ROUNDS)] }).content.endsWith(STUB_GOAL_DONE));
});

test('passes the AI models tool round-trip check by calling its diagnostic tool and returning the receipt', () => {
  const tools = [tool('flujo-model-test__verify_tool_round_trip')];
  const prompt = 'Run the provided FLUJO diagnostic tool exactly once with requestId "abc-123" and payload {"values":[2,3]}.';
  const first = planCompletion({ tools, messages: [{ role: 'user', content: prompt }] });
  assert.deepEqual(JSON.parse(first.tool_calls[0].function.arguments), { requestId: 'abc-123', payload: { values: [2, 3] } });
  const second = planCompletion({
    tools,
    messages: [
      { role: 'user', content: prompt },
      first,
      { role: 'tool', tool_call_id: first.tool_calls[0].id, content: '{"content":[{"type":"text","text":"{\\"sum\\":5,\\"receipt\\":\\"flujo-tool-1\\"}"}]}' },
    ],
  });
  assert.match(second.content, /flujo-tool-1/);
});

test('a tool result from an earlier question does not end the next one', () => {
  const tools = [tool('filesystem__list_allowed_directories')];
  const plan = planCompletion({
    tools,
    messages: [
      { role: 'user', content: 'first' },
      { role: 'tool', tool_call_id: 'x', content: 'old' },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'again please' },
    ],
  });
  assert.ok(plan.tool_calls, 'expected a new tool call for the new question');
});

test('serves the model list and streamed and plain completions over loopback', async () => {
  const stub = await startStubModel();
  try {
    assert.match(stub.url, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    const models = await (await fetch(`${stub.url}/models`)).json();
    assert.equal(models.data[0].id, STUB_MODEL_ID);

    const plain = await (await fetch(`${stub.url}/chat/completions`, {
      method: 'POST', body: JSON.stringify({ model: STUB_MODEL_ID, messages: [{ role: 'user', content: 'hi' }] }),
    })).json();
    assert.equal(plain.choices[0].message.content, STUB_TEST_REPLY);

    const streamed = await (await fetch(`${stub.url}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: STUB_MODEL_ID, stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'hi' }], tools: [tool('list_allowed_directories')] }),
    })).text();
    const chunks = streamed.split('\n\n').filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice(6)));
    assert.equal(chunks[0].choices[0].delta.tool_calls[0].function.name, 'list_allowed_directories');
    assert.equal(chunks[1].choices[0].finish_reason, 'tool_calls');
    assert.ok(chunks.at(-1).usage);
    assert.ok(streamed.trimEnd().endsWith('data: [DONE]'));
    assert.deepEqual(stub.events.map((event) => event.kind), ['completion', 'completion']);

    const missing = await fetch(`${stub.url}/embeddings`, { method: 'POST', body: '{}' });
    assert.equal(missing.status, 404);
  } finally {
    await stub.close();
  }
});

test('names a chat when FLUJO asks for it, without counting that as a turn of the journey', async () => {
  const turns = [];
  const stub = await startStubModel({ plan: (body) => { turns.push(body); return { role: 'assistant', content: 'An answer.' }; } });
  try {
    const ask = async (system) => (await (await fetch(`${stub.url}/chat/completions`, { method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'system', content: system }, { role: 'user', content: 'Hello' }] }) })).json()).choices[0].message.content;
    assert.equal(await ask('You are helpful.'), 'An answer.');
    assert.equal(await ask(CHAT_NAME_INSTRUCTION), STUB_CHAT_NAME);
    assert.equal(turns.length, 1);
    assert.deepEqual(stub.events.map(({ kind }) => kind), ['completion', 'chat-name']);
  } finally {
    await stub.close();
  }
});
