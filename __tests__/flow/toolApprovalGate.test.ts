/**
 * FLUJO's one tool-approval gate for runs that ask live (#1284): agent SDKs that
 * own their tool loop, and sub-flows. The registry, the event bus and the timer
 * are real; only time is moved forward by hand.
 */
import type OpenAI from 'openai';
import { waitUntil } from '../helpers/waitFor';
import {
  createLiveToolApproval,
  ToolApprovalUnavailableError,
  waitForLiveToolDecision,
} from '@/backend/execution/flow/toolApprovalGate';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';

const call = (id: string, name = 'send_email'): OpenAI.ChatCompletionMessageFunctionToolCall => ({
  id, type: 'function', function: { name, arguments: '{"to":"a@b.c"}' },
});

describe('waitForLiveToolDecision', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows the call on the card and resolves with the person’s answer', async () => {
    const events: unknown[] = [];
    const unsubscribe = executionEventBus.subscribe('live-approve', (event) => events.push(event));
    const decision = waitForLiveToolDecision('live-approve', call('c1'));

    expect(listPendingToolCalls('live-approve').map((pending) => pending.id)).toEqual(['c1']);
    await waitUntil(() => events.length > 0, { waitingFor: 'the card' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'run:awaiting_approval' }));
    expect(resolvePendingApproval('live-approve', 'c1', { approved: true })).toBe(true);
    await expect(decision).resolves.toEqual({ approved: true });
    unsubscribe();
  });

  it('still waits after six hours', async () => {
    jest.useFakeTimers();
    const decision = waitForLiveToolDecision('live-wait', call('c1'));

    jest.advanceTimersByTime(6 * 60 * 60 * 1000);

    expect(listPendingToolCalls('live-wait').map((pending) => pending.id)).toEqual(['c1']);
    expect(resolvePendingApproval('live-wait', 'c1', { approved: true })).toBe(true);
    await expect(decision).resolves.toEqual({ approved: true });
  });

  it('takes the card back when the run stops', async () => {
    const controller = new AbortController();
    const decision = waitForLiveToolDecision('live-abort', call('c1'), { signal: controller.signal });

    controller.abort(new Error('stopped'));

    await expect(decision).rejects.toThrow('stopped');
    expect(listPendingToolCalls('live-abort')).toEqual([]);
  });
});

describe('createLiveToolApproval', () => {
  it('never says yes on its own when there is nobody to ask', async () => {
    const gate = createLiveToolApproval({ conversationId: undefined, level: 'ask' });

    await expect(gate({ id: 'c1', name: 'send_email', args: {} })).rejects.toBeInstanceOf(ToolApprovalUnavailableError);
  });

  it('fails a headless run that asked to fail rather than wait', async () => {
    const gate = createLiveToolApproval({ conversationId: 'c', level: 'ask', onApprovalRequired: 'fail' });

    await expect(gate({ id: 'c1', name: 'send_email', args: {} })).rejects.toThrow('approvalPolicy: fail');
    expect(listPendingToolCalls('c')).toEqual([]);
  });

  it('does not wait in a run that is not saved: no chat would show the card', async () => {
    getConversationStates().set('unsaved', { conversationId: 'unsaved', ephemeral: true, messages: [] } as never);
    const gate = createLiveToolApproval({ conversationId: 'unsaved', level: 'ask' });

    await expect(gate({ id: 'c1', name: 'send_email', args: {} })).rejects.toThrow('this run is not saved');
    expect(listPendingToolCalls('unsaved')).toEqual([]);
    getConversationStates().delete('unsaved');
  });

  it('asks only for what a step rule covers when the chat itself never asks', async () => {
    const gate = createLiveToolApproval({
      conversationId: 'c', level: 'never',
      toolNameMap: { mcp_read_1: { server: 'srv', tool: 'read_it' }, mcp_write_2: { server: 'srv', tool: 'write_it', requiresApproval: true } },
    });

    await expect(gate({ id: 'r1', name: 'mcp_read_1', args: {} })).resolves.toEqual({ approved: true });
    const asked = gate({ id: 'w1', name: 'srv__write_it', offeredAs: 'mcp_write_2', args: {} });
    await waitUntil(() => listPendingToolCalls('c').length > 0, { waitingFor: 'the card' });
    expect(listPendingToolCalls('c')).toEqual([expect.objectContaining({ id: 'w1', asks: { app: 'srv', tool: 'write_it', reason: 'step' } })]);
    resolvePendingApproval('c', 'w1', { approved: false, said: 'Not now.' });
    await expect(asked).resolves.toEqual({ approved: false, said: 'Not now.' });
  });
});
