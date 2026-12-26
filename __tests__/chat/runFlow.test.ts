/**
 * Tests for the flow-as-callable keystone (runFlow).
 *
 * runFlow is the extracted core that the OpenAI route, subflows (#13), and the
 * scheduler (#10) all share. The two behaviors these tests pin down are the
 * ones consumers depend on and that the legacy OpenAI path never had:
 *   1. `prompt` maps to a single user message and the flow runs to completion,
 *      returning the final assistant content as `outputText`.
 *   2. `mode: 'ephemeral'` runs the flow in transient state and writes NOTHING
 *      to the conversations/* store, and the transient state is dropped from the
 *      in-memory map once the run reaches a terminal status.
 *
 * Like the other chat tests, the engine (FlowExecutor) is stubbed with a tiny
 * start->process->finish state machine, so there is no network/model call.
 */
import type { FlowExecutionAuthority, SharedState, SubflowInvocation, SubflowNodeParams } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { IMPLICIT_SUBFLOW_RETURN_ACTION } from '@/backend/execution/flow/types';
import type { PersonaInstructionContext } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import {
  hashBehaviorFlow,
  hashLegacyBehaviorFlow,
} from '@/backend/services/enduringAgents/behaviorRevisions';

const START = '077cfac0-start';
const PROCESS = 'ef2a3c01-process';
const FLOW_ID = 'flow-1';

function behaviorFlow(id: string, marker: string): Flow {
  return {
    id,
    name: `Persona Behavior ${marker}`,
    nodes: [],
    edges: [],
  } as Flow;
}

function personaInstructionContext(
  activityId = 'activity-1',
  overrides: Partial<PersonaInstructionContext> = {},
): PersonaInstructionContext {
  return {
    schemaVersion: 1,
    personaId: 'persona-1',
    activityId,
    behaviorRevisionId: 'behavior-revision-1',
    behaviorContentHash: 'a'.repeat(64),
    behaviorSlotKey: 'primary',
    rootFlowId: FLOW_ID,
    roleVersionId: 'role-version-1',
    personaName: 'Ada',
    personaMission: 'Help the user.',
    roleName: 'Developer',
    roleMission: 'Follow the authored Behavior.',
    instruction: '# TRUSTED PERSONA CONTEXT\nFrozen identity instructions.',
    ...overrides,
  };
}

// Records every state handed to persistConversationState, so we can assert that
// an ephemeral run persists nothing while a conversation run does.
const persistedStates: SharedState[] = [];
const mockMessageFiles = new Map<string, FlujoChatMessage[]>();
const boundaryTrace: string[] = [];
const mockLoadItem = jest.fn(async (..._args: unknown[]) => (
  undefined as SharedState | undefined
));

jest.mock('@/backend/execution/flow/FlowExecutor', () => {
  const S = '077cfac0-start';
  const P = 'ef2a3c01-process';
  const EDGE = `${S}->${P}`;
  const FINAL = 'FINAL_RESPONSE';
  const conversationStates = jest.requireActual('@/backend/execution/flow/conversationStateRegistry').getConversationStates();
  return {
    FlowExecutor: {
      conversationStates,
      clearFlowCache: jest.fn(),
      // start hands off to process; process produces a final answer.
      executeStep: jest.fn(async (sharedState: any) => {
        const nodeId = sharedState.currentNodeId ?? S;
        boundaryTrace.push(`step:${nodeId}`);
        sharedState.currentNodeId = nodeId;
        if (nodeId === S) {
          return { sharedState, action: EDGE };
        }
        sharedState.lastResponse = 'Hello from the process node';
        sharedState.messages.push({
          role: 'assistant',
          content: 'Hello from the process node',
          id: 'assistant-1',
          timestamp: 1,
          processNodeId: P,
        });
        return { sharedState, action: FINAL };
      }),
      resolveHandoff: jest.fn(async (sharedState: any, action: string) => {
        if (sharedState.currentNodeId === S && action === EDGE) {
          return { isSuccessorEdge: true, targetNodeId: P };
        }
        return { isSuccessorEdge: false, targetNodeId: null };
      }),
      peekNextNodeId: jest.fn(async (sharedState: any) => sharedState.currentNodeId ?? S),
    },
  };
});

// Mock the storage layer BELOW persistConversationState, so the ephemeral
// guarantee is exercised through the REAL chokepoint (which refuses states
// with `ephemeral: true`) rather than through a mock of it.
const mockTrash: unknown[] = [];
jest.mock('@/utils/storage/backend', () => ({
  listCollectionItems: jest.fn(async () => mockTrash),
  loadItem: (...args: unknown[]) => mockLoadItem(...args),
  withConversationSnapshot: async (id: string, consume: (state: SharedState | undefined) => Promise<unknown>) => jest.requireActual('@/backend/execution/flow/conversationLogReadAdmission').withConversationLogReadAdmission(100, async () => consume(await mockLoadItem(`conversations/${id}`, undefined))),
  saveItem: jest.fn(async (key: string, value: any) => {
    const saved = JSON.parse(JSON.stringify(value));
    if (key.startsWith('conversation-messages/')) { mockMessageFiles.set(key, saved); return; }
    boundaryTrace.push('persist');
    persistedStates.push(jest.requireActual('../helpers/savedChat').chatInOnePiece(key, saved, mockMessageFiles));
  }),
  // issue #126: persist/load choke points now validate the conversation id.
  assertSafeCollectionId: (id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error(`Unsafe collection item id: ${JSON.stringify(id)}`);
    }
  },
}));

// runFlow resolves a "flow-<name>" model via flowService.getFlowByName; give it
// a flow with a known id. flowId-based runs skip this entirely.
jest.mock('@/backend/services/flow/index', () => ({
  flowService: {
    loadFlows: jest.fn(async () => [{ id: 'flow-1', name: 'TestFlow' }]),
    getFlow: jest.fn(async () => ({ id: 'flow-1', name: 'TestFlow', nodes: [], edges: [] })),
    getFlowByName: jest.fn(async (name: string) => (
      name === 'TestFlow' ? { id: 'flow-1', name: 'TestFlow', nodes: [], edges: [] } : null
    )),
  },
}));

// The pre-run consistency check runs at the start of every fresh run. The
// stub flows here have no nodes (the engine is stubbed too), so let the check
// pass by default; the preflight test overrides this per-call.
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: jest.fn(async () => ({ issues: [], errorCount: 0, warningCount: 0, isRunnable: true })),
  validateFlowObjectForRun: jest.fn(async () => ({ issues: [], errorCount: 0, warningCount: 0, isRunnable: true })),
}));

jest.mock('@/backend/services/statistics', () => {
  const actual = jest.requireActual('@/backend/services/statistics');
  return { ...actual, recordStatisticsEvent: jest.fn() };
});

jest.mock('@/backend/execution/flow/cancellationCoordinator', () => {
  const actual = jest.requireActual('@/backend/execution/flow/cancellationCoordinator');
  return { ...actual, registerCancellableRun: jest.fn(actual.registerCancellableRun) };
});

