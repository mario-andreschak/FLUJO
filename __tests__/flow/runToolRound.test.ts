/** A round of tool calls: each result is in the talk and written down as soon as it is there, in the order of the calls. */
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { runToolRound, type ToolRound } from '@/backend/execution/flow/runToolRound';
import { RunParkedError } from '@/backend/execution/flow/cancellation';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FlujoFunctionToolCall } from '@/shared/types/openai';

const call = (id: string): FlujoFunctionToolCall => ({ id, type: 'function', function: { name: 'send', arguments: '{}' } });
const result = (id: string, content = `${id} worked`): FlujoChatMessage => ({ id: `made-${id}`, role: 'tool', tool_call_id: id, content, timestamp: 1 });
const calls = ['a', 'b', 'c'].map(call);

function roundOf(play: (input: Parameters<typeof ModelHandler.processToolCalls>[0]) => Promise<FlujoChatMessage[]>, stillRunning?: string[]) {
  jest.spyOn(ModelHandler, 'processToolCalls').mockImplementation(async (input) => ({
    success: true, value: { toolCallMessages: await play(input), processedToolCalls: [], ...(stillRunning ? { stillRunning } : {}) },
  }));
  const state = {
    logicalRunId: 'run', status: 'running', currentNodeId: 'step', turnBudgets: { step: 10 },
    messages: [{ id: 'asks', role: 'assistant', content: null, timestamp: 1, tool_calls: calls }],
  } as unknown as SharedState;
  const written: string[] = [];
  const talk = () => state.messages.flatMap((message) => message.role === 'tool' ? [message.tool_call_id] : []).join('');
  const round: ToolRound = {
    state, roundsByStep: new Map([['step', 9]]),
    record: {
      messages: () => undefined,
      toolCalls: async (ended, phase, { effects = [] } = {}) => {
        const goOn = effects.flatMap(({ goesOn, toolCallId }) => goesOn ? [`, ${toolCallId} goes on`] : []).join('');
        written.push(`${phase} ${ended.map(({ id }) => id).join('')} with ${talk() || 'nothing'}${goOn}`);
        return true;
      },
    },
  };
  return { round, state, written };
}
const input = { toolCalls: calls, runId: 'run' };
afterEach(() => jest.restoreAllMocks());

it('writes each result down while the others still run, and all of them stand in the order of their calls', async () => {
  const { round, state, written } = roundOf(async ({ onToolEnd }) => {
    for (const id of ['c', 'a', 'b']) await onToolEnd!(id, result(id));
    return ['a', 'b', 'c'].map((id) => result(id));
  });
  await runToolRound(round, input);
  expect(written).toEqual(['before abc with nothing', 'completed c with c', 'completed a with ac', 'completed abc with abc']);
  expect(state.messages.slice(1).map(({ content }) => content)).toEqual(['a worked', 'b worked', 'c worked\n\n[FLUJO] Tool round 9 of 10.']);
});

it('leaves a call open that waits for a person in a parked chat', async () => {
  const parked = new AbortController();
  const { round, state } = roundOf(async ({ onToolEnd }) => {
    await onToolEnd!('a', result('a'));
    state.pendingInputs = [{ kind: 'question', id: 'q', toolCallId: 'b', questions: [], text: '', askedAt: 1, askedBy: { kind: 'model' } }];
    parked.abort(new RunParkedError());
    await onToolEnd!('b', result('b', 'cancelled'));
    return [result('a'), result('b', 'cancelled'), result('c')];
  });
  await runToolRound({ ...round, signal: parked.signal }, input);
  expect(state.messages.flatMap((message) => message.role === 'tool' ? [message.tool_call_id] : [])).toEqual(['a', 'c']);
});

it('remembers a call that answered "still running" until it ends, but not in another run', async () => {
  let end!: Parameters<typeof ModelHandler.processToolCalls>[0]['onToolEnd'];
  const { round, state, written } = roundOf(async ({ onToolEnd }) => {
    end = onToolEnd;
    return ['a', 'b', 'c'].map((id) => result(id));
  }, ['b']);
  await runToolRound(round, input);
  expect(written.at(-1)).toBe('completed abc with abc, b goes on');
  await end!('b');
  expect(written.at(-1)).toBe('completed b with abc');
  state.logicalRunId = 'next';
  await end!('b');
  expect(written).toHaveLength(3);
});

it('goes on when the end of one call cannot be written down yet: the end of the round does it', async () => {
  const { round, written } = roundOf(async ({ onToolEnd }) => {
    await onToolEnd!('a', result('a'));
    return ['a', 'b', 'c'].map((id) => result(id));
  });
  const { toolCalls } = round.record;
  round.record.toolCalls = async (ended, phase, options) => {
    if (options?.durability) throw new Error('ENOSPC');
    return toolCalls(ended, phase, options);
  };
  expect(await runToolRound(round, input)).toMatchObject({ success: true });
  expect(written.at(-1)).toBe('completed abc with abc');
});

it('says that nobody knows what the calls did when the round fails', async () => {
  const { round, written } = roundOf(async () => { throw new Error('broken'); });
  await expect(runToolRound(round, input)).rejects.toThrow('broken');
  expect(written.at(-1)).toBe('unknown abc with nothing');
});
