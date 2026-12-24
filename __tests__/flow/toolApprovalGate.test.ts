/**
 * FLUJO's one tool-approval gate for runs that ask live (#1284): agent SDKs that
 * own their tool loop, and sub-flows. The registry and event bus are real;
 * durable conversation persistence is covered by the integration tests.
 */
jest.mock('@/backend/execution/flow/pendingInputStore', () => ({
  persistLiveApproval: jest.fn(async () => undefined),
}));
import type OpenAI from 'openai';
import {
  createLiveToolApproval,
  requireApprovalOf,
  ToolApprovalUnavailableError,
  waitForLiveToolDecision,
} from '@/backend/execution/flow/toolApprovalGate';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';

const call = (id: string, name = 'send_email'): OpenAI.ChatCompletionMessageFunctionToolCall => ({
  id, type: 'function', function: { name, arguments: '{"to":"a@b.c"}' },
});

describe('requireApprovalOf', () => {
  it.each([
    [undefined, false],
    [null, false],
    [false, false],
    [true, true],
  ])('reads %p as %p: only true turns approval on', (value, expected) => {
    expect(requireApprovalOf(value)).toBe(expected);
  });
});

describe('waitForLiveToolDecision', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows the call on the card and resolves with the person’s answer', async () => {
    const events: unknown[] = [];
    const unsubscribe = executionEventBus.subscribe('live-approve', (event) => events.push(event));
    const decision = waitForLiveToolDecision('live-approve', call('c1'));
    await Promise.resolve();

    expect(listPendingToolCalls('live-approve').map((pending) => pending.id)).toEqual(['c1']);
    expect(events).toContainEqual(expect.objectContaining({ type: 'run:awaiting_approval' }));
    expect(resolvePendingApproval('live-approve', 'c1', true)).toBe(true);
    await expect(decision).resolves.toBe(true);
    unsubscribe();
  });

  it('stays answerable after six hours', async () => {
    jest.useFakeTimers();
    const decision = waitForLiveToolDecision('live-wait', call('c1'));
    await Promise.resolve();

    jest.advanceTimersByTime(6 * 60 * 60 * 1000);

    expect(listPendingToolCalls('live-wait').map((pending) => pending.id)).toEqual(['c1']);
    expect(resolvePendingApproval('live-wait', 'c1', true)).toBe(true);
    await expect(decision).resolves.toBe(true);
  });

  it('takes the card back when the run stops', async () => {
    const controller = new AbortController();
    const decision = waitForLiveToolDecision('live-abort', call('c1'), { signal: controller.signal });
    await Promise.resolve();

    controller.abort(new Error('stopped'));

    await expect(decision).rejects.toThrow('stopped');
    expect(listPendingToolCalls('live-abort')).toEqual([]);
  });
});

describe('createLiveToolApproval', () => {
  it('adds no gate when nothing can need approval', () => {
    expect(createLiveToolApproval({ conversationId: 'c', requireApproval: false })).toBeUndefined();
  });

  it('never says yes on its own when there is nobody to ask', async () => {
    const gate = createLiveToolApproval({ conversationId: undefined, requireApproval: true });

    await expect(gate!({ id: 'c1', name: 'send_email', args: {} })).rejects.toBeInstanceOf(ToolApprovalUnavailableError);
  });

  it('fails a headless run that asked to fail rather than wait', async () => {
    const gate = createLiveToolApproval({ conversationId: 'c', requireApproval: true, onApprovalRequired: 'fail' });

    await expect(gate!({ id: 'c1', name: 'send_email', args: {} })).rejects.toThrow('approvalPolicy: fail');
    expect(listPendingToolCalls('c')).toEqual([]);
  });

  it('lets a call through that only a step rule could stop, when the rule does not cover it', async () => {
    const gate = createLiveToolApproval({
      conversationId: 'c',
      requireApproval: false,
      stepRequiresApproval: (name) => name === 'write_it',
    });

    await expect(gate!({ id: 'r1', name: 'read_it', args: {} })).resolves.toBe(true);
    const asked = gate!({ id: 'w1', name: 'write_it', args: {} });
    await Promise.resolve();
    expect(listPendingToolCalls('c').map((pending) => pending.id)).toEqual(['w1']);
    resolvePendingApproval('c', 'w1', false);
    await expect(asked).resolves.toBe(false);
  });
});