import {
  runFlow as runFlowWithContext,
  type FlowRunInput,
  type FlowRunMessageInput,
} from '@/backend/execution/flow/runFlow';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { validateFlowForRun, validateFlowObjectForRun } from '@/backend/execution/flow/validateFlowForRun';
import { flowService } from '@/backend/services/flow/index';
import { modelService } from '@/backend/services/model';
import { getFlowRunEventBus, type FlowEvent } from '@/backend/services/scheduler/flowRunEventBus';
import { recordStatisticsEvent } from '@/backend/services/statistics';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { readConversationLog, projectMessages } from '@/backend/execution/flow/conversationLog';
import { registerCancellableRun } from '@/backend/execution/flow/cancellationCoordinator';
import { acquireWorkspaceRunBarrier } from '@/backend/execution/flow/runBarrier';
import { withConversationExecutionLock, isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { acquireFlowRunAdmission, getFlowRunAdmissionDiagnostics } from '@/backend/execution/flow/runAdmission';
import { saveItem } from '@/utils/storage/backend';
import { promises as sequenceFs } from 'node:fs';
import sequencePath from 'node:path';
import sequenceOs from 'node:os';
import { _setConversationLogDirForTests, flushConversationLog, allocateSeq } from '@/backend/execution/flow/conversationLog';
import { ConversationSequenceSafetyError } from '@/backend/execution/flow/conversationLogSequence';
import { ConversationPublicationError, publishConversation, getConversationPublicationDiagnostics,
} from '@/backend/execution/flow/conversationPublication';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { SubflowNode } from '@/backend/execution/flow/nodes/SubflowNode';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';

const runFlow = (input: Omit<FlowRunInput, 'source'>) =>
  runFlowWithContext({ ...input, source: 'api' });

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;

beforeEach(() => {
  persistedStates.length = 0;
  boundaryTrace.length = 0;
  mockLoadItem.mockReset();
  mockLoadItem.mockResolvedValue(undefined);
  conversationStates.clear();
  (FlowExecutor.executeStep as jest.Mock).mockClear();
  (recordStatisticsEvent as jest.Mock).mockClear();
});

describe('Conversation sequence safety before execution', () => {
  let directory: string, previous: string;
  const id = 'sequence-safety-owner';
  beforeEach(async () => {
    directory = await sequenceFs.mkdtemp(sequencePath.join(sequenceOs.tmpdir(), 'flujo-run-sequence-'));
    previous = _setConversationLogDirForTests(directory);
  });
  afterEach(async () => {
    await flushConversationLog(id);
    _setConversationLogDirForTests(previous);
    await sequenceFs.rm(directory, { recursive: true, force: true });
  });

  it('refuses an unsafe cold log before registering, mutating paused ownership, or executing a provider step', async () => {
    const owner = { conversationId: id, status: 'paused_debug', messages: [{ id: 'original', role: 'user', content: 'keep me', timestamp: 1 }],
      logicalRunId: 'original-run', flowId: FLOW_ID, title: 'Owner', createdAt: 1, updatedAt: 1,
      trackingInfo: { executionId: 'original-execution', startTime: 1, nodeExecutionTracker: [] } } as SharedState;
    conversationStates.set(id, owner);
    await sequenceFs.writeFile(sequencePath.join(directory, `${id}.jsonl`), '{"seq":9007199254740992}\n');
    await expect(runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'new input' }))
      .rejects.toMatchObject({ code: 'CONVERSATION_SEQUENCE_EXHAUSTED', status: 503 });
    expect(conversationStates.get(id)).toBe(owner);
    expect(owner).toMatchObject({ status: 'paused_debug', logicalRunId: 'original-run', messages: [{ content: 'keep me' }] });
    expect(FlowExecutor.executeStep).not.toHaveBeenCalled();
    expect(persistedStates).toHaveLength(0);
    expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 0, reservedBytes: 0 });
  });

  it('finalizes an owned run when its initial running checkpoint exhausts after run:start', async () => {
    await sequenceFs.writeFile(sequencePath.join(directory, `${id}.jsonl`), `{"seq":${Number.MAX_SAFE_INTEGER - 2}}\n`);
    const result = await runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'Preserve startup input' });
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ details: { code: 'CONVERSATION_SEQUENCE_EXHAUSTED' }, statusCode: 503 });
    expect(FlowExecutor.executeStep).not.toHaveBeenCalled();
    expect(result.messages.some(message => message.content === 'Preserve startup input')).toBe(true);
    expect(persistedStates.at(-1)?.status).toBe('error');
    expect(persistedStates.at(-1)?.recovery?.classification).not.toBe('running');
    expect(isConversationExecutionLocked(id)).toBe(false);
    expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 0, reservedBytes: 0 });
  });

  it.each(['transition', 'done'] as const)('finalizes late %s exhaustion after a successful actual execution', async boundary => {
    await sequenceFs.writeFile(sequencePath.join(directory, `${id}.jsonl`), `{"seq":${Number.MAX_SAFE_INTEGER - 30}}\n`);
    (FlowExecutor.executeStep as jest.Mock).mockImplementationOnce(async (state: SharedState) => {
      while (true) {
        try {
          const seq = allocateSeq(id);
          if (seq === Number.MAX_SAFE_INTEGER - (boundary === 'done' ? 3 : 2)) break;
        } catch { break; }
      }
      // Retain the actual provider outcome independently of terminal logging.
      state.lastResponse = 'Actual dispatched answer';
      state.messages[0] = { ...state.messages[0], content: 'Actual dispatched answer' };
      return { sharedState: state, action: 'FINAL_RESPONSE' };
    });
    const result = await runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'canonical input' });
    expect(FlowExecutor.executeStep).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ details: { code: 'CONVERSATION_SEQUENCE_EXHAUSTED' }, statusCode: 503 });
    expect(result.messages.some(message => message.content === 'Actual dispatched answer')).toBe(true);
    expect(persistedStates.at(-1)?.status).toBe('error');
    await flushConversationLog(id);
    const lastEvent = JSON.parse((await sequenceFs.readFile(sequencePath.join(directory, `${id}.jsonl`), 'utf8')).trim().split('\n').at(-1)!);
    if (boundary === 'done') expect(lastEvent).toMatchObject({ type: 'recovery:transition', recovery: { classification: 'completed' } });
    else expect(lastEvent).toMatchObject({ type: 'recovery:checkpoint', checkpoint: { phase: 'node:after' } });
    expect(isConversationExecutionLocked(id)).toBe(false);
    expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 0, reservedBytes: 0 });
  });

  it.each(['transition', 'done'] as const)('retains a folded terminal visit after late %s failure and retries without child dispatch or duplicate fold', async boundary => {
    const failure = new ConversationSequenceSafetyError('CONVERSATION_SEQUENCE_IO', 'temporary terminal publication failure');
    const originalStep = (FlowExecutor.executeStep as jest.Mock).getMockImplementation()!;
    const invocation: SubflowInvocation = {
      version: 1, id: 'folded-visit', parentConversationId: id, parentNodeId: PROCESS,
      status: 'folded', depth: 1, showSteps: false, concurrencyLimit: 1, joinSeparator: '\n\n',
      errorStrategy: 'collect-all', sharedInput: { prompt: 'original child task' }, createdAt: 1, updatedAt: 1,
      foldedAt: 1, foldReceipt: { version: 1, id: 'folded-visit:fold:v1', action: 'FINAL_RESPONSE',
        messageIds: ['folded-visit:fold:v1:joined:0'] },
      lanes: [{ id: 'original-lane', index: 0, count: 1, subflowId: 'child-flow', conversationId: 'original-child',
        status: 'completed', attempt: 1, updatedAt: 1, outputText: 'Already folded child result' }],
    };
    (FlowExecutor.executeStep as jest.Mock).mockImplementationOnce(async (state: SharedState) => {
      state.currentNodeId = PROCESS;
      state.flowSnapshot = { id: FLOW_ID, name: 'TestFlow', nodes: [], edges: [] };
      state.lastResponse = 'Already folded child result';
      state.messages.push({ id: 'folded-visit:fold:v1:joined:0', role: 'assistant', content: state.lastResponse, timestamp: 1 });
      state.subflowInvocations = { [invocation.id]: invocation };
      state.activeSubflowInvocationByNode = { [PROCESS]: invocation.id };
      return { sharedState: state, action: 'FINAL_RESPONSE' };
    });
    const originalEmitterFor = executionEventBus.emitterFor.bind(executionEventBus);
    let injectedFailures = 0;
    const emitter = jest.spyOn(executionEventBus, 'emitterFor').mockImplementation((conversationId, onAdmitted) => {
      const forward = originalEmitterFor(conversationId, onAdmitted);
      return event => {
        if (conversationId === id && (boundary === 'done' ? event.type === 'run:done'
          : event.type === 'recovery:transition' && event.recovery.classification === 'completed')) {
          injectedFailures++;
          throw failure;
        }
        forward(event);
      };
    });
    try {
      const failed = await runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'original user task' });
      expect(injectedFailures).toBe(1);
      expect(failed.status).toBe('error');
      expect(failed.error).toMatchObject({ details: { code: failure.code } });
      const saved = structuredClone(persistedStates.at(-1)!);
      expect(saved).toMatchObject({ status: 'error', currentNodeId: PROCESS,
        activeSubflowInvocationByNode: { [PROCESS]: invocation.id } });
      expect(saved.subflowInvocations![invocation.id].foldReceipt?.continuedAt).toBeUndefined();
      const messages = JSON.stringify(saved.messages);
      emitter.mockRestore();
      conversationStates.delete(id);
      mockLoadItem.mockResolvedValue(saved);
      const node = new SubflowNode();
      const params = { id: PROCESS, type: 'subflow', properties: { subflowId: 'child-flow', saveConversation: true } } as SubflowNodeParams;
      (FlowExecutor.executeStep as jest.Mock).mockImplementationOnce(async (state: SharedState) => {
        const prep = await node.prep(state, params);
        expect(prep.invocationId).toBe(invocation.id);
        const output = await node.execCore(prep);
        const action = await node.post(prep, output, state, params);
        return { sharedState: state, action };
      });
      const retried = await runFlow({ flowId: FLOW_ID, conversationId: id, userTurn: false });
      expect(retried.status).toBe('completed');
      expect(FlowExecutor.executeStep).toHaveBeenCalledTimes(2); // Parent step once per attempt; no child run.
      expect(JSON.stringify(retried.messages)).toBe(messages);
      expect(retried.sharedState.subflowInvocations![invocation.id].lanes[0]).toMatchObject({
        id: 'original-lane', conversationId: 'original-child', status: 'completed', attempt: 1,
      });
      expect(persistedStates.at(-1)?.activeSubflowInvocationByNode?.[PROCESS]).toBeUndefined();
      expect(persistedStates.at(-1)?.subflowInvocations![invocation.id].foldReceipt?.continuedAt).toEqual(expect.any(Number));
      expect(injectedFailures).toBe(1);
    } finally {
      emitter.mockRestore();
      (FlowExecutor.executeStep as jest.Mock).mockReset().mockImplementation(originalStep);
    }
  });

  it.each(['throw', 'result'] as const)('preserves a primary tool %s when the unknown-effect checkpoint exhausts', async outcome => {
    await sequenceFs.writeFile(sequencePath.join(directory, `${id}.jsonl`), `{"seq":${Number.MAX_SAFE_INTEGER - 30}}\n`);
    const call = { id: 'actual-write-call', type: 'function' as const, function: { name: 'write_external', arguments: '{}' } };
    conversationStates.set(id, { conversationId: id, flowId: FLOW_ID, status: 'paused_debug', currentNodeId: PROCESS,
      title: 'Tool owner', createdAt: 1, updatedAt: 1, messages: [{ id: 'canonical-tool-call', role: 'assistant', content: '', tool_calls: [call], timestamp: 1 }],
      debugPendingToolCalls: [call], trackingInfo: { executionId: 'tool-owner', startTime: 1, nodeExecutionTracker: [] } } as SharedState);
    const original = new Error('Original actual tool rejection');
    const tool = jest.spyOn(ModelHandler, 'processToolCalls').mockImplementationOnce(async () => {
      while (true) { try { allocateSeq(id); } catch { break; } }
      if (outcome === 'throw') throw original;
      return { success: false, error: { type: 'mcp' as const, message: original.message,
        code: 'actual_tool_failure', serverName: 'fixture-writer', operation: 'write_external' } };
    });
    try {
      const result = await runFlow({ flowId: FLOW_ID, conversationId: id, continueDebug: true });
      expect(tool).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('error');
      expect(JSON.stringify(result.error)).toContain(original.message);
      expect(result.messages.some(message => message.id === 'canonical-tool-call')).toBe(true);
      expect(persistedStates.some(state => state.recovery?.currentCheckpoint?.effectStatus === 'unknown')).toBe(true);
      expect(persistedStates.at(-1)?.status).toBe('error');
      expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 0, reservedBytes: 0 });
    } finally { tool.mockRestore(); }
  });

  it('keeps the first sequence failure and canonical history without recursively failing error/run:done emission', async () => {
    const failure = new ConversationSequenceSafetyError('CONVERSATION_SEQUENCE_EXHAUSTED', 'fixture exhaustion');
    const physicalDispatch = jest.fn();
    const emit = jest.fn(event => {
      if (event.type === 'model:dispatch' || event.type === 'error' || event.type === 'run:done') throw failure;
    });
    (FlowExecutor.executeStep as jest.Mock).mockImplementationOnce(async (sharedState: SharedState, forward: (event: unknown) => void) => {
      sharedState.messages.push({ id: 'canonical-before-refusal', role: 'assistant', content: 'Retain this existing history.', timestamp: 1 });
      forward({ type: 'model:dispatch', dispatchId: 'blocked-dispatch' });
      physicalDispatch();
      return { sharedState, action: 'FINAL_RESPONSE' };
    });
    const result = await runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'original user input', emit });
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ details: { code: failure.code }, statusCode: 503 });
    expect(physicalDispatch).not.toHaveBeenCalled();
    expect(result.messages.some(message => message.id === 'canonical-before-refusal')).toBe(true);
    expect(emit.mock.calls.filter(([event]) => event.type === 'model:dispatch')).toHaveLength(1);
    expect(emit.mock.calls.some(([event]) => event.type === 'error' || event.type === 'run:done')).toBe(false);
    expect(persistedStates.at(-1)?.status).toBe('error');
  });

  it('preserves an original provider failure when a custom child recovery append subsequently exhausts', async () => {
    await sequenceFs.writeFile(sequencePath.join(directory, `${id}.jsonl`), `{"seq":${Number.MAX_SAFE_INTEGER - 30}}\n`);
    const original = new Error('Original provider rejection remains authoritative');
    (FlowExecutor.executeStep as jest.Mock).mockImplementationOnce(async (sharedState: SharedState) => {
      sharedState.messages.push({ id: 'real-dispatch-history', role: 'assistant', content: 'Previously recorded provider history', timestamp: 1 });
      for (let count = 0; count < 40; count++) {
        try { allocateSeq(id); }
        catch (error) { expect(error).toMatchObject({ code: 'CONVERSATION_SEQUENCE_EXHAUSTED' }); break; }
      }
      throw original;
    });
    const result = await runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'original input', emit: () => undefined });
    expect(result.status).toBe('error');
    expect(result.error?.message).toBe(original.message);
    expect(result.messages.some(message => message.id === 'real-dispatch-history')).toBe(true);
    expect(persistedStates.at(-1)?.status).toBe('error');
  });

  it('refuses dispatch after publication pressure and preserves the canonical owner through cleanup', async () => {
    const failure = new ConversationPublicationError('CONVERSATION_PUBLICATION_IO', 'fixture pressure');
    const physicalDispatch = jest.fn();
    (FlowExecutor.executeStep as jest.Mock).mockImplementationOnce(async (sharedState: SharedState, forward: (event: unknown) => void) => {
      sharedState.messages.push({ id: 'publication-owner', role: 'assistant', content: 'Keep the canonical owner', timestamp: 1 });
      forward({ type: 'model:dispatch', dispatchId: 'blocked' }); physicalDispatch();
      return { sharedState, action: 'FINAL_RESPONSE' };
    });
    const result = await runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'input', emit: event => {
      if (event.type === 'model:dispatch') throw failure;
    } });
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ details: { code: failure.code }, statusCode: 503 });
    expect(physicalDispatch).not.toHaveBeenCalled();
    expect(result.messages.some(message => message.id === 'publication-owner')).toBe(true);
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(0);
  });

  it('does not fail a run because many publications are queued ahead of its events', async () => {
    const physicalDispatch = jest.fn();
    (FlowExecutor.executeStep as jest.Mock).mockImplementationOnce(async (sharedState: SharedState, forward: (event: unknown) => void) => {
      let release!: () => void;
      const blocked = new Promise<void>(resolve => { release = resolve; });
      const pending: Promise<void>[] = [];
      for (let index = 0; index < 200; index++) {
        pending.push(publishConversation('default-emitter-capacity', null, async () => blocked));
      }
      sharedState.messages.push({ id: 'default-publication-owner', role: 'assistant', content: 'Retain canonical history', timestamp: 1 });
      try {
        forward({ type: 'model:dispatch', dispatchId: 'blocked' });
        physicalDispatch();
        return { sharedState, action: 'FINAL_RESPONSE' };
      } finally { release(); await Promise.all(pending); }
    });
    const result = await runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'input' });
    expect(result.status).toBe('completed');
    expect(result.error).toBeUndefined();
    expect(physicalDispatch).toHaveBeenCalledTimes(1);
    expect(result.messages.some(message => message.id === 'default-publication-owner')).toBe(true);
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(0);
  });

  it.each([false, true])('surfaces terminal publication failure while preserving an earlier execution failure (%s)', async originalFailure => {
    const primary = new Error('Original provider failure');
    if (originalFailure) (FlowExecutor.executeStep as jest.Mock).mockRejectedValueOnce(primary);
    const save = saveItem as jest.Mock, previousSave = save.getMockImplementation()!;
    const publication = new ConversationPublicationError('CONVERSATION_PUBLICATION_IO', 'snapshot device failed');
    save.mockImplementation(async (key: string, value: SharedState) => {
      if (value.status === 'completed' || value.status === 'error') throw publication;
      return previousSave(key, value);
    });
    try {
      const result = await runFlow({ flowId: FLOW_ID, conversationId: id, prompt: 'Preserve input', mode: 'conversation' });
      expect(result.status).toBe('error');
      if (originalFailure) expect(result.error?.message).toBe(primary.message);
      else expect(result.error).toMatchObject({ details: { code: publication.code } });
      expect(result.messages.some(message => message.role === 'user' && message.content === 'Preserve input')).toBe(true);
      expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(0);
    } finally { save.mockImplementation(previousSave); }
  });
});

