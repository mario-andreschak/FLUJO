/**
 * #1975: a model run that called a tool of whoever asked waits, alive, for the
 * result, and never blocks anything for good (docs/features/caller-tools.md).
 */
import os from 'node:os';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ClientToolRelay, CompletionResult } from '@/backend/services/model/adapters/types';
import {
  cancelClientToolTurn,
  continueClientToolTurn,
  parkedClientToolTurnCount,
  startClientToolTurn,
  type TurnRunHooks,
  type TurnStop,
} from '@/backend/services/model/clientTools/clientToolTurns';
import { callToolResultOf } from '@/backend/services/model/clientTools/directTurn';
import { isCallerToolId } from '@/backend/services/model/clientTools/callerToolIds';
import { TOOL_ERROR_MARK } from '@/shared/toolResultLabels';
import { nextTurn, waitUntil } from '../helpers/waitFor';

const done = (text: string): CompletionResult => ({
  completion: {
    id: 'c', object: 'chat.completion', created: 0, model: 'm',
    choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: text, refusal: null } }],
  },
});
const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const textOf = (result: CallToolResult) => result.content.map(part => (part.type === 'text' ? part.text : '')).join('');

type Run = (relay: ClientToolRelay, hooks: TurnRunHooks) => Promise<CompletionResult>;
const start = (run: Run, workspace = 'w1', modelKey = 'm1', signal?: AbortSignal) =>
  startClientToolTurn({ workspace, modelKey, run, hooks: signal ? { signal } : {} });
const answer = (stop: TurnStop, values: string[], workspace = 'w1', modelKey = 'm1') => {
  if (stop.kind !== 'calls') throw new Error(`expected calls, got ${stop.kind}`);
  return continueClientToolTurn({ workspace, modelKey, results: stop.calls.map((call, index) => ({ callId: call.id, result: text(values[index]) })) });
};
const calls = (stop: TurnStop) => (stop.kind === 'calls' ? stop.calls : []);

it('tells the waiting model that the app\'s tool failed, as the request translation wrote it down', () => {
  expect(callToolResultOf(`${TOOL_ERROR_MARK}command not found`)).toEqual({ content: [{ type: 'text', text: 'command not found' }], isError: true });
  expect(callToolResultOf('all good')).toEqual({ content: [{ type: 'text', text: 'all good' }] });
});

const previousWait = process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS;
afterEach(async () => {
  if (previousWait === undefined) delete process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS;
  else process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS = previousWait;
  jest.restoreAllMocks();
});

it('parks at a call, hands it out with an unguessable FLUJO id, and continues the same run with the result', async () => {
  let runs = 0;
  const first = await start(async (relay, hooks) => {
    runs++;
    hooks.onModelDelta({ messageId: 'x', contentDelta: 'Let me look. ' });
    const result = await relay.call({ name: 'lookup', arguments: '{"city":"Graz"}' }, hooks.signal);
    return done(`Graz: ${textOf(result)}`);
  });
  expect(first).toMatchObject({ kind: 'calls', text: 'Let me look. ', calls: [{ name: 'lookup', arguments: '{"city":"Graz"}' }] });
  expect(isCallerToolId(calls(first)[0].id)).toBe(true);
  expect(calls(first)[0].id).toMatch(/^call_flujo_[0-9a-f]{32}$/);
  expect(parkedClientToolTurnCount()).toBe(1);

  const second = await answer(first, ['sunny'])!;
  expect(second).toEqual({ kind: 'done', result: done('Graz: sunny') });
  expect(runs).toBe(1);
  expect(parkedClientToolTurnCount()).toBe(0);
});

it('sends the calls of one step together, also when the model announces them first', async () => {
  const quiet = await start(async (relay, hooks) => {
    const [a, b] = await Promise.all([
      relay.call({ name: 'a', arguments: '{}' }, hooks.signal),
      nextTurn().then(nextTurn).then(() => relay.call({ name: 'b', arguments: '{}' }, hooks.signal)),
    ]);
    return done(`${textOf(a)}${textOf(b)}`);
  });
  expect(calls(quiet).map(call => call.name)).toEqual(['a', 'b']);
  expect(await answer(quiet, ['1', '2'])).toEqual({ kind: 'done', result: done('12') });

  let announcedAt = 0;
  const announced = await start(async (relay, hooks) => {
    relay.announce!([{ name: 'a', arguments: '{}', providerCallId: 'p1' }, { name: 'b', arguments: '{}', providerCallId: 'p2' }]);
    announcedAt = Date.now();
    const a = await relay.call({ name: 'a', arguments: '{}', providerCallId: 'p1' }, hooks.signal);
    // The second handler only starts after the first answered: its result already waits in the turn.
    const b = await relay.call({ name: 'b', arguments: '{}', providerCallId: 'p2' }, hooks.signal);
    return done(`${textOf(a)}${textOf(b)}`);
  });
  expect(Date.now() - announcedAt).toBeLessThan(200);
  expect(calls(announced).map(call => call.name)).toEqual(['a', 'b']);
  expect(await answer(announced, ['x', 'y'])).toEqual({ kind: 'done', result: done('xy') });
});

