import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { _setConversationLogDirForTests, flushConversationLog, getConversationSequenceDiagnostics } from '@/backend/execution/flow/conversationLog';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';

it('keeps only active sequence owners and reloads a completed chat from its own log', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-sequence-reload-'));
  const previous = _setConversationLogDirForTests(directory);
  const states = getConversationStates();
  const durableId = 'durable-completed-chat';
  const durable = { conversationId: durableId, status: 'running', messages: [], logicalRunId: 'durable-run' } as unknown as SharedState;
  states.set(durableId, durable);
  try {
    expect(executionEventBus.emit(durableId, { type: 'run:start', flowId: 'flow' }).seq).toBe(0);
    expect(executionEventBus.emit(durableId, { type: 'run:done', status: 'completed' }).seq).toBe(1);
    await flushConversationLog(durableId);
    states.delete(durableId);

    const formerLimit = 4096;
    for (let index = 0; index <= formerLimit; index++) {
      const conversationId = `completed-${index}`;
      const state = { conversationId, status: 'running', ephemeral: true, messages: [], logicalRunId: `run-${index}` } as unknown as SharedState;
      states.set(conversationId, state);
      expect(executionEventBus.emit(conversationId, { type: 'run:start', flowId: 'flow' }).seq).toBe(0);
      expect(executionEventBus.emit(conversationId, { type: 'run:done', status: 'completed' }).seq).toBe(1);
      states.delete(conversationId);
    }

    expect(getConversationSequenceDiagnostics().keys).toBeLessThan(formerLimit);
    states.set(durableId, durable);
    expect(executionEventBus.emit(durableId, { type: 'run:start', flowId: 'flow' }).seq).toBe(2);
    await flushConversationLog(durableId);
  } finally {
    states.clear();
    _setConversationLogDirForTests(previous);
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