describe('Flow run admission at the public execution boundary', () => {
  const admissionVariables = [
    'FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS', 'FLUJO_RUN_ADMISSION_MAX_WORKSPACE_RUNS',
    'FLUJO_RUN_ADMISSION_MAX_CONVERSATION_RUNS', 'FLUJO_RUN_ADMISSION_MAX_PROCESS_BYTES',
    'FLUJO_RUN_ADMISSION_MAX_WORKSPACE_BYTES', 'FLUJO_RUN_ADMISSION_MAX_RSS_BYTES',
  ];
  let previousEnvironment: Array<string | undefined>;
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
  };
  const drained = () => expect(getFlowRunAdmissionDiagnostics()).toMatchObject({
    activeRuns: 0, reservedBytes: 0, activeWorkspaces: 0, workspaceConversations: 0,
  });

  beforeEach(() => {
    previousEnvironment = admissionVariables.map(name => process.env[name]);
    process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '8';
    process.env.FLUJO_RUN_ADMISSION_MAX_WORKSPACE_RUNS = '8';
    process.env.FLUJO_RUN_ADMISSION_MAX_CONVERSATION_RUNS = '1';
    process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_BYTES = String(128 * 1024 * 1024);
    process.env.FLUJO_RUN_ADMISSION_MAX_WORKSPACE_BYTES = String(128 * 1024 * 1024);
    process.env.FLUJO_RUN_ADMISSION_MAX_RSS_BYTES = String(Number.MAX_SAFE_INTEGER);
    (registerCancellableRun as jest.Mock).mockClear();
    drained();
  });

  afterEach(() => {
    admissionVariables.forEach((name, index) => {
      const value = previousEnvironment[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
    drained();
  });

  it.each([
    ['running', 'running'], ['paused', 'paused_debug'], ['approval', 'awaiting_tool_approval'],
    ['recovery', 'error'],
  ])('leaves %s-owned state alone while it waits for a place: no registration, storage or execution', async (label, status) => {
    const conversationId = `admission-preserved-${label}`;
    const state = {
      conversationId, flowId: FLOW_ID, status,
      messages: [{ id: 'original', role: 'user', content: 'Retained complete history', timestamp: 1 }],
      pendingToolCalls: [{ id: 'pending-tool', function: { name: 'effect', arguments: '{}' } }],
      recovery: { version: 1, runId: 'original-run', phase: 'interrupted', effect: 'uncertain' },
    } as unknown as SharedState;
    const original = structuredClone(state);
    conversationStates.set(conversationId, state);
    const emit = jest.fn();
    const lookups = (flowService.getFlow as jest.Mock).mock.calls.length;
    const permit = acquireFlowRunAdmission({ conversationId });
    try {
      const stopped = new AbortController();
      const waiting = runFlowWithContext({ flowId: FLOW_ID, conversationId, source: 'api',
        prompt: 'Do not replace the owner', mode: 'conversation', emit, abortSignal: stopped.signal });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(getFlowRunAdmissionDiagnostics().waitingRuns).toBe(1);
      stopped.abort(new Error('stopped while waiting'));
      await expect(waiting).rejects.toThrow('stopped while waiting');
      expect(conversationStates.get(conversationId)).toBe(state);
      expect(state).toEqual(original);
      expect(registerCancellableRun).not.toHaveBeenCalled();
      expect(mockLoadItem).not.toHaveBeenCalled();
      expect(flowService.getFlow).toHaveBeenCalledTimes(lookups);
      expect(FlowExecutor.executeStep).not.toHaveBeenCalled();
      expect(persistedStates).toHaveLength(0);
      expect(emit).not.toHaveBeenCalled();
      expect(isConversationExecutionLocked(conversationId)).toBe(false);
      expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
    } finally { permit.release(); }
  });

  it('waits for memory without registering cancellation or adopting an existing conversation', async () => {
    const conversationId = 'admission-memory-refusal';
    const state = { conversationId, status: 'paused_debug', messages: [], recovery: { runId: 'owned-run' } } as unknown as SharedState;
    conversationStates.set(conversationId, state);
    process.env.FLUJO_RUN_ADMISSION_MAX_RSS_BYTES = '1';
    const stopped = new AbortController();
    const waiting = runFlow({ flowId: FLOW_ID, conversationId, prompt: 'New turn', mode: 'conversation', abortSignal: stopped.signal });
    await new Promise<void>(resolve => setImmediate(resolve));
    stopped.abort(new Error('stopped while waiting'));
    await expect(waiting).rejects.toThrow('stopped while waiting');
    expect(conversationStates.get(conversationId)).toBe(state);
    expect(state).toEqual({ conversationId, status: 'paused_debug', messages: [], recovery: { runId: 'owned-run' } });
    expect(registerCancellableRun).not.toHaveBeenCalled();
    expect(mockLoadItem).not.toHaveBeenCalled();
    expect(FlowExecutor.executeStep).not.toHaveBeenCalled();
    expect(persistedStates).toHaveLength(0);
    drained();
  });

  it.each(['conversation', 'ephemeral'] as const)('charges a %s run waiting on the real conversation lock and drains on completion', async mode => {
    const conversationId = `admission-lock-${mode}`;
    const lockEntered = deferred();
    const unlock = deferred();
    const registered = deferred();
    const register = registerCancellableRun as jest.Mock;
    const realRegister = jest.requireActual<typeof import('@/backend/execution/flow/cancellationCoordinator')>(
      '@/backend/execution/flow/cancellationCoordinator').registerCancellableRun;
    const previousRegister = register.getMockImplementation()!;
    register.mockImplementationOnce(async (...args: Parameters<typeof realRegister>) => {
      const registration = await realRegister(...args);
      registered.resolve();
      return registration;
    });
    const heldLock = withConversationExecutionLock(conversationId, async () => {
      lockEntered.resolve(); await unlock.promise;
    });
    let queued: ReturnType<typeof runFlow> | undefined;
    try {
      await lockEntered.promise;
      queued = runFlow({ flowId: FLOW_ID, conversationId, prompt: 'Run after the owner drains', mode });
      await registered.promise;
      expect(isConversationExecutionLocked(conversationId)).toBe(true);
      expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 1, workspaceConversations: 1 });
      expect(FlowExecutor.executeStep).not.toHaveBeenCalled();
      expect(persistedStates).toHaveLength(0);
      const stopped = new AbortController();
      const next = runFlow({ flowId: FLOW_ID, conversationId, prompt: 'The one after it', mode, abortSignal: stopped.signal });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(register).toHaveBeenCalledTimes(1);
      stopped.abort(new Error('stopped while waiting'));
      await expect(next).rejects.toThrow('stopped while waiting');
      unlock.resolve();
      await heldLock;
      const result = await queued;
      expect(result.status).toBe('completed');
      expect(result.outputText).toBe('Hello from the process node');
      expect(isConversationExecutionLocked(conversationId)).toBe(false);
      if (mode === 'ephemeral') {
        expect(persistedStates).toHaveLength(0);
        expect(conversationStates.has(result.conversationId)).toBe(false);
      } else expect(persistedStates.at(-1)?.status).toBe('completed');
      drained();
    } finally {
      unlock.resolve();
      await heldLock;
      await queued?.catch(() => undefined);
      register.mockImplementation(previousRegister);
    }
  });

  it('keeps the place of a run whose input grew while it waited for its chat', async () => {
    process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_BYTES = String(2 * 1024 * 1024);
    const conversationId = 'admission-growing-lock-input';
    const state = { conversationId, flowId: FLOW_ID, status: 'paused_debug',
      messages: [{ id: 'retained', role: 'user', content: 'Original history', timestamp: 1 }],
      recovery: { runId: 'original-owner', effect: 'uncertain' } } as unknown as SharedState;
    conversationStates.set(conversationId, state);
    const variables = { payload: 'small at admission' };
    const entered = deferred();
    const unlock = deferred();
    const registered = deferred();
    const register = registerCancellableRun as jest.Mock;
    const realRegister = jest.requireActual<typeof import('@/backend/execution/flow/cancellationCoordinator')>(
      '@/backend/execution/flow/cancellationCoordinator').registerCancellableRun;
    const previousRegister = register.getMockImplementation()!;
    register.mockImplementationOnce(async (...args: Parameters<typeof realRegister>) => {
      const registration = await realRegister(...args);
      registered.resolve();
      return registration;
    });
    const held = withConversationExecutionLock(conversationId, async () => {
      entered.resolve(); await unlock.promise;
    });
    let queued: ReturnType<typeof runFlow> | undefined;
    try {
      await entered.promise;
      queued = runFlow({ flowId: FLOW_ID, conversationId, prompt: 'Queued successor', variables, mode: 'conversation' });
      await registered.promise;
      expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 1, reservedBytes: 1024 * 1024 });
      // runFlow makes a shallow input copy: this same nested object can grow
      // while its admitted call is waiting for an earlier conversation owner.
      variables.payload = 'X'.repeat(300_000);
      unlock.resolve();
      await held;
      expect((await queued).status).toBe('completed');
      expect(isConversationExecutionLocked(conversationId)).toBe(false);
      drained();
    } finally {
      unlock.resolve();
      await held;
      await queued?.catch(() => undefined);
      register.mockImplementation(previousRegister);
    }
  });

  it('holds admission until the real terminal persistence retry settles', async () => {
    const conversationId = 'admission-terminal-persist-retry';
    const retryEntered = deferred();
    const finishRetry = deferred();
    const save = saveItem as jest.Mock;
    const previousSave = save.getMockImplementation()!;
    let terminalAttempts = 0;
    let settled = false;
    save.mockImplementation(async (key: string, value: SharedState) => {
      if (key === `conversations/${conversationId}` && value.status === 'completed') {
        terminalAttempts++;
        // A successful end is saved once, by the final snapshot (#1408); its
        // failure triggers markTerminal's retry.
        if (terminalAttempts === 1) throw new Error('Final snapshot write failed');
        retryEntered.resolve();
        await finishRetry.promise;
      }
      return previousSave(key, value);
    });
    const running = runFlow({ flowId: FLOW_ID, conversationId, prompt: 'Preserve the final answer', mode: 'conversation' });
    void running.then(() => { settled = true; }, () => { settled = true; });
    try {
      await Promise.race([
        retryEntered.promise,
        running.then(() => { throw new Error('Run completed without entering terminal persistence retry'); }),
      ]);
      // Let detached work settle: the previous fire-and-forget terminal mark
      // returned and released admission here while its retry still held state.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(terminalAttempts).toBe(2);
      expect(settled).toBe(false);
      expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 1, workspaceConversations: 1 });
      expect(isConversationExecutionLocked(conversationId)).toBe(true);
      expect(persistedStates.filter(state => state.status === 'completed')).toEqual([]);
      finishRetry.resolve();
      const result = await running;
      expect(result.status).toBe('completed');
      expect(result.outputText).toBe('Hello from the process node');
      expect(persistedStates.at(-1)?.status).toBe('completed');
      expect(persistedStates.at(-1)?.recovery?.classification).toBe('completed');
      expect(persistedStates.filter(state => state.status === 'completed')).toHaveLength(1);
      expect(isConversationExecutionLocked(conversationId)).toBe(false);
      drained();
    } finally {
      finishRetry.resolve();
      await running.catch(() => undefined);
      save.mockImplementation(previousSave);
    }
  });

  it('lets a helper share the place of its waiting parent when every place is taken', async () => {
    process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';
    const execute = FlowExecutor.executeStep as jest.Mock;
    const previousExecute = execute.getMockImplementation()!;
    execute.mockImplementationOnce(async (state: SharedState) => {
      const child = await runFlowWithContext({ flowId: FLOW_ID, conversationId: 'admission-nested-child',
        parentRunId: state.conversationId, source: 'subflow', depth: 1, prompt: 'Nested work', mode: 'ephemeral' });
      expect(child.status).toBe('completed');
      expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
      return previousExecute(state);
    });
    try {
      const result = await runFlow({ flowId: FLOW_ID, conversationId: 'admission-nested-parent',
        prompt: 'Parent work', mode: 'ephemeral' });
      expect(result.status).toBe('completed');
      expect(conversationStates.has('admission-nested-child')).toBe(false);
      expect(persistedStates).toHaveLength(0);
      drained();
    } finally { execute.mockImplementation(previousExecute); }
  });

  it('runs a subflow of the run that holds the start barrier, while an unrelated run waits without a run place', async () => {
    const execute = FlowExecutor.executeStep as jest.Mock;
    const previousExecute = execute.getMockImplementation()!;
    execute.mockImplementationOnce(async (state: SharedState) => {
      expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
      const child = await runFlowWithContext({ flowId: FLOW_ID, conversationId: 'barrier-child',
        parentRunId: state.conversationId, source: 'subflow', depth: 1, prompt: 'Nested work', mode: 'ephemeral' });
      expect(child.status).toBe('completed');
      return previousExecute(state);
    });
    const release = acquireWorkspaceRunBarrier('barrier-holder');
    try {
      const unrelated = runFlow({ flowId: FLOW_ID, conversationId: 'barrier-unrelated', prompt: 'Later', mode: 'ephemeral' });
      const holder = await runFlow({ flowId: FLOW_ID, conversationId: 'barrier-parent', runId: 'barrier-holder',
        prompt: 'Super-Exclusive work', mode: 'ephemeral' });
      expect(holder.status).toBe('completed');
      drained();
      release();
      expect((await unrelated).status).toBe('completed');
    } finally {
      release();
      execute.mockImplementation(previousExecute);
    }
  });

  it('keeps the right of a Super-Exclusive run on its chat until the person writes there', async () => {
    const conversationId = 'super-exclusive-chat';
    const rightAfter = async (input: Partial<Parameters<typeof runFlow>[0]>) => {
      await runFlow({ flowId: FLOW_ID, conversationId, mode: 'conversation', ...input });
      const state = conversationStates.get(conversationId) as SharedState;
      state.flowSnapshot = undefined;
      return state.superExclusive;
    };
    expect(await rightAfter({ prompt: 'Scheduled work', userTurn: true, superExclusive: true })).toBe(true);
    expect(await rightAfter({ userTurn: false })).toBe(true);
    expect(await rightAfter({ prompt: 'A question', userTurn: true })).toBeUndefined();
  });

  it('releases its permit when actual cancellation registration rejects an aborted request', async () => {
    const controller = new AbortController();
    const failure = new Error('Submission already cancelled');
    controller.abort(failure);
    await expect(runFlow({ flowId: FLOW_ID, conversationId: 'admission-aborted-before-lock',
      prompt: 'Cancelled work', mode: 'ephemeral', abortSignal: controller.signal })).rejects.toBe(failure);
    expect(mockLoadItem).not.toHaveBeenCalled();
    expect(FlowExecutor.executeStep).not.toHaveBeenCalled();
    expect(persistedStates).toHaveLength(0);
    expect(isConversationExecutionLocked('admission-aborted-before-lock')).toBe(false);
    drained();
  });
});

