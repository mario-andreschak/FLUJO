const rememberMemoryMock = jest.fn();
const createPersonaGoalWorkItemMock = jest.fn();
const readPersonaGoalRuntimeMock = jest.fn();
const recallPersonaMemoryMock = jest.fn();
const unpinMemoryFromCoreMock = jest.fn();
const suggestBehaviorInstructionImprovementMock = jest.fn();

jest.mock('@/backend/services/enduringAgents', () => ({
  correctMemory: jest.fn(),
  createPersonaWorkItem: jest.fn(),
  createPersonaGoalWorkItem: (...args: unknown[]) => createPersonaGoalWorkItemMock(...args),
  forgetMemory: jest.fn(),
  pinMemoryToCore: jest.fn(),
  promoteRunTodoToWorkItem: jest.fn(),
  storeMemoryCandidate: (...args: unknown[]) => rememberMemoryMock(...args),
  listNotesInUse: async () => [],
  recallPersonaMemory: (...args: unknown[]) => recallPersonaMemoryMock(...args),
  suggestBehaviorInstructionImprovement: (...args: unknown[]) => (
    suggestBehaviorInstructionImprovementMock(...args)
  ),
  unpinMemoryFromCore: (...args: unknown[]) => unpinMemoryFromCoreMock(...args),
  updatePersonaWorkItem: jest.fn(),
}));

jest.mock('@/backend/services/enduringAgents/goalRuntimeRead', () => ({
  readPersonaGoalRuntime: (...args: unknown[]) => readPersonaGoalRuntimeMock(...args),
}));

jest.mock('@/backend/services/enduringAgents/memoryKernel', () => ({
  correctMemory: jest.fn(),
  forgetMemory: jest.fn(),
  pinMemoryToCore: jest.fn(),
  storeMemoryCandidate: (...args: unknown[]) => rememberMemoryMock(...args),
  listNotesInUse: async () => [],
  recallPersonaMemory: (...args: unknown[]) => recallPersonaMemoryMock(...args),
  unpinMemoryFromCore: (...args: unknown[]) => unpinMemoryFromCoreMock(...args),
}));

import type OpenAI from 'openai';

import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import {
  PERSONA_TOOL_NAMES,
  buildPersonaTools,
  executePersonaTool,
  isPersonaToolName,
} from '@/backend/execution/flow/handlers/personaTools';
import type { FlowExecutionAuthority } from '@/backend/execution/flow/types';
import { PERSONA_NATIVE_ABILITY_IDS } from '@/shared/types/enduringAgent';

function authority(): FlowExecutionAuthority {
  const commitPersonaMutation = jest.fn(async (task: (context: never) => Promise<unknown>) => (
    task({} as never)
  )) as unknown as NonNullable<FlowExecutionAuthority['commitPersonaMutation']>;
  return {
    signal: new AbortController().signal,
    assertCurrent: jest.fn(async () => undefined),
    commitPersonaMutation,
  };
}