it('never hands out an announced call the model already has an answer for', async () => {
  const stop = await start(async (relay, hooks) => {
    relay.announce!([{ name: 'a', arguments: '{"city":1}', providerCallId: 'refused' }]);
    relay.withdraw!('refused');
    relay.announce!([{ name: 'a', arguments: '{"city":"Graz"}', providerCallId: 'retried' }]);
    return done(textOf(await relay.call({ name: 'a', arguments: '{"city":"Graz"}', providerCallId: 'retried' }, hooks.signal)));
  });
  expect(calls(stop).map(call => call.arguments)).toEqual(['{"city":"Graz"}']);
  expect(await answer(stop, ['sunny'])).toEqual({ kind: 'done', result: done('sunny') });
});

it('releases a run nobody answers, and a late result then finds no run to continue', async () => {
  process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS = '40';
  let runSignal!: AbortSignal;
  const running = jest.fn(async (relay: ClientToolRelay, hooks: TurnRunHooks) => {
    runSignal = hooks.signal;
    await relay.call({ name: 'a', arguments: '{}' }, hooks.signal);
    return done('never');
  });
  const stop = await start(running);
  await waitUntil(() => runSignal.aborted, { waitingFor: 'the run to be released' });
  expect(parkedClientToolTurnCount()).toBe(0);
  expect(answer(stop, ['late'])).toBeUndefined();
});

it('Stop of the request that listens releases the run', async () => {
  const request = new AbortController();
  let runSignal!: AbortSignal;
  const stop = start(async (relay, hooks) => {
    runSignal = hooks.signal;
    await new Promise(resolve => hooks.signal.addEventListener('abort', resolve));
    return done('late');
  }, 'w1', 'm1', request.signal);
  await nextTurn();
  request.abort();
  expect(await stop).toMatchObject({ kind: 'failed', error: { code: 'client_tool_turn_released' } });
  expect(runSignal.aborted).toBe(true);
});

it('a caller can stop a waiting run by its call ids', async () => {
  let runSignal!: AbortSignal;
  const stop = await start(async (relay, hooks) => {
    runSignal = hooks.signal;
    await relay.call({ name: 'a', arguments: '{}' }, hooks.signal);
    return done('never');
  });
  expect(await cancelClientToolTurn(calls(stop).map(call => call.id))).toBe(true);
  expect(runSignal.aborted).toBe(true);
  expect(await cancelClientToolTurn(calls(stop).map(call => call.id))).toBe(false);
});

it('a result only continues a run of the same workspace and model', async () => {
  const stop = await start(async (relay, hooks) => done(textOf(await relay.call({ name: 'a', arguments: '{}' }, hooks.signal))));
  expect(answer(stop, ['x'], 'w2', 'm1')).toBeUndefined();
  expect(answer(stop, ['x'], 'w1', 'm2')).toBeUndefined();
  expect(await answer(stop, ['x'])).toEqual({ kind: 'done', result: done('x') });
});

it('keeps at most one waiting run per GiB of memory, releasing the least recently used first', async () => {
  jest.spyOn(os, 'totalmem').mockReturnValue(2 * 1024 ** 3);
  const signals: AbortSignal[] = [];
  const park = () => start(async (relay, hooks) => {
    signals.push(hooks.signal);
    return done(textOf(await relay.call({ name: 'a', arguments: '{}' }, hooks.signal)));
  });
  const first = await park();
  const second = await park();
  await park();
  expect(signals.map(signal => signal.aborted)).toEqual([true, false, false]);
  expect(answer(first, ['x'])).toBeUndefined();
  expect(await answer(second, ['y'])).toEqual({ kind: 'done', result: done('y') });
  await cancelClientToolTurn([]);
});

const shutdownHookOfThisFilesModule = () => process.listeners('exit')
  .filter(listener => /FLUJO is shutting down/.test(String(listener)))
  .at(-1);

it('FLUJO shutting down releases every waiting run', async () => {
  let runSignal!: AbortSignal;
  await start(async (relay, hooks) => {
    runSignal = hooks.signal;
    return done(textOf(await relay.call({ name: 'a', arguments: '{}' }, hooks.signal)));
  });
  const exitHook = shutdownHookOfThisFilesModule();
  expect(exitHook).toBeDefined();
  (exitHook as () => void)();
  expect(runSignal.aborted).toBe(true);
});