describe('saved execution definitions', () => {
  beforeEach(() => {
    jest.spyOn(modelService, 'loadModels').mockResolvedValue([{ id: 'research-model', name: 'research', ApiKey: '' }]);
  });
  afterEach(() => { jest.spyOn(modelService, 'loadModels').mockRestore(); });

  function researchFlow(): Flow {
    return {
      id: FLOW_ID,
      name: 'Research',
      nodes: [
        { id: START, type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start' } },
        {
          id: PROCESS, type: 'process', position: { x: 100, y: 0 },
          data: { label: 'Research', type: 'process', properties: {
            boundModel: 'research-model', prompt: 'Review the original evidence.',
          } },
        },
      ],
      edges: [{ id: `${START}->${PROCESS}`, source: START, target: PROCESS }],
    } as Flow;
  }

  it.each(['named root', 'by-id root', 'by-id child'])(
    'pins the %s definition before persistence and execution, independently of catalog mutation',
    async (launch) => {
      const saved = researchFlow();
      const original = structuredClone(saved);
      const getByName = flowService.getFlowByName as jest.Mock;
      const getById = flowService.getFlow as jest.Mock;
      const execute = FlowExecutor.executeStep as jest.Mock;
      const previousName = getByName.getMockImplementation()!;
      const previousId = getById.getMockImplementation()!;
      const previousExecute = execute.getMockImplementation()!;
      getByName.mockClear().mockResolvedValue(saved);
      getById.mockClear().mockResolvedValue(saved);
      const child = launch === 'by-id child';
      if (child) {
        conversationStates.set('research-parent', {
          conversationId: 'research-parent', logicalRunId: 'parent-logical-run',
          rootConversationId: 'research-root',
        } as SharedState);
      }
      execute.mockImplementation(async (state: SharedState) => {
        expect(state.flowSnapshot).toEqual(original);
        expect(persistedStates[0].flowSnapshot).toEqual(original);
        expect(state.flowSnapshot).not.toBe(saved);
        expect(state.flowSnapshot!.nodes[1].data.properties).not.toBe(saved.nodes[1].data.properties);
        // Editing the store after launch must not alter subsequent steps.
        saved.nodes[1].data.properties!.boundModel = 'replacement-model';
        saved.nodes[1].data.properties!.prompt = 'Edited instructions';
        return previousExecute(state);
      });
      try {
        const result = await runFlowWithContext({
          ...(launch === 'named root' ? { modelName: 'flow-Research' } : { flowId: FLOW_ID }),
          source: child ? 'subflow' : 'api', prompt: 'Audit the evidence',
          conversationId: 'research-launch', mode: 'conversation',
          ...(child ? {
            parentRunId: 'research-parent', depth: 1,
            lane: { laneIndex: 0, laneCount: 1, parentNodeId: 'dispatch' },
          } : {}),
        });
        expect(result.status).toBe('completed');
        expect(result.sharedState.flowId).toBe(original.id);
        expect(result.sharedState.flowSnapshot).toEqual(original);
        expect(persistedStates.every(state => state.flowSnapshot?.id === state.flowId)).toBe(true);
        expect(validateFlowObjectForRun).toHaveBeenCalledWith(original);
        if (launch === 'named root') {
          expect(getByName).toHaveBeenCalledWith('Research');
          expect(getById).not.toHaveBeenCalled();
        } else {
          expect(getById).toHaveBeenCalledTimes(1);
          expect(getById).toHaveBeenCalledWith(FLOW_ID);
        }
        if (child) {
          expect(persistedStates[0]).toMatchObject({
            source: 'subflow', parentRunId: 'research-parent', parentConversationId: 'research-parent',
            parentLogicalRunId: 'parent-logical-run', rootConversationId: 'research-root',
            subflowLane: { laneIndex: 0, laneCount: 1, parentNodeId: 'dispatch' },
          });
          expect(result.sharedState.logicalRunId).toBe(persistedStates[0].logicalRunId);
          expect(result.sharedState.logicalRunId).not.toBe('parent-logical-run');
        }
      } finally {
        getByName.mockImplementation(previousName);
        getById.mockImplementation(previousId);
        execute.mockImplementation(previousExecute);
      }
    },
  );

  it.each(['memory', 'storage'])('retains the original snapshot on a %s resume after a catalog edit', async (origin) => {
    const saved = researchFlow();
    const original = structuredClone(saved);
    const getById = flowService.getFlow as jest.Mock;
    const previousId = getById.getMockImplementation()!;
    getById.mockResolvedValue(saved);
    try {
      await runFlow({ flowId: FLOW_ID, prompt: 'First turn', conversationId: 'research-resume', mode: 'conversation' });
      const durable = structuredClone(persistedStates[persistedStates.length - 1]);
      saved.nodes[1].data.properties!.boundModel = 'edited-model';
      saved.nodes[1].data.properties!.prompt = 'Edited instructions';
      getById.mockClear();
      if (origin === 'storage') {
        conversationStates.clear();
        mockLoadItem.mockResolvedValue(durable);
        const read = await loadConversationStateReadOnly('research-resume');
        expect(read?.flowSnapshot).toEqual(original);
        expect(conversationStates.has('research-resume')).toBe(false);
      }
      const result = await runFlow({
        flowId: FLOW_ID, prompt: 'Continue', userTurn: true,
        conversationId: 'research-resume', mode: 'conversation',
      });
      expect(result.status).toBe('completed');
      expect(result.sharedState.flowSnapshot).toEqual(original);
      expect(persistedStates[persistedStates.length - 1].flowSnapshot).toEqual(original);
      expect(getById).not.toHaveBeenCalled();
    } finally {
      getById.mockImplementation(previousId);
    }
  });

  it.each(['memory', 'storage'])('does not backfill an unpinned legacy %s conversation on read or resume', async (origin) => {
    const conversationId = 'research-legacy';
    const legacy = {
      trackingInfo: { executionId: 'legacy-execution', startTime: 1, nodeExecutionTracker: [] },
      conversationId, flowId: FLOW_ID, status: 'completed',
      currentNodeId: PROCESS, messages: [], createdAt: 1, updatedAt: 1,
    } as unknown as SharedState;
    if (origin === 'memory') conversationStates.set(conversationId, legacy);
    else mockLoadItem.mockResolvedValue(legacy);
    const stepsBeforeRead = (FlowExecutor.executeStep as jest.Mock).mock.calls.length;
    const read = await loadConversationStateReadOnly(conversationId);
    expect(read?.status).toBe('completed');
    expect(read).not.toHaveProperty('flowSnapshot');
    expect(persistedStates).toHaveLength(0);
    expect(FlowExecutor.executeStep).toHaveBeenCalledTimes(stepsBeforeRead);
    const result = await runFlow({
      flowId: FLOW_ID, conversationId,
      prompt: 'Continue', userTurn: true, mode: 'conversation',
    });
    expect(result.status).toBe('completed');
    expect(result.sharedState).not.toHaveProperty('flowSnapshot');
    expect(persistedStates.every(state => !state.flowSnapshot)).toBe(true);
    expect(validateFlowForRun).toHaveBeenCalledWith(FLOW_ID);
  });
});

describe('runFlow keystone', () => {
  it('preserves authority, event, step and write ordering for a pinned Persona start and cold resume', async () => {
    const flow = behaviorFlow(FLOW_ID, 'boundary-trace');
    const context = personaInstructionContext('activity-boundary-trace', {
      behaviorContentHash: hashBehaviorFlow(flow),
    });
    const input: Omit<FlowRunInput, 'source'> = {
      flowDefinition: flow,
      messages: [],
      mode: 'conversation',
      conversationId: 'persona-contract-boundary-trace',
      personaAttribution: {
        personaId: context.personaId,
        activityId: context.activityId,
        behaviorRevisionId: context.behaviorRevisionId,
      },
      personaInstructionContext: context,
      executionAuthority: {
        assertCurrent: jest.fn(async () => { boundaryTrace.push('authority'); }),
        signal: new AbortController().signal,
      },
      emit: (event) => { boundaryTrace.push(`event:${event.type}`); },
    };
    const observe = async (phase: string) => {
      boundaryTrace.length = 0;
      const result = await runFlow(input);
      expect(result.status).toBe('completed');
      const start = boundaryTrace.indexOf('event:run:start');
      const step = boundaryTrace.findIndex(entry => entry.startsWith('step:'));
      expect(start).toBeGreaterThanOrEqual(0);
      expect(step).toBeGreaterThan(start);
      expect(boundaryTrace.indexOf('event:run:done')).toBeGreaterThan(step);
      expect(boundaryTrace).toContain('persist');
      for (const [index, entry] of boundaryTrace.entries()) {
        if (entry === 'persist' || entry.startsWith('step:')) {
          expect(boundaryTrace.slice(0, index)).toContain('authority');
        }
      }
      expect(result.sharedState.personaInstructionContext).toEqual(context);
      expect(result.sharedState.personaInstructionContext).not.toBe(context);
      expect(persistedStates.at(-1)?.executionAuthority).toBeUndefined();
      console.info('CODE_HEALTH_PERSONA_TRACE', JSON.stringify({ phase, trace: boundaryTrace }));
    };
    await observe('fresh');
    const coldSnapshot = structuredClone(persistedStates.at(-1));
    conversationStates.clear();
    mockLoadItem.mockResolvedValueOnce(coldSnapshot);
    await observe('cold-resume');
  });

  it('rejects a foreign Persona instruction triple before authority, events, steps or writes', async () => {
    const flow = behaviorFlow(FLOW_ID, 'foreign-triple');
    const context = personaInstructionContext('activity-foreign-triple', {
      behaviorContentHash: hashBehaviorFlow(flow),
    });
    await expect(runFlow({
      flowDefinition: flow,
      messages: [],
      mode: 'conversation',
      conversationId: 'persona-contract-foreign-triple',
      personaAttribution: {
        personaId: context.personaId,
        activityId: 'different-activity',
        behaviorRevisionId: context.behaviorRevisionId,
      },
      personaInstructionContext: context,
      executionAuthority: {
        assertCurrent: jest.fn(async () => { boundaryTrace.push('authority'); }),
        signal: new AbortController().signal,
      },
      emit: (event) => { boundaryTrace.push(`event:${event.type}`); },
    })).rejects.toThrow('Input Persona instruction context does not match its attribution triple.');
    expect(boundaryTrace).toEqual([]);
    expect(persistedStates).toEqual([]);
    expect(conversationStates.size).toBe(0);
    console.info('CODE_HEALTH_PERSONA_TRACE', JSON.stringify({ phase: 'foreign-input', trace: boundaryTrace }));
  });

  it('rejects a corrupted cold Persona attribution before events, steps or writes', async () => {
    const flow = behaviorFlow(FLOW_ID, 'corrupt-cold-attribution');
    const context = personaInstructionContext('activity-cold-attribution', {
      behaviorContentHash: hashBehaviorFlow(flow),
    });
    const input: Omit<FlowRunInput, 'source'> = {
      flowDefinition: flow,
      messages: [],
      mode: 'conversation',
      conversationId: 'persona-contract-corrupt-cold',
      personaAttribution: {
        personaId: context.personaId,
        activityId: context.activityId,
        behaviorRevisionId: context.behaviorRevisionId,
      },
      personaInstructionContext: context,
      executionAuthority: {
        assertCurrent: jest.fn(async () => { boundaryTrace.push('authority'); }),
        signal: new AbortController().signal,
      },
      emit: (event) => { boundaryTrace.push(`event:${event.type}`); },
    };
    await runFlow(input);
    const coldSnapshot = structuredClone(persistedStates.at(-1)!);
    coldSnapshot.personaAttribution!.activityId = 'corrupt-activity';
    conversationStates.clear();
    persistedStates.length = 0;
    boundaryTrace.length = 0;
    (FlowExecutor.executeStep as jest.Mock).mockClear();
    mockLoadItem.mockResolvedValueOnce(coldSnapshot);
    await expect(runFlow(input)).rejects.toThrow('Persisted Persona instruction context does not match its attribution triple.');
    expect(boundaryTrace.filter(entry => entry !== 'authority')).toEqual([]);
    expect(persistedStates).toEqual([]);
    expect(FlowExecutor.executeStep).not.toHaveBeenCalled();
    console.info('CODE_HEALTH_PERSONA_TRACE', JSON.stringify({ phase: 'corrupt-cold', trace: boundaryTrace }));
  });

  it('accepts a validated legacy permissionRules hash for the same canonical Behavior', async () => {
    const flow = {
      ...behaviorFlow(FLOW_ID, 'legacy-policy-key'),
      behaviorRules: [],
    };
    const { behaviorRules, ...legacyBase } = flow;
    const legacyHash = hashLegacyBehaviorFlow({
      ...legacyBase,
      permissionRules: behaviorRules,
    });
    expect(legacyHash).not.toBe(hashBehaviorFlow(flow));

    const context = personaInstructionContext('activity-legacy-hash', {
      behaviorRevisionId: 'behavior-revision-legacy-hash',
      behaviorContentHash: legacyHash,
      rootFlowId: flow.id,
    });
    const result = await runFlow({
      flowDefinition: flow,
      messages: [],
      mode: 'conversation',
      conversationId: 'legacy-behavior-hash',
      personaAttribution: {
        personaId: context.personaId,
        activityId: context.activityId,
        behaviorRevisionId: context.behaviorRevisionId,
      },
      personaInstructionContext: context,
      executionAuthority: {
        assertCurrent: jest.fn(async () => undefined),
        signal: new AbortController().signal,
      },
    });

    expect(result.status).toBe('completed');
    expect(result.sharedState.flowSnapshot).toEqual(flow);
  });

  it('rejects a caller that omits the invocation context', async () => {
    await expect(runFlowWithContext({
      flowId: FLOW_ID,
      prompt: 'ambiguous origin',
      mode: 'ephemeral',
    } as FlowRunInput)).rejects.toThrow(/explicit invocation source/i);
    expect(FlowExecutor.executeStep as jest.Mock).not.toHaveBeenCalled();
  });

  it('preserves conversation origin while deriving attendance from the current invocation', async () => {
    const conversationId = 'scheduled-resume';
    conversationStates.set(conversationId, {
      trackingInfo: { executionId: 'scheduled-run', startTime: 1, nodeExecutionTracker: [] },
      messages: [],
      flowId: FLOW_ID,
      conversationId,
      currentNodeId: PROCESS,
      status: 'completed',
      source: 'schedule',
      unattended: true,
      createdAt: 1,
      updatedAt: 1,
    } as unknown as SharedState);

    const result = await runFlowWithContext({
      flowId: FLOW_ID,
      conversationId,
      messages: [],
      mode: 'conversation',
      source: 'chat',
    });

    expect(result.status).toBe('completed');
    expect(result.sharedState.source).toBe('schedule');
    expect(result.sharedState.unattended).toBe(false);
    expect(persistedStates[persistedStates.length - 1]).toMatchObject({
      source: 'schedule',
      unattended: false,
    });
  });

  it('maps `prompt` to a user message and runs to completion (flowId input)', async () => {
    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'hi there',
      mode: 'conversation',
    });

    expect(result.status).toBe('completed');
    expect(result.outputText).toBe('Hello from the process node');
    // The prompt became the first user message.
    expect(result.messages[0]).toMatchObject({ role: 'user', content: 'hi there' });
    // flowId was used directly (no model-name resolution needed).
    expect(result.sharedState.flowId).toBe(FLOW_ID);
  });

  it('appends a resumable-subflow follow-up and restarts the saved child from Start', async () => {
    const conversationId = 'saved-child';
    conversationStates.set(conversationId, {
      trackingInfo: { executionId: 'old-run', startTime: 1, nodeExecutionTracker: [] },
      messages: [
        { role: 'user', content: 'Draft section one', id: 'old-user', timestamp: 1 },
        { role: 'assistant', content: 'First draft', id: 'old-answer', timestamp: 2, processNodeId: PROCESS },
      ],
      flowId: FLOW_ID,
      conversationId,
      currentNodeId: PROCESS,
      status: 'completed',
      title: 'Writer',
      createdAt: 1,
      updatedAt: 2,
    } as unknown as SharedState);

    const result = await runFlowWithContext({
      flowId: FLOW_ID,
      conversationId,
      prompt: 'Now apply the review notes',
      resumeAsNewTurn: true,
      mode: 'conversation',
      source: 'subflow',
      parentRunId: 'parent-conversation',
    });

    expect(result.messages.map((message) => message.content)).toEqual(expect.arrayContaining([
      'Draft section one',
      'First draft',
      'Now apply the review notes',
    ]));
    // Re-entering at the old terminal Process would execute once; Start ->
    // Process proves the continuation reset the child graph entry point.
    expect(FlowExecutor.executeStep as jest.Mock).toHaveBeenCalledTimes(2);
    expect(result.sharedState.status).toBe('completed');
  });

  it('returns the most recent assistant media when a later final message is text-only', async () => {
    const media = [{
      type: 'video' as const,
      mimeType: 'video/mp4',
      resourceUri: 'flujo://run/child-conv/final-video',
      localPath: 'C:\\artifacts\\final-video.mp4',
    }];

    (FlowExecutor.executeStep as jest.Mock)
      .mockImplementationOnce(async (sharedState: SharedState) => {
        sharedState.currentNodeId = START;
        return { sharedState, action: `${START}->${PROCESS}` };
      })
      .mockImplementationOnce(async (sharedState: SharedState) => {
        sharedState.messages.push({
          role: 'assistant',
          content: 'Generated the video.',
          media,
          id: 'media-result',
          timestamp: 2,
          processNodeId: PROCESS,
        } as any);
        sharedState.lastResponse = 'Finished verification.';
        sharedState.messages.push({
          role: 'assistant',
          content: 'Finished verification.',
          id: 'text-final',
          timestamp: 3,
          processNodeId: PROCESS,
        } as any);
        return { sharedState, action: 'FINAL_RESPONSE' };
      });

    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'generate and verify media',
      mode: 'conversation',
    });

    expect(result.status).toBe('completed');
    expect(result.outputText).toBe('Finished verification.');
    expect(result.outputMedia).toEqual(media);
  });

  it('stores and clears the caller-aware return marker around a terminal one-way Subflow', async () => {
    const SUBFLOW = 'terminal-worker';
    const START_TO_PROCESS = `${START}->${PROCESS}`;
    const PROCESS_TO_SUBFLOW = `${PROCESS}->${SUBFLOW}`;
    const visited: string[] = [];
    const markerSeenBySubflow: Array<SharedState['pendingSubflowReturn']> = [];

    (FlowExecutor.executeStep as jest.Mock)
      .mockImplementationOnce(async (sharedState: SharedState) => {
        sharedState.currentNodeId = START;
        visited.push(START);
        return { sharedState, action: START_TO_PROCESS };
      })
      .mockImplementationOnce(async (sharedState: SharedState) => {
        visited.push(sharedState.currentNodeId!);
        sharedState.handoffNameMap = { handoff_to_worker: SUBFLOW };
        sharedState.messages.push({
          role: 'assistant',
          content: 'Delegating the test.',
          id: 'delegate-1',
          timestamp: 2,
          processNodeId: PROCESS,
          tool_calls: [{
            id: 'handoff-1',
            type: 'function',
            function: { name: 'handoff_to_worker', arguments: '{}' },
          }],
        } as any);
        return { sharedState, action: PROCESS_TO_SUBFLOW };
      })
      .mockImplementationOnce(async (sharedState: SharedState) => {
        visited.push(sharedState.currentNodeId!);
        markerSeenBySubflow.push(sharedState.pendingSubflowReturn);
        sharedState.messages.push({
          role: 'assistant',
          content: 'Returned result from sub-agent: tests passed.',
          id: 'worker-result-1',
          timestamp: 3,
          processNodeId: SUBFLOW,
        } as any);
        return { sharedState, action: IMPLICIT_SUBFLOW_RETURN_ACTION };
      })
      .mockImplementationOnce(async (sharedState: SharedState) => {
        visited.push(sharedState.currentNodeId!);
        sharedState.lastResponse = 'Caller received the report.';
        sharedState.messages.push({
          role: 'assistant',
          content: 'Caller received the report.',
          id: 'caller-final-1',
          timestamp: 4,
          processNodeId: PROCESS,
        } as any);
        return { sharedState, action: 'FINAL_RESPONSE' };
      });

    (FlowExecutor.resolveHandoff as jest.Mock)
      .mockImplementationOnce(async () => ({
        isSuccessorEdge: true,
        targetNodeId: PROCESS,
        targetNodeType: 'process',
      }))
      .mockImplementationOnce(async () => ({
        isSuccessorEdge: true,
        targetNodeId: SUBFLOW,
        targetNodeType: 'subflow',
        implicitSubflowReturn: {
          subflowNodeId: SUBFLOW,
          callerNodeId: PROCESS,
        },
      }))
      .mockImplementationOnce(async () => ({
        isSuccessorEdge: true,
        targetNodeId: PROCESS,
        targetNodeType: 'process',
      }));

    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'run tests',
      mode: 'conversation',
    });

    expect(visited).toEqual([START, PROCESS, SUBFLOW, PROCESS]);
    expect(markerSeenBySubflow).toEqual([{
      subflowNodeId: SUBFLOW,
      callerNodeId: PROCESS,
    }]);
    expect(result.status).toBe('completed');
    expect(result.outputText).toBe('Caller received the report.');
    expect(result.sharedState.pendingSubflowReturn).toBeUndefined();
  });

  it('resolves a "flow-<name>" model when no flowId is given', async () => {
    const result = await runFlow({
      modelName: 'flow-TestFlow',
      prompt: 'hi',
      mode: 'conversation',
    });

    expect(result.status).toBe('completed');
    expect(result.sharedState.flowId).toBe(FLOW_ID);
  });

  it('returns flowNotFound for an unknown flow name', async () => {
    const result = await runFlow({
      modelName: 'flow-DoesNotExist',
      prompt: 'hi',
      mode: 'conversation',
    });

    expect(result.status).toBe('error');
    expect(result.flowNotFound).toEqual({ name: 'DoesNotExist' });
  });

  it('starts a deleted helper only for an agent that was at work before the deletion', async () => {
    const deletedAt = Date.now();
    mockTrash.push({ id: 'trash-1', kind: 'flow', itemId: 'helper', label: 'Helper', deletedAt, expiresAt: deletedAt + 60_000,
      payload: { id: 'helper', name: 'Helper', nodes: [], edges: [] } });
    const startHelper = (parentRunId: string) => {
      jest.mocked(flowService.getFlow).mockResolvedValueOnce(null);
      return runFlowWithContext({ flowId: 'helper', prompt: 'hi', mode: 'ephemeral', source: 'subflow', depth: 1, parentRunId });
    };
    const parent = (startedAt: number) => ({ status: 'running', messages: [], statisticsRunStartedAt: startedAt }) as unknown as SharedState;
    conversationStates.set('before', parent(deletedAt - 1000));
    conversationStates.set('after', parent(deletedAt + 1000));
    try {
      expect((await startHelper('before')).sharedState.flowSnapshot).toMatchObject({ name: 'Helper' });
      expect(await startHelper('after')).toMatchObject({
        status: 'error', flowNotFound: { name: 'Helper' }, error: { message: expect.stringContaining('"Helper" was deleted') },
      });
    } finally {
      mockTrash.length = 0;
    }
  });

  it('ephemeral mode persists nothing and leaves no state in the in-memory map', async () => {
    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'ephemeral run',
      mode: 'ephemeral',
    });

    expect(result.status).toBe('completed');
    expect(result.outputText).toBe('Hello from the process node');
    // The single most important keystone guarantee: nothing reached the
    // conversations/* store, so this run never shows up in the chat sidebar.
    expect(persistedStates.length).toBe(0);
    // And the transient state was cleaned out of the in-memory map at terminal.
    expect(conversationStates.has(result.conversationId)).toBe(false);
  });

  it.each([
    ['a chain of different flows of any depth', Array.from({ length: 60 }, (_, index) => `flow-above-${index}`), 'completed'],
    ['a flow that calls itself a few times', Array(8).fill(FLOW_ID), 'completed'],
    ['a flow that calls itself endlessly', Array(9).fill(FLOW_ID), 'error'],
    ['two flows that call each other endlessly', Array.from({ length: 10 }, (_, index) => (index % 2 ? FLOW_ID : 'flow-other')), 'error'],
    ['endless calls below a long chain of different flows', [...Array.from({ length: 60 }, (_, index) => `flow-above-${index}`), ...Array(9).fill(FLOW_ID)], 'error'],
  ])('runs %s and stops only circles', async (_name, above, status) => {
    conversationStates.set('caller', { conversationId: 'caller', flowId: above.at(-1), callerFlowIds: above.slice(0, -1), messages: [] } as unknown as SharedState);

    const result = await runFlow({ flowId: FLOW_ID, prompt: 'deep', mode: 'ephemeral', parentRunId: 'caller', depth: above.length });

    expect(result.status).toBe(status);
    if (status === 'completed') return;
    expect(result.error?.message).toMatch(/in a circle/);
    expect(FlowExecutor.executeStep as jest.Mock).not.toHaveBeenCalled();
  });

  it('stops deep calls whose callers are not known any more', async () => {
    const result = await runFlow({ flowId: FLOW_ID, prompt: 'too deep', mode: 'ephemeral', depth: 99 });

    expect(result.error?.message).toMatch(/in a circle/);
    expect(FlowExecutor.executeStep as jest.Mock).not.toHaveBeenCalled();
  });

  it('conversation mode DOES persist (contrast with ephemeral)', async () => {
    await runFlow({
      flowId: FLOW_ID,
      prompt: 'persisted run',
      mode: 'conversation',
    });

    expect(persistedStates.length).toBeGreaterThan(0);
    expect(persistedStates[persistedStates.length - 1].status).toBe('completed');
  });

  it('blocks a fresh run when pre-run validation finds errors (before any step)', async () => {
    (validateFlowObjectForRun as jest.Mock).mockResolvedValueOnce({
      issues: [{ severity: 'error', code: 'model_missing', message: 'Node "agent" references a deleted model' }],
      errorCount: 1,
      warningCount: 0,
      isRunnable: false,
    });

    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'should be blocked',
      mode: 'ephemeral',
    });

    expect(result.status).toBe('error');
    expect(result.error?.statusCode).toBe(400);
    expect(result.error?.message).toMatch(/deleted model/);
    // Blocked BEFORE any node executed.
    expect(FlowExecutor.executeStep as jest.Mock).not.toHaveBeenCalled();
  });

  it("resets a pre-created conversation's undefined status to 'running' for its first run", async () => {
    // The create route seeds conversations with status undefined; without the
    // reset, the whole FIRST run reported undefined to the list route — the
    // sidebar never showed the running dot / stop button for it.
    const convId = 'conv-fresh-status-1';
    conversationStates.set(convId, {
      trackingInfo: { executionId: 'e-fresh', startTime: 1, nodeExecutionTracker: [] },
      messages: [],
      flowId: FLOW_ID,
      conversationId: convId,
      title: 'New Conversation',
      createdAt: 1,
      updatedAt: 1,
      status: undefined,
    } as unknown as SharedState);

    const statusesDuringSteps: Array<string | undefined> = [];
    const stub = FlowExecutor.executeStep as jest.Mock;
    const impl = stub.getMockImplementation()!;
    stub.mockImplementation(async (sharedState: any) => {
      statusesDuringSteps.push(sharedState.status);
      return impl(sharedState);
    });
    try {
      const result = await runFlow({
        flowId: FLOW_ID,
        prompt: 'first run',
        mode: 'conversation',
        conversationId: convId,
      });
      expect(result.status).toBe('completed');
      // While the run executed, the state said 'running' (what the list serves).
      expect(statusesDuringSteps[0]).toBe('running');
    } finally {
      stub.mockImplementation(impl);
    }
  });

  it('a validator crash does not block the run (check is advisory infrastructure)', async () => {
    (validateFlowObjectForRun as jest.Mock).mockRejectedValueOnce(new Error('validator exploded'));

    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'still runs',
      mode: 'ephemeral',
    });

    expect(result.status).toBe('completed');
    expect(result.outputText).toBe('Hello from the process node');
  });
});

