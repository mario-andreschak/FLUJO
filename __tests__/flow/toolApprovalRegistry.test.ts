import type { ToolDecision } from '@/shared/types/approval';
import OpenAI from 'openai';
import {
  registerPendingApproval,
  resolvePendingApproval,
  listPendingToolCalls,
  clearPendingApprovals,
} from '@/backend/execution/flow/toolApprovalRegistry';

const mkCall = (id: string): OpenAI.ChatCompletionMessageFunctionToolCall => ({
  id,
  type: 'function',
  function: { name: 'do_thing', arguments: '{}' },
});

describe('toolApprovalRegistry', () => {
  it('resolves a registered approval with the decision and clears it', async () => {
    const decision = new Promise<ToolDecision>(resolve =>
      registerPendingApproval('conv-A', mkCall('call-1'), resolve)
    );
    expect(listPendingToolCalls('conv-A').map(c => c.id)).toEqual(['call-1']);

    expect(resolvePendingApproval('conv-A', 'call-1', { approved: true })).toBe(true);
    await expect(decision).resolves.toEqual({ approved: true });
    expect(listPendingToolCalls('conv-A')).toEqual([]);
  });

  it('returns false when resolving an unknown approval', () => {
    expect(resolvePendingApproval('conv-missing', 'nope', { approved: true })).toBe(false);
  });

  it('tracks multiple pending calls and resolves them independently', async () => {
    const p1 = new Promise<ToolDecision>(resolve => registerPendingApproval('conv-B', mkCall('a'), resolve));
    const p2 = new Promise<ToolDecision>(resolve => registerPendingApproval('conv-B', mkCall('b'), resolve));
    expect(listPendingToolCalls('conv-B').length).toBe(2);

    resolvePendingApproval('conv-B', 'a', { approved: false });
    await expect(p1).resolves.toEqual({ approved: false });
    expect(listPendingToolCalls('conv-B').map(c => c.id)).toEqual(['b']);

    resolvePendingApproval('conv-B', 'b', { approved: true });
    await expect(p2).resolves.toEqual({ approved: true });
    expect(listPendingToolCalls('conv-B')).toEqual([]);
  });

  it('clearPendingApprovals rejects every pending call for the conversation', async () => {
    const decision = new Promise<ToolDecision>(resolve =>
      registerPendingApproval('conv-C', mkCall('x'), resolve)
    );
    expect(clearPendingApprovals('conv-C')).toBe(true);
    await expect(decision).resolves.toEqual({ approved: false });
    expect(listPendingToolCalls('conv-C')).toEqual([]);
  });

  it('clearPendingApprovals says that no run of the chat waited when only work beside it asked', () => {
    const answered = jest.fn();
    registerPendingApproval('conv-D', mkCall('of-a-team'), answered, { background: true });
    expect(clearPendingApprovals('conv-D')).toBe(false);
    expect(answered).toHaveBeenCalledWith({ approved: false });
    expect(clearPendingApprovals('conv-D')).toBe(false);
  });
});