describe('authored Persona tools', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('advertises only explicitly authored fixed definitions in canonical order', () => {
    expect(buildPersonaTools(['work_item_create', 'remember', 'unknown', 'remember']))
      .toEqual([
        expect.objectContaining({ name: 'remember' }),
        expect.objectContaining({ name: 'work_item_create' }),
      ]);
    expect(buildPersonaTools(['unpin', 'pin'])).toEqual([
      expect.objectContaining({ name: 'pin' }),
      expect.objectContaining({ name: 'unpin' }),
    ]);
    expect(buildPersonaTools(undefined)).toEqual([]);
  });

  it('accepts every shared native ability in the backend without a second allow-list', () => {
    expect(PERSONA_TOOL_NAMES).toBe(PERSONA_NATIVE_ABILITY_IDS);
    expect(PERSONA_NATIVE_ABILITY_IDS.every(isPersonaToolName)).toBe(true);
    expect(buildPersonaTools(PERSONA_NATIVE_ABILITY_IDS).map((tool) => tool.name))
      .toEqual(PERSONA_NATIVE_ABILITY_IDS);
  });

  it('binds Goal creation to the current Persona Activity and passes an explicit caller key', async () => {
    const args = {
      idempotency_key: 'goal-request-1',
      title: 'Follow up a synthetic case',
      success_criteria: 'Record a verified next action and terminal outcome.',
    };
    await expect(executePersonaTool('work_item_goal_create', args, {}))
      .resolves.toMatchObject({ success: false });
    expect(createPersonaGoalWorkItemMock).not.toHaveBeenCalled();
    const executionAuthority = authority();
    createPersonaGoalWorkItemMock.mockResolvedValue({ created: true, item: { id: 'goal_saved' } });
    await expect(executePersonaTool('work_item_goal_create', args, {
      executionAuthority,
      personaAttribution: {
        personaId: 'persona_owner', activityId: 'activity_owner', behaviorRevisionId: 'revision_owner',
      },
    })).resolves.toMatchObject({ success: true, data: { created: true, item: { id: 'goal_saved' } } });
    expect(createPersonaGoalWorkItemMock).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_owner', idempotencyKey: 'goal-request-1',
      goal: { successCriteria: args.success_criteria },
      sourceRefs: [{ kind: 'activity', id: 'activity_owner' }],
    }), { executionAuthority });
  });

  it('requires a trusted current Activity before and after owner-scoped Goal runtime reads', async () => {
    const args = { goal_id: 'goal_owner' };
    await expect(executePersonaTool('work_item_runtime_read', args, {}))
      .resolves.toMatchObject({ success: false });
    expect(readPersonaGoalRuntimeMock).not.toHaveBeenCalled();
    const executionAuthority = authority();
    readPersonaGoalRuntimeMock.mockResolvedValue({ state: 'accepted_running', verified: true });
    const ctx = { executionAuthority, personaAttribution: {
      personaId: 'persona_owner', activityId: 'activity_owner', behaviorRevisionId: 'revision_owner',
    } };
    await expect(executePersonaTool('work_item_runtime_read', args, ctx))
      .resolves.toMatchObject({ success: true, data: { state: 'accepted_running' } });
    expect(readPersonaGoalRuntimeMock).toHaveBeenCalledWith('persona_owner', 'goal_owner');
    expect(executionAuthority.assertCurrent).toHaveBeenCalledTimes(2);
    (executionAuthority.assertCurrent as jest.Mock).mockRejectedValueOnce(new Error('stale Activity'));
    await expect(executePersonaTool('work_item_runtime_read', args, ctx))
      .resolves.toMatchObject({ success: false, error: 'stale Activity' });
    expect(readPersonaGoalRuntimeMock).toHaveBeenCalledTimes(1);
  });

  it('requires evidence ids on the maintenance-only remember facade', () => {
    const [remember] = buildPersonaTools(['remember'], { maintenanceMemoryProposal: true });

    expect(remember).toMatchObject({
      name: 'remember',
      description: expect.stringContaining('post-Activity maintenance'),
      inputSchema: {
        required: expect.arrayContaining([
          'content',
          'kind',
          'scope',
          'confidence',
          'importance',
          'evidence_ids',
        ]),
        properties: {
          confidence: expect.objectContaining({ minimum: 0, maximum: 1 }),
          importance: expect.objectContaining({ minimum: 0, maximum: 1 }),
          evidence_ids: expect.objectContaining({ minItems: 1, maxItems: 10 }),
        },
      },
    });
  });

  it.each([
    'remember',
    'recall',
    'correct',
    'forget',
    'pin',
    'unpin',
  ] as const)('fails closed for %s without trusted Persona attribution and mutation authority', async (toolName) => {
    await expect(executePersonaTool(toolName, {}, {})).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('trusted, fenced top-level Persona Activity'),
    });
    expect(rememberMemoryMock).not.toHaveBeenCalled();
    expect(recallPersonaMemoryMock).not.toHaveBeenCalled();
    expect(unpinMemoryFromCoreMock).not.toHaveBeenCalled();
  });

  it('forces remember into a provenance-bearing model candidate under the live fence', async () => {
    const executionAuthority = authority();
    rememberMemoryMock.mockImplementation(async ({ id }) => ({ id, status: 'candidate' }));
    const result = await executePersonaTool('remember', {
      content: 'Candidate fact',
      kind: 'semantic',
      scope: 'persona',
      confidence: 0.75,
      importance: 0.6,
    }, {
      conversationId: 'conversation_persona',
      executionAuthority,
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    });

    expect(result).toMatchObject({
      success: true,
      data: { proposed: true, outcome: 'waits_for_review', message: expect.stringContaining('It counts once the user keeps it') },
    });
    expect(rememberMemoryMock).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_test',
      status: 'candidate',
      trust: 'model_inference',
      sourceRefs: [{
        kind: 'activity',
        id: 'activity_test',
        uri: 'flujo://conversation/conversation_persona',
      }],
    }), { executionAuthority });
  });

  it.each([
    ['active', 'already_confirmed', 'a note that counts already says exactly this'],
    ['candidate', 'already_waiting', 'already waits for the user to keep it'],
  ])('tells the agent that nothing new was saved when an %s note says the same', async (status, outcome, words) => {
    const stored = { id: 'memory_stored_before', status };
    rememberMemoryMock.mockResolvedValue(stored);
    const result = await executePersonaTool('remember', {
      content: 'Known fact',
      kind: 'semantic',
      scope: 'persona',
      confidence: 0.75,
      importance: 0.6,
    }, {
      executionAuthority: authority(),
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    });

    expect(result).toEqual({
      success: true,
      data: { proposed: false, outcome, message: expect.stringContaining(words), memory: stored },
    });
  });

  it('routes maintenance remember calls through the dispatcher validator without direct storage', async () => {
    const executionAuthority = authority();
    executionAuthority.proposePersonaMemoryMaintenance = jest.fn(async () => ({
      success: false,
      error: 'memories.0.importance: Expected number to be less than or equal to 1',
    }));
    const proposal = {
      content: 'Candidate fact',
      kind: 'semantic',
      scope: 'persona',
      confidence: 0.75,
      importance: 2,
      evidence_ids: ['evidence_1'],
    };

    await expect(executePersonaTool('remember', proposal, {
      conversationId: 'conversation_maintenance',
      executionAuthority,
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_maintenance',
        behaviorRevisionId: 'revision_maintenance',
      },
    })).resolves.toEqual({
      success: false,
      error: 'memories.0.importance: Expected number to be less than or equal to 1',
    });
    expect(executionAuthority.proposePersonaMemoryMaintenance).toHaveBeenCalledWith(proposal);
    expect(rememberMemoryMock).not.toHaveBeenCalled();
  });

  it('dispatches an advertised Persona tool through ModelHandler with the same fence', async () => {
    const executionAuthority = authority();
    rememberMemoryMock.mockResolvedValue({ id: 'memory_dispatched', status: 'candidate' });
    const toolCall = {
      id: 'call_remember',
      type: 'function',
      function: {
        name: 'remember',
        arguments: JSON.stringify({ content: 'Dispatched candidate fact' }),
      },
    } as OpenAI.ChatCompletionMessageFunctionToolCall;

    const result = await ModelHandler.processToolCalls({
      conversationId: 'conversation_persona',
      toolCalls: [toolCall],
      executionAuthority,
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error.message);
    expect(result.value.toolCallMessages).toHaveLength(1);
    expect(result.value.toolCallMessages[0]).toMatchObject({
      role: 'tool',
      tool_call_id: 'call_remember',
      content: expect.stringContaining('memory_dispatched'),
    });
    expect(rememberMemoryMock).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_test',
      content: 'Dispatched candidate fact',
      status: 'candidate',
      trust: 'model_inference',
    }), { executionAuthority });
  });

  it('unpins through the owning Activity mutation authority without deleting the record', async () => {
    const executionAuthority = authority();
    const remainingCore = [{ id: 'memory_remaining' }];
    unpinMemoryFromCoreMock.mockResolvedValue(remainingCore);

    await expect(executePersonaTool('unpin', { memory_id: 'memory_target' }, {
      executionAuthority,
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    })).resolves.toEqual({
      success: true,
      data: { unpinned: true, core: remainingCore },
    });
    expect(unpinMemoryFromCoreMock).toHaveBeenCalledWith(
      'persona_test',
      'memory_target',
      { executionAuthority },
    );
  });

  it('fence-checks recall before and after reading active memory', async () => {
    const executionAuthority = authority();
    recallPersonaMemoryMock.mockResolvedValue({ results: [], total: 0, waiting: 2 });
    await expect(executePersonaTool('recall', { query: 'release', limit: 5 }, {
      executionAuthority,
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    })).resolves.toEqual({
      success: true,
      data: {
        memories: [], notes_in_total: 0, notes_waiting: 2,
        about_waiting_notes: expect.stringMatching(/wait for them under "Needs you".*do not offer to save it/),
      },
    });
    expect(executionAuthority.assertCurrent).toHaveBeenCalledTimes(2);
    expect(recallPersonaMemoryMock).toHaveBeenCalledWith('persona_test', {
      query: 'release', limit: 50, offset: 0, coreOnly: false,
    });
  });

  it('tells the agent which notes the user kept, whoever wrote them', async () => {
    const note = { content: 'Closed on Mondays.', kind: 'semantic', trust: 'model_inference', importance: 0.5, createdAt: 1 };
    recallPersonaMemoryMock.mockResolvedValue({
      results: [
        { item: { ...note, id: 'memory_kept', reviewedAt: 2 }, fits: true },
        { item: { ...note, id: 'memory_by_itself' }, fits: true },
      ],
      total: 2, waiting: 0,
    });
    const { data } = await executePersonaTool('recall', { query: 'closed' }, {
      executionAuthority: authority(),
      personaAttribution: { personaId: 'persona_test', activityId: 'activity_test', behaviorRevisionId: 'revision_test' },
    }) as { data: { memories: Array<{ id: string; kept_by_user?: true }> } };
    expect(data.memories.filter(({ kept_by_user: kept }) => kept).map(({ id }) => id)).toEqual(['memory_kept']);
  });

  it('turns a reusable lesson into a reviewable improvement under the live fence', async () => {
    const executionAuthority = authority();
    suggestBehaviorInstructionImprovementMock.mockResolvedValue({
      id: 'proposal_safe',
      status: 'awaiting_approval',
    });

    await expect(executePersonaTool('suggest_improvement', {
      behavior_slot: 'primary',
      rationale: 'The same validation step was missed twice.',
      instruction: 'Run the focused regression test before reporting completion.',
    }, {
      executionAuthority,
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    })).resolves.toMatchObject({
      success: true,
      data: { proposed: true, applied: false },
    });

    expect(executionAuthority.assertCurrent).toHaveBeenCalledTimes(2);
    expect(suggestBehaviorInstructionImprovementMock).toHaveBeenCalledWith({
      personaId: 'persona_test',
      slotKey: 'primary',
      rationale: 'The same validation step was missed twice.',
      instruction: 'Run the focused regression test before reporting completion.',
      evidenceRefs: [{ kind: 'activity', id: 'activity_test' }],
    });
  });
});