describe('message emission (live view feed)', () => {
  it('attests normalized prompt ids and strips caller origin claims before persistence', async () => {
    const conversationId = 'origin-normalized-prompt';
    const flowDefinition = { id: FLOW_ID, name: 'TestFlow', nodes: [], edges: [] } as Flow;
    const result = await runFlow({ flowId: FLOW_ID, flowDefinition, conversationId, prompt: 'fresh prompt', mode: 'conversation' });
    const input = result.messages.find(message => message.role === 'user')!;
    expect(input.id).toBeTruthy();
    expect(projectMessages((await readConversationLog(conversationId))!)
      .find(message => message.id === input.id)?.executionOrigin).toBe('input');
    const forged = { role: 'user' as const, content: 'claimed origin', id: 'origin-forged', executionOrigin: 'internal' as const };
    const later = await runFlow({ flowId: FLOW_ID, flowDefinition, conversationId, messages: [forged], userTurn: true, mode: 'conversation' });
    expect(later.messages.find(message => message.id === forged.id)?.executionOrigin).toBeUndefined();
    expect(projectMessages((await readConversationLog(conversationId))!)
      .find(message => message.id === forged.id)?.executionOrigin).toBe('input');
    expect(forged.executionOrigin).toBe('internal');
  });

  it('preserves caller-provided message ids on a NEW conversation', async () => {
    const result = await runFlow({
      flowId: FLOW_ID,
      messages: [{ role: 'user', content: 'hi there', id: 'client-uuid-1', timestamp: 123 }],
      mode: 'conversation',
    });

    expect(result.status).toBe('completed');
    // The optimistic client id survives — the live view can merge the
    // canonical copy into the optimistic bubble instead of duplicating it.
    expect(result.messages[0]).toMatchObject({ role: 'user', id: 'client-uuid-1' });
  });

  it('does not re-emit the user message when a node REPLACES the transcript (dup-bubble regression)', async () => {
    // Reproduces ProcessNode.post's write-back: prep builds a system-prefixed
    // copy of the history and post REPLACES sharedState.messages with it. The
    // old index-based emission cursor shifted by one and re-emitted the last
    // pre-step message (the user's) as a live `message` event.
    const S = '077cfac0-start';
    const P = 'ef2a3c01-process';
    (FlowExecutor.executeStep as jest.Mock)
      .mockImplementationOnce(async (sharedState: any) => {
        sharedState.currentNodeId = sharedState.currentNodeId ?? S;
        return { sharedState, action: `${S}->${P}` };
      })
      .mockImplementationOnce(async (sharedState: any) => {
        sharedState.messages = [
          { role: 'system', content: 'NODE SYSTEM PROMPT', id: 'sys-1', timestamp: 2 },
          ...sharedState.messages,
          { role: 'user', content: '[System update] Updated context', id: 'internal-context', timestamp: 2 },
          { role: 'assistant', content: 'answer', id: 'assistant-1', timestamp: 3, processNodeId: P },
        ];
        sharedState.lastResponse = 'answer';
        return { sharedState, action: 'FINAL_RESPONSE' };
      });

    const events: any[] = [];
    const result = await runFlow({
      flowId: FLOW_ID,
      messages: [{ role: 'user', content: 'call two tools', id: 'user-1', timestamp: 1 }],
      mode: 'conversation',
      emit: (e: any) => { events.push(e); },
    });

    expect(result.status).toBe('completed');
    const messageEvents = events.filter(e => e.type === 'message');
    expect(messageEvents.find(e => e.message.id === 'internal-context').messageOrigin).toBe('internal');
    // The user message was present at run start (the client already shows it):
    // it must NOT come back as a live event under any id.
    expect(messageEvents.filter(e => e.message.id === 'user-1')).toHaveLength(0);
    // The node's system prompt is model plumbing, never streamed.
    expect(messageEvents.filter(e => e.message.role === 'system')).toHaveLength(0);
    // The genuinely new assistant answer is emitted exactly once.
    const assistantEvents = messageEvents.filter(e => e.message.role === 'assistant');
    expect(assistantEvents).toHaveLength(1);
    expect(assistantEvents[0].message.id).toBe('assistant-1');
  });
});

