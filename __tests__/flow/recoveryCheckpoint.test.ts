jest.mock('@/backend/execution/flow/conversationLog', () => ({
  appendRawForState: jest.fn(async () => undefined),
  flushConversationLog: jest.fn(async () => undefined),
  messagesNotLogged: () => [],
}));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: jest.fn(async () => undefined),
}));

import {
  classifyRecoveryFailure,
  commitToolCheckpoint,
  describeToolEffects,
  initializeRecovery,
  markDanglingToolEffectsUnknown,
  setRecoveryTransition,
} from '@/backend/execution/flow/recoveryCheckpoint';
import type { SharedState } from '@/backend/execution/flow/types';
import type { StorageKey } from '@/shared/types/storage';

const conversationKey = 'conversations/conversation-1' as StorageKey;

function state(overrides: Partial<SharedState> = {}): SharedState {
  return {
    trackingInfo: { executionId: 'exec', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    flowId: 'flow-1',
    conversationId: 'conversation-1',
    status: 'running',
    title: 'Conversation',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('recovery failure classification', () => {
  it('classifies rate limits as retryable and honors retry-after', () => {
    const before = Date.now();
    const result = classifyRecoveryFailure({
      message: 'Too many requests',
      details: { status: 429, code: 'rate_limit', retryAfter: 2 },
    });

    expect(result.classification).toBe('retryable_failure');
    expect(result.failure.category).toBe('rate_limit');
    expect(result.failure.retryable).toBe(true);
    expect(result.retryAfterAt).toBeGreaterThanOrEqual(before + 2_000);
  });

  it('keeps context limits and tool failures manual', () => {
    expect(classifyRecoveryFailure(new Error('maximum context length exceeded'))).toMatchObject({
      classification: 'permanent_failure',
      failure: { category: 'context_limit', retryable: false },
    });
    expect(classifyRecoveryFailure({ error: 'Tool execution failed' })).toMatchObject({
      classification: 'permanent_failure',
      failure: { category: 'tool_failure', retryable: false },
    });
  });

  it('never takes a refusal by the model provider for a failed tool, whatever its words', () => {
    expect(classifyRecoveryFailure({ success: false, error: 'Google refused this request as invalid. Google\'s answer: "Invalid tool name."',
      errorDetails: { status: 400, code: 'request_rejected' } })).toMatchObject({
      classification: 'permanent_failure', failure: { category: 'provider_failure', status: 400, code: 'request_rejected' },
    });
  });

  it('classifies transient connection closes as retryable transport failures', () => {
    expect(classifyRecoveryFailure(new Error('socket closed with ECONNRESET'))).toMatchObject({
      classification: 'retryable_failure',
      failure: { category: 'transport_failure', retryable: true },
    });
  });
});

describe('durable recovery contracts', () => {
  it('keeps cancelled write effects unknown after the tool batch returns', async () => {
    const shared = state({ isCancelled: true, currentNodeId: 'node-1', toolNameMap: {
      write: { server: 'server', tool: 'write', annotations: { readOnlyHint: false, idempotentHint: false } },
    } });
    initializeRecovery(shared, 'run-1');
    const calls = [{ id: 'write-once', type: 'function', function: { name: 'write', arguments: '{}' } }] as any;
    await commitToolCheckpoint(conversationKey, shared, calls, 'before');
    await commitToolCheckpoint(conversationKey, shared, calls, 'completed');
    expect(shared.recovery?.currentCheckpoint).toMatchObject({
      phase: 'tool:unknown', safe: false, effectStatus: 'unknown',
      tools: [expect.objectContaining({ toolCallId: 'write-once', readOnly: false, idempotent: false })],
    });
    expect(shared.recovery?.lastSafeCheckpoint).toBeUndefined();
    expect(shared.recovery?.manualActionRequired).toBe(true);
    expect(shared.recovery?.sideEffectWarning).toMatch(/Automatic replay is disabled/);
  });

  it('retains completed write checkpoints when the batch was not cancelled', async () => {
    const shared = state({ toolNameMap: { write: { server: 'server', tool: 'write' } } });
    initializeRecovery(shared, 'run-1');
    const calls = [{ id: 'write-once', type: 'function', function: { name: 'write', arguments: '{}' } }] as any;
    await commitToolCheckpoint(conversationKey, shared, calls, 'completed');
    expect(shared.recovery?.currentCheckpoint).toMatchObject({ phase: 'tool:after', safe: true, effectStatus: 'completed' });
    expect(shared.recovery?.lastSafeCheckpoint?.id).toBe(shared.recovery?.currentCheckpoint?.id);
    expect(shared.recovery?.manualActionRequired).toBeUndefined();
  });

  it('does not add a side-effect warning for cancelled read-only calls', async () => {
    const shared = state({ isCancelled: true, toolNameMap: {
      lookup: { server: 'server', tool: 'lookup', annotations: { readOnlyHint: true } },
    } });
    initializeRecovery(shared, 'run-1');
    const calls = [{ id: 'read-once', type: 'function', function: { name: 'lookup', arguments: '{}' } }] as any;
    await commitToolCheckpoint(conversationKey, shared, calls, 'completed');
    expect(shared.recovery?.currentCheckpoint).toBeUndefined();
    expect(shared.recovery?.manualActionRequired).toBeUndefined();
  });

  it('preserves a logical run across pause/resume while refreshing ownership', () => {
    const shared = state();
    const initial = initializeRecovery(shared, 'run-1');
    initial.classification = 'paused';
    const resumed = initializeRecovery(shared, 'run-1');

    expect(resumed.version).toBe(1);
    expect(resumed.runId).toBe('run-1');
    expect(resumed.attemptId).toBe(initial.attemptId);
    expect(resumed.classification).toBe('running');
    expect(resumed.ownerId).toBeTruthy();
  });

  it('uses MCP annotations to separate read-only/idempotent and unsafe effects', () => {
    const shared = state({
      toolNameMap: {
        lookup: {
          server: 'server',
          tool: 'lookup',
          annotations: { readOnlyHint: true },
        },
        write: {
          server: 'server',
          tool: 'write',
          annotations: { destructiveHint: true },
        },
      },
    });
    const calls = [
      { id: 'call-read', type: 'function', function: { name: 'lookup', arguments: '{}' } },
      { id: 'call-write', type: 'function', function: { name: 'write', arguments: '{}' } },
    ] as any;

    expect(describeToolEffects(shared, calls)).toEqual([
      expect.objectContaining({ toolCallId: 'call-read', readOnly: true, idempotent: true }),
      expect.objectContaining({ toolCallId: 'call-write', readOnly: false, idempotent: false, destructive: true }),
    ]);
  });

  it('leaves the reason of a run that failed by itself when its open tool call is repaired later', () => {
    const shared = state({ status: 'error', lastError: { message: 'fetch failed', errorClass: 'network' } });
    initializeRecovery(shared, 'run-1');
    setRecoveryTransition(shared, 'retryable_failure');
    markDanglingToolEffectsUnknown(shared);

    expect(shared.recovery).toMatchObject({ classification: 'retryable_failure', manualActionRequired: true, currentCheckpoint: { effectStatus: 'unknown' } });
  });

  it('marks repaired dangling tool effects unknown without replacing legacy status', () => {
    const shared = state({ status: 'error', currentNodeId: 'node-1' });
    initializeRecovery(shared, 'run-1');
    markDanglingToolEffectsUnknown(shared);

    expect(shared.status).toBe('error');
    expect(shared.recovery).toMatchObject({
      version: 1,
      classification: 'interrupted',
      manualActionRequired: true,
      currentCheckpoint: {
        phase: 'tool:unknown',
        nodeId: 'node-1',
        safe: false,
        effectStatus: 'unknown',
      },
      failure: { category: 'tool_failure', retryable: false },
    });
    expect(shared.recovery?.sideEffectWarning).toMatch(/Automatic replay is disabled/);
  });
});