describe('Tier 2c — named-variable seeding + persistence', () => {
  it('seeds SharedState.variables from FlowRunInput.variables (values coerced to string)', async () => {
    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'seed me',
      mode: 'conversation',
      variables: { plan: 'do X', count: 3, skip: null as unknown as string },
    });

    expect(result.status).toBe('completed');
    expect(result.sharedState.variables).toEqual({ plan: 'do X', count: '3' }); // null skipped, number coerced
  });

  it('a top-level (conversation) run PERSISTS the variables map', async () => {
    await runFlow({
      flowId: FLOW_ID,
      prompt: 'persist vars',
      mode: 'conversation',
      variables: { keep: 'this' },
    });

    const last = persistedStates[persistedStates.length - 1];
    expect(last.variables).toEqual({ keep: 'this' });
  });

  it('an ephemeral run persists nothing, so seeded variables never reach the store', async () => {
    await runFlow({
      flowId: FLOW_ID,
      prompt: 'ephemeral vars',
      mode: 'ephemeral',
      variables: { secretish: 'gone' },
    });
    expect(persistedStates.length).toBe(0);
  });
});

describe('persistConversationState chokepoint (ephemeral policy)', () => {
  // The policy is enforced INSIDE the persist function, not at call sites, so
  // even persist paths outside the run loop (e.g. the Claude adapter's
  // incremental persistStreamedMessage — the suspected leak vector) cannot
  // write an ephemeral run to the conversations store.
  const { persistConversationState } = jest.requireActual('@/backend/execution/flow/persistConversationState');

  it('refuses a state marked ephemeral, persists an unmarked one', async () => {
    const base = {
      trackingInfo: { executionId: 'x', startTime: 1, nodeExecutionTracker: [] },
      messages: [],
      flowId: FLOW_ID,
      title: 't',
      createdAt: 1,
      updatedAt: 1,
      personaCoreAppRefs: ['must-not-persist'],
    } as unknown as SharedState;

    await persistConversationState('conversations/child-1', { ...base, ephemeral: true });
    expect(persistedStates.length).toBe(0);

    await persistConversationState('conversations/parent-1', base);
    expect(persistedStates.length).toBe(1);
    expect(persistedStates[0].personaCoreAppRefs).toBeUndefined();
  });

  it('does not write a Persona snapshot when its commit fence is no longer current', async () => {
    const leaseLost = new Error('Persona lease is no longer current');
    const commitWhileCurrent = jest.fn(async () => {
      throw leaseLost;
    });
    const state = {
      trackingInfo: { executionId: 'x', startTime: 1, nodeExecutionTracker: [] },
      messages: [],
      flowId: FLOW_ID,
      conversationId: 'stale-persona-snapshot',
      personaAttribution: {
        personaId: 'persona-1',
        activityId: 'activity-1',
        behaviorRevisionId: 'behavior-revision-1',
      },
      title: 't',
      createdAt: 1,
      updatedAt: 1,
      executionAuthority: {
        assertCurrent: jest.fn(async () => undefined),
        signal: new AbortController().signal,
        commitWhileCurrent,
      },
    } as unknown as SharedState;

    await expect(persistConversationState(
      'conversations/stale-persona-snapshot',
      state,
    )).rejects.toBe(leaseLost);
    expect(commitWhileCurrent).toHaveBeenCalledTimes(1);
    expect(persistedStates).toEqual([]);
  });

  it('fails closed when a persisted Persona snapshot has attribution but no live authority', async () => {
    const state = {
      trackingInfo: { executionId: 'x', startTime: 1, nodeExecutionTracker: [] },
      messages: [],
      flowId: FLOW_ID,
      conversationId: 'unfenced-persona-snapshot',
      personaAttribution: {
        personaId: 'persona-1',
        activityId: 'activity-1',
        behaviorRevisionId: 'behavior-revision-1',
      },
      title: 't',
      createdAt: 1,
      updatedAt: 1,
    } as unknown as SharedState;

    await expect(persistConversationState(
      'conversations/unfenced-persona-snapshot',
      state,
    )).rejects.toThrow('requires current execution authority');
    expect(persistedStates).toEqual([]);
  });
});

describe('Persona execution authority', () => {
  it.each(['hot', 'cold'] as const)('cannot resume an attributed %s snapshot by omitting request attribution', async cache => {
    const conversationId = `persona-omitted-attribution-${cache}`;
    const state = {
      trackingInfo: { executionId: 'old-execution', startTime: 1, nodeExecutionTracker: [] },
      messages: [], flowId: FLOW_ID, conversationId, title: 'Persona run',
      status: 'completed', createdAt: 1, updatedAt: 1,
      personaAttribution: { personaId: 'persona-1', activityId: 'activity-1' },
    } as SharedState;
    if (cache === 'hot') conversationStates.set(conversationId, state);
    else mockLoadItem.mockResolvedValue(state);
    await expect(runFlow({ flowId: FLOW_ID, prompt: 'ordinary request', mode: 'conversation', conversationId }))
      .rejects.toThrow('Persona-owned and must be resumed through the Persona dispatcher');
    expect(persistedStates).toEqual([]);
  });

  it('treats a Persona draft marker as immutable intent, then replaces it with trusted attribution', async () => {
    const conversationId = 'persona-draft-target';
    conversationStates.set(conversationId, {
      trackingInfo: { executionId: 'draft', startTime: 1, nodeExecutionTracker: [] },
      messages: [],
      flowId: '',
      conversationId,
      personaTargetId: 'persona-1',
      title: 'Persona draft',
      createdAt: 1,
      updatedAt: 1,
    } as unknown as SharedState);

    await expect(runFlow({
      flowId: FLOW_ID,
      prompt: 'legacy bypass',
      mode: 'conversation',
      conversationId,
    })).rejects.toThrow('must start through the Persona dispatcher');

    const attribution = {
      personaId: 'persona-1',
      activityId: 'activity-1',
      behaviorRevisionId: 'behavior-revision-1',
    };
    const behavior = behaviorFlow(FLOW_ID, 'draft-v1');
    const instructionContext = personaInstructionContext('activity-1', {
      behaviorContentHash: hashBehaviorFlow(behavior),
    });
    const result = await runFlow({
      flowDefinition: behavior,
      prompt: 'trusted dispatch',
      mode: 'conversation',
      conversationId,
      personaAttribution: attribution,
      personaInstructionContext: instructionContext,
      executionAuthority: {
        assertCurrent: jest.fn(async () => undefined),
        signal: new AbortController().signal,
      },
    });

    expect(result.sharedState.personaTargetId).toBeUndefined();
    expect(result.sharedState.personaAttribution).toEqual(attribution);
    expect(result.sharedState.flowId).toBe(behavior.id);
    expect(result.sharedState.flowSnapshot).toEqual(behavior);
    expect(result.sharedState.personaInstructionContext).toEqual(instructionContext);
    expect(persistedStates[persistedStates.length - 1]).not.toHaveProperty('personaTargetId');
  });

  it('rejects attributed execution when no Activity fence was supplied', async () => {
    await expect(runFlow({
      flowId: FLOW_ID,
      prompt: 'unsafe Persona run',
      mode: 'conversation',
      conversationId: 'persona-unfenced',
      personaAttribution: {
        personaId: 'persona-1',
        activityId: 'activity-1',
        behaviorRevisionId: 'behavior-revision-1',
      },
    })).rejects.toThrow('require execution authority');
  });

  it('keeps Persona Core App bindings runtime-only and requires full dispatcher context', async () => {
    const behavior = behaviorFlow(FLOW_ID, 'apps-v1');
    const attribution = {
      personaId: 'persona-1',
      activityId: 'activity-apps',
      behaviorRevisionId: 'behavior-revision-1',
    };
    const instructionContext = personaInstructionContext('activity-apps', {
      behaviorContentHash: hashBehaviorFlow(behavior),
    });
    const authority = {
      assertCurrent: jest.fn(async () => undefined),
      signal: new AbortController().signal,
      authorizePersonaCoreMcp: jest.fn(async () => undefined),
    };

    const result = await runFlow({
      flowDefinition: behavior,
      prompt: 'use the assigned app',
      mode: 'conversation',
      conversationId: 'persona-core-app-runtime-only',
      personaAttribution: attribution,
      personaInstructionContext: instructionContext,
      personaCoreAppRefs: ['personal-computer', 'personal-computer'],
      executionAuthority: authority,
    });

    expect(result.sharedState.personaCoreAppRefs).toEqual(['personal-computer']);
    expect(Object.prototype.propertyIsEnumerable.call(
      result.sharedState,
      'personaCoreAppRefs',
    )).toBe(false);
    expect(persistedStates[persistedStates.length - 1].personaCoreAppRefs).toBeUndefined();

    await expect(runFlow({
      flowDefinition: behavior,
      prompt: 'missing trusted context',
      mode: 'conversation',
      conversationId: 'persona-core-app-untrusted',
      personaAttribution: attribution,
      personaCoreAppRefs: ['personal-computer'],
      executionAuthority: authority,
    })).rejects.toThrow('require top-level dispatcher authority, App authorization, and instruction context');

    const coldSnapshot = structuredClone(persistedStates[persistedStates.length - 1]);
    conversationStates.clear();
    mockLoadItem.mockResolvedValueOnce(coldSnapshot);
    const resumed = await runFlow({
      flowDefinition: behavior,
      prompt: 'continue after restart',
      mode: 'conversation',
      conversationId: 'persona-core-app-runtime-only',
      personaAttribution: attribution,
      personaInstructionContext: instructionContext,
      personaCoreAppRefs: ['personal-computer'],
      executionAuthority: authority,
    });
    expect(mockLoadItem).toHaveBeenCalled();
    expect(resumed.sharedState.personaCoreAppRefs).toEqual(['personal-computer']);
    expect(Object.prototype.propertyIsEnumerable.call(
      resumed.sharedState,
      'personaCoreAppRefs',
    )).toBe(false);
  });

  it('persists safe attribution but never the execution capability', async () => {
    const controller = new AbortController();
    const assertCurrent = jest.fn(async () => undefined);

    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'fenced Persona run',
      mode: 'conversation',
      conversationId: 'persona-fenced',
      personaAttribution: {
        personaId: 'persona-1',
        activityId: 'activity-1',
        behaviorRevisionId: 'behavior-revision-1',
      },
      executionAuthority: { assertCurrent, signal: controller.signal },
    });

    expect(result.status).toBe('completed');
    expect(assertCurrent).toHaveBeenCalled();
    const persisted = persistedStates[persistedStates.length - 1] as SharedState & {
      executionAuthority?: unknown;
    };
    expect(persisted.personaAttribution).toEqual({
      personaId: 'persona-1',
      activityId: 'activity-1',
      behaviorRevisionId: 'behavior-revision-1',
    });
    expect(persisted.executionAuthority).toBeUndefined();
    // Legacy attributed runs remain context-free; runFlow never guesses or
    // backfills mutable Persona/Role metadata.
    expect(persisted.personaInstructionContext).toBeUndefined();
    const lifecycleEvents = (recordStatisticsEvent as jest.Mock).mock.calls
      .map(([event]) => event)
      .filter((event) => event.runId === result.runId && event.type.startsWith('run.'));
    expect(lifecycleEvents.map((event) => event.type)).toEqual(['run.started', 'run.finished']);
    expect(lifecycleEvents).toEqual(lifecycleEvents.map((event) => expect.objectContaining({
      personaAttribution: {
        personaId: 'persona-1',
        activityId: 'activity-1',
        behaviorRevisionId: 'behavior-revision-1',
      },
    })));
  });

  it('installs each Activity-pinned Behavior snapshot, rejects same-Activity drift, and refreezes its context', async () => {
    const authority = {
      assertCurrent: jest.fn(async () => undefined),
      signal: new AbortController().signal,
    };
    const firstAttribution = {
      personaId: 'persona-1',
      activityId: 'activity-1',
      behaviorRevisionId: 'behavior-revision-1',
    };
    const firstBehavior = {
      ...behaviorFlow(FLOW_ID, 'v1'),
      nodes: [{
        id: 'old-mcp-node',
        type: 'mcp',
        data: {
          type: 'mcp',
          label: 'Old MCP authority',
          properties: { boundServer: 'old-server', enabledTools: ['old_tool'] },
        },
        position: { x: 0, y: 0 },
      }],
    } as Flow;
    const firstContext = personaInstructionContext('activity-1', {
      behaviorContentHash: hashBehaviorFlow(firstBehavior),
    });
    const conversationId = 'persona-instruction-context';

    const first = await runFlow({
      flowDefinition: firstBehavior,
      prompt: 'first Activity',
      mode: 'conversation',
      conversationId,
      personaAttribution: firstAttribution,
      personaInstructionContext: firstContext,
      executionAuthority: authority,
    });
    expect(first.sharedState.personaInstructionContext).toEqual(firstContext);
    expect(first.sharedState.flowSnapshot).toEqual(firstBehavior);
    expect(persistedStates[persistedStates.length - 1].personaInstructionContext).toEqual(firstContext);

    const resumed = await runFlow({
      flowDefinition: firstBehavior,
      messages: [],
      mode: 'conversation',
      conversationId,
      personaAttribution: firstAttribution,
      personaInstructionContext: firstContext,
      executionAuthority: authority,
    });
    expect(resumed.sharedState.personaInstructionContext).toEqual(firstContext);

    await expect(runFlow({
      flowDefinition: firstBehavior,
      messages: [],
      mode: 'conversation',
      conversationId,
      personaAttribution: firstAttribution,
      personaInstructionContext: { ...firstContext, personaName: 'Changed' },
      executionAuthority: authority,
    })).rejects.toThrow('changed within one Activity');

    resumed.sharedState.frozenSystemPrompts = { [PROCESS]: 'old Persona prefix' };
    resumed.sharedState.codexSessions = {
      [PROCESS]: { sessionId: 'old-session' },
    } as unknown as SharedState['codexSessions'];
    Object.assign(resumed.sharedState, {
      mcpContext: {
        server: 'old-server',
        availableTools: [{
          name: 'old_tool',
          originalName: 'old_tool',
          server: 'old-server',
          description: 'Old Behavior tool',
          inputSchema: { type: 'object', properties: {} },
        }],
      },
      currentMCPNodes: [{
        id: 'old-mcp-node',
        properties: { boundServer: 'old-server', enabledTools: ['old_tool'] },
      }],
      armedSyntheticTools: ['read_resource'],
      toolNameMap: { old_tool: { server: 'old-server', tool: 'old_tool' } },
      behaviorRules: [{ action: 'old_tool', resource: '*', effect: 'allow' }],
      savedBehaviorRules: [{ action: 'old_tool', resource: '*', effect: 'allow' }],
      handoffRequested: { edgeId: 'old-edge', targetNodeId: 'old-target' },
      handoffInput: { targetNodeId: 'old-target', prompt: 'stale handoff' },
      handoffNameMap: { handoff_to_old: 'old-target' },
      handoffTargetTypes: { old_target: 'process' },
      pendingSubflowReturn: { subflowNodeId: 'old-subflow', callerNodeId: PROCESS },
      subflowToolNameMap: { call_subflow_old: 'old-subflow' },
      subflowDetachedToolNameMap: { start_subflow_old: 'old-subflow' },
      subflowInvocations: { old: { id: 'old' } },
      activeSubflowInvocationByNode: { old: 'old' },
      subflowSessions: { old: { conversationId: 'old-child' } },
      subflowLane: { parentConversationId: 'old-parent' },
      launchedTaskIds: ['old-task'],
      staticInjected: { old: 'old-run' },
      pendingToolCalls: [{
        id: 'old-call',
        type: 'function',
        function: { name: 'old_tool', arguments: '{}' },
      }],
      debugPendingToolCalls: [{
        id: 'old-debug-call',
        type: 'function',
        function: { name: 'old_tool', arguments: '{}' },
      }],
      debugPendingAction: { action: 'old-edge', nodeId: PROCESS, phase: 'after-model' },
      debugPauseRequested: true,
      resumesPausedRun: true,
      breakpoints: [PROCESS, 'tool:old_tool'],
      lastBreakNodeId: PROCESS,
      debugMode: true,
      executionTrace: [{ nodeId: PROCESS, nodeType: 'process' }],
      variables: { stale: 'v1' },
      todos: [{ id: 'old-todo', content: 'Old Behavior plan', status: 'pending', createdAt: 1, updatedAt: 1 }],
      mcpAppContexts: { old_app: { content: 'Old app context' } },
      turnBudgets: { [PROCESS]: 99 },
      forceSummaryTurn: true,
      capped: true,
      cappedReason: 'maxTurns',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0, byNode: {} },
      logicalRunId: 'old-run',
      recovery: { version: 1, runId: 'old-run' },
      runDepth: 7,
      chainDepth: 7,
      onApprovalRequired: 'auto',
      status: 'paused_debug',
      lastResponse: 'old response',
      lastError: { message: 'old error' },
      errorEventEmitted: true,
      isCancelled: true,
      statisticsFlowName: firstBehavior.name,
      statisticsFlowRevisionId: 'old-flow-fingerprint',
    });
    const retainedRevertOperations = {
      message: {
        messageId: 'message',
        root: 'workspace',
        snapshotId: 'snapshot',
        paths: ['kept.txt'],
        createdAt: 1,
      },
    };
    resumed.sharedState.revertOperations = retainedRevertOperations;
    const messagesBeforeSuccessor = structuredClone(resumed.sharedState.messages);

    // Deliberately retain the root id while changing all authored content. The
    // compiled PocketFlow cache is id-keyed, so serialized-state cleanup alone
    // is insufficient to install this revision.
    const successorBehavior = behaviorFlow(FLOW_ID, 'v2-with-no-tools');
    const successorAttribution = {
      ...firstAttribution,
      activityId: 'activity-2',
      behaviorRevisionId: 'behavior-revision-2',
    };
    const successorContext = personaInstructionContext('activity-2', {
      behaviorRevisionId: successorAttribution.behaviorRevisionId,
      rootFlowId: successorBehavior.id,
      behaviorContentHash: hashBehaviorFlow(successorBehavior),
    });
    const executeStep = FlowExecutor.executeStep as jest.Mock;
    const previousExecuteStep = executeStep.getMockImplementation()!;
    const observedEntries: Array<{
      nodeId: string | undefined;
      flowId: string | undefined;
      staleTools: string[];
      pendingToolCalls: unknown;
      staleHandoffTarget: string | undefined;
    }> = [];
    executeStep.mockImplementation(async (state: SharedState, ...args: unknown[]) => {
      observedEntries.push({
        nodeId: state.currentNodeId,
        flowId: state.flowSnapshot?.id,
        staleTools: state.mcpContext?.availableTools.map((tool) => tool.name) ?? [],
        pendingToolCalls: state.pendingToolCalls,
        staleHandoffTarget: state.handoffNameMap?.handoff_to_old,
      });
      return previousExecuteStep(state, ...args);
    });
    const clearFlowCache = FlowExecutor.clearFlowCache as jest.Mock;
    clearFlowCache.mockClear();
    const successor = await runFlow({
      flowDefinition: successorBehavior,
      messages: [],
      variables: { fresh: 'v2' },
      mode: 'conversation',
      conversationId,
      personaAttribution: successorAttribution,
      personaInstructionContext: successorContext,
      executionAuthority: authority,
    }).finally(() => executeStep.mockImplementation(previousExecuteStep));
    expect(successor.sharedState.personaInstructionContext).toEqual(successorContext);
    expect(successor.sharedState.flowId).toBe(successorBehavior.id);
    expect(successor.sharedState.flowSnapshot).toEqual(successorBehavior);
    expect(observedEntries[0]).toEqual({
      nodeId: undefined,
      flowId: successorBehavior.id,
      staleTools: [],
      pendingToolCalls: undefined,
      staleHandoffTarget: undefined,
    });
    expect(clearFlowCache).toHaveBeenCalledTimes(1);
    expect(clearFlowCache).toHaveBeenCalledWith(FLOW_ID);
    expect(successor.sharedState.frozenSystemPrompts).toBeUndefined();
    expect(successor.sharedState.codexSessions).toBeUndefined();
    for (const key of [
      'mcpContext',
      'currentMCPNodes',
      'armedSyntheticTools',
      'toolNameMap',
      'handoffRequested',
      'handoffInput',
      'handoffNameMap',
      'handoffTargetTypes',
      'pendingSubflowReturn',
      'subflowToolNameMap',
      'subflowDetachedToolNameMap',
      'subflowInvocations',
      'activeSubflowInvocationByNode',
      'subflowSessions',
      'subflowLane',
      'launchedTaskIds',
      'staticInjected',
      'pendingToolCalls',
      'debugPendingToolCalls',
      'debugPendingAction',
      'lastBreakNodeId',
      'mcpAppContexts',
      'todos',
      'turnBudgets',
      'forceSummaryTurn',
      'capped',
      'cappedReason',
      'usage',
    ] as const) {
      expect(successor.sharedState[key]).toBeUndefined();
    }
    expect(successor.sharedState.behaviorRules).toEqual(successorBehavior.behaviorRules ?? []);
    expect(successor.sharedState.savedBehaviorRules).toEqual(successorBehavior.behaviorRules ?? []);
    expect(successor.sharedState.variables).toEqual({ fresh: 'v2' });
    expect(successor.sharedState.breakpoints).toEqual([]);
    expect(successor.sharedState.revertOperations).toEqual(retainedRevertOperations);
    expect(successor.sharedState.messages.slice(0, messagesBeforeSuccessor.length))
      .toEqual(messagesBeforeSuccessor);
    expect(successor.sharedState.logicalRunId).not.toBe('old-run');
    expect(successor.sharedState.recovery?.runId).toBe(successor.sharedState.logicalRunId);
    expect(successor.sharedState.statisticsFlowName).toBe(successorBehavior.name);
    expect(successor.sharedState.statisticsFlowRevisionId).not.toBe('old-flow-fingerprint');

    await expect(runFlow({
      flowDefinition: { ...successorBehavior, name: 'tampered same-Activity Behavior' },
      messages: [],
      mode: 'conversation',
      conversationId,
      personaAttribution: successorAttribution,
      personaInstructionContext: successorContext,
      executionAuthority: authority,
    })).rejects.toThrow('does not match the attributed immutable revision');
  });

  it('rejects Persona identity instructions on a subflow child input', async () => {
    const context = personaInstructionContext();
    await expect(runFlowWithContext({
      flowId: FLOW_ID,
      prompt: 'child',
      mode: 'ephemeral',
      source: 'subflow',
      parentRunId: 'parent-conversation',
      personaAttribution: {
        personaId: context.personaId,
        activityId: context.activityId,
        behaviorRevisionId: context.behaviorRevisionId,
      },
      personaInstructionContext: context,
      executionAuthority: {
        assertCurrent: jest.fn(async () => undefined),
        signal: new AbortController().signal,
      },
    })).rejects.toThrow('confined to its top-level Behavior run');
  });

  it('suppresses a stale terminal flow event after delayed flow lookup while the successor publishes', async () => {
    (global as unknown as { __flujo_flow_run_event_bus?: unknown }).__flujo_flow_run_event_bus = undefined;
    const events: FlowEvent[] = [];
    const unsubscribe = getFlowRunEventBus().subscribe((event) => events.push(event));
    const getFlowMock = flowService.getFlow as jest.Mock;
    const executeStepMock = FlowExecutor.executeStep as jest.Mock;
    const previousGetFlow = getFlowMock.getMockImplementation()!;
    const previousExecuteStep = executeStepMock.getMockImplementation()!;
    let executionFinished = false;
    let terminalLookupCount = 0;
    let announceTerminalLookup!: () => void;
    const terminalLookupStarted = new Promise<void>((resolve) => {
      announceTerminalLookup = resolve;
    });
    let releaseStaleLookup!: (flow: { id: string; name: string; nodes: never[]; edges: never[] }) => void;
    const staleLookup = new Promise<{ id: string; name: string; nodes: never[]; edges: never[] }>((resolve) => {
      releaseStaleLookup = resolve;
    });
    const flow = { id: FLOW_ID, name: 'TestFlow', nodes: [] as never[], edges: [] as never[] };
    let currentGeneration = 1;
    const authorityFor = (generation: number): FlowExecutionAuthority => {
      const assertCurrent = jest.fn(async () => {
        if (currentGeneration !== generation) {
          throw new Error(`generation ${generation} lost terminal publication authority`);
        }
      });
      const commitWhileCurrent = jest.fn(async (task: () => Promise<unknown>) => {
        await assertCurrent();
        return task();
      }) as unknown as NonNullable<FlowExecutionAuthority['commitWhileCurrent']>;
      return {
        assertCurrent,
        signal: new AbortController().signal,
        commitWhileCurrent,
      };
    };
    const attribution = {
      personaId: 'persona-terminal',
      activityId: 'activity-old',
      behaviorRevisionId: 'revision-1',
    };

    getFlowMock.mockImplementation(async () => {
      if (executionFinished && terminalLookupCount++ === 0) {
        announceTerminalLookup();
        return staleLookup;
      }
      return flow;
    });
    executeStepMock.mockImplementation(async (sharedState: SharedState) => {
      const nodeId = sharedState.currentNodeId ?? START;
      sharedState.currentNodeId = nodeId;
      if (nodeId === START) {
        return { sharedState, action: `${START}->${PROCESS}` };
      }
      sharedState.lastResponse = 'generation-safe result';
      sharedState.messages.push({
        role: 'assistant',
        content: 'generation-safe result',
        id: `assistant-${currentGeneration}`,
        timestamp: currentGeneration,
        processNodeId: PROCESS,
      });
      executionFinished = true;
      return { sharedState, action: 'FINAL_RESPONSE' };
    });

    try {
      // This regression exercises the delayed catalog lookup on an unpinned
      // legacy run. New runs use their snapshot and do not perform that lookup.
      conversationStates.set('persona-terminal-old', {
        trackingInfo: { executionId: 'legacy-terminal', startTime: 1, nodeExecutionTracker: [] },
        conversationId: 'persona-terminal-old', flowId: FLOW_ID, personaTargetId: attribution.personaId,
        messages: [], status: 'completed', createdAt: 1, updatedAt: 1,
      } as unknown as SharedState);
      const staleRun = runFlow({
        flowId: FLOW_ID,
        prompt: 'old generation',
        mode: 'ephemeral',
        conversationId: 'persona-terminal-old',
        personaAttribution: attribution,
        executionAuthority: authorityFor(1),
      });
      await terminalLookupStarted;
      currentGeneration = 2;
      releaseStaleLookup(flow);
      await staleRun;
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(events).toEqual([]);

      executionFinished = false;
      await runFlow({
        flowId: FLOW_ID,
        prompt: 'successor generation',
        mode: 'ephemeral',
        conversationId: 'persona-terminal-successor',
        personaAttribution: { ...attribution, activityId: 'activity-successor' },
        executionAuthority: authorityFor(2),
      });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        flowId: FLOW_ID,
        conversationId: 'persona-terminal-successor',
        status: 'completed',
        outputText: 'generation-safe result',
      });
    } finally {
      unsubscribe();
      getFlowMock.mockImplementation(previousGetFlow);
      executeStepMock.mockImplementation(previousExecuteStep);
    }
  });
});

describe('resume after error — turn replay (issue #151)', () => {
  // The reported bug: Retrying an errored conversation whose parked node uses
  // `latest-message` re-runs that node directly, so it sees only the current
  // turn's tail and "loses all context about the conversation as a whole". The
  // fix (P1) re-enters the turn at its ENTRY node (the last user message's
  // processNodeId; the flow start node when unstamped) so a full-history entry
  // node rebuilds context before routing forward — but ONLY on an
  // error-recovery resume, so normal resumes are untouched.
  const ERRORED_CONV = 'conv-resume-after-error';

  // Errored conversation parked at the (latest-message) PROCESS node that
  // failed. The errored node wrote no message, so history ends on interim
  // output from the entry node.
  function seedErrored(status: 'error' | 'completed') {
    conversationStates.set(ERRORED_CONV, {
      trackingInfo: { executionId: 'e-err', startTime: 1, nodeExecutionTracker: [] },
      messages: [],
      flowId: FLOW_ID,
      conversationId: ERRORED_CONV,
      currentNodeId: PROCESS,
      status,
      createdAt: 1,
      updatedAt: 1,
    } as unknown as SharedState);
  }

  // What the client re-sends on Retry: a user turn stamped with the ENTRY node
  // (START) + interim assistant output from it; NO fresh trailing user turn.
  const retryMessages: FlowRunMessageInput[] = [
    { role: 'user', content: 'question', id: 'u1', timestamp: 1, processNodeId: START },
    { role: 'assistant', content: 'interim from start node', id: 'a1', timestamp: 2, processNodeId: START },
  ];

  // Record which node currentNodeId held when each step began.
  function captureStepNodes(): { seen: Array<string | undefined>; restore: () => void } {
    const seen: Array<string | undefined> = [];
    const stub = FlowExecutor.executeStep as jest.Mock;
    const impl = stub.getMockImplementation()!;
    stub.mockImplementation(async (sharedState: any) => {
      seen.push(sharedState.currentNodeId);
      return impl(sharedState);
    });
    return { seen, restore: () => stub.mockImplementation(impl) };
  }

  it('re-enters at the turn ENTRY node instead of the errored node on Retry', async () => {
    seedErrored('error');
    const { seen, restore } = captureStepNodes();
    try {
      const result = await runFlow({
        flowId: FLOW_ID,
        conversationId: ERRORED_CONV,
        messages: retryMessages, // Retry re-sends history; no new user turn
        userTurn: true,
        mode: 'conversation',
      });
      expect(result.status).toBe('completed');
      // Restarted at START (full-history entry node), NOT the parked
      // latest-message PROCESS node.
      expect(seen[0]).toBe(START);
    } finally {
      restore();
    }
  });

  it('does NOT redirect on a normal (non-error) resume', async () => {
    seedErrored('completed');
    const { seen, restore } = captureStepNodes();
    try {
      const result = await runFlow({
        flowId: FLOW_ID,
        conversationId: ERRORED_CONV,
        messages: retryMessages,
        userTurn: true,
        mode: 'conversation',
      });
      expect(result.status).toBe('completed');
      // Stays parked at PROCESS: the error-recovery redirect is dormant.
      expect(seen[0]).toBe(PROCESS);
    } finally {
      restore();
    }
  });

  it('falls back to the flow start node when the last user message is unstamped', async () => {
    seedErrored('error');
    // A run fetches the flow more than once (e.g. the statistics flow-name
    // snapshot before the replay guard), so serve the node-bearing flow for
    // EVERY call rather than just the first one.
    const getFlowMock = flowService.getFlow as jest.Mock;
    const previousGetFlow = getFlowMock.getMockImplementation()!;
    getFlowMock.mockImplementation(async () => ({
      id: FLOW_ID,
      name: 'TestFlow',
      nodes: [{ id: START, type: 'start' }, { id: PROCESS, type: 'process' }],
    }));
    const { seen, restore } = captureStepNodes();
    try {
      const result = await runFlow({
        flowId: FLOW_ID,
        conversationId: ERRORED_CONV,
        // Unstamped user turn + interim assistant output: the entry-node lookup
        // misses, so the start-node fallback (via flowService.getFlow) supplies START.
        messages: [
          { role: 'user', content: 'question', id: 'u1', timestamp: 1 },
          { role: 'assistant', content: 'interim', id: 'a1', timestamp: 2 },
        ],
        userTurn: true,
        mode: 'conversation',
      });
      expect(result.status).toBe('completed');
      expect(seen[0]).toBe(START);
    } finally {
      restore();
      getFlowMock.mockImplementation(previousGetFlow);
    }
  });

  it('ends with an error instead of working on for ever when no step comes next', async () => {
    (FlowExecutor.executeStep as jest.Mock).mockImplementationOnce(async (sharedState: SharedState) => ({ sharedState, action: 'a way that is not there', stepName: 'Write the letter' }));
    const result = await runFlow({ flowId: FLOW_ID, prompt: 'Hi', mode: 'conversation' });
    expect(result.status).toBe('error');
    expect(result.sharedState.lastError?.message).toContain('has no step that comes after "Write the letter"');
    expect(persistedStates.at(-1)?.status).toBe('error');
  });

  it('an ephemeral error-resume is NOT redirected (persisted conversations only)', async () => {
    // Ephemeral runs never adopt a persisted conversation, so seed via memory
    // and confirm the guard's !ephemeral clause keeps it parked at PROCESS.
    seedErrored('error');
    conversationStates.get(ERRORED_CONV)!.ephemeral = true as any;
    const { seen, restore } = captureStepNodes();
    try {
      const result = await runFlow({
        flowId: FLOW_ID,
        conversationId: ERRORED_CONV,
        messages: retryMessages,
        userTurn: true,
        mode: 'ephemeral',
      });
      expect(result.status).toBe('completed');
      expect(seen[0]).toBe(PROCESS);
    } finally {
      restore();
    }
  });
});
