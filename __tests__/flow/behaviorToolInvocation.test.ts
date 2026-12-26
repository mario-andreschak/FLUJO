import {
  buildBehaviorToolDefinitions,
  buildBehaviorToolRegistry,
  executeBehaviorToolCall,
} from '@/backend/execution/flow/handlers/behaviorToolInvocation';
import type { SharedState } from '@/backend/execution/flow/types';

const conversationStates = new Map<string, SharedState>();
const runFlowMock = jest.fn();
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates } }));
// Live state is read through the dependency-free registry; share this suite's map.
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({
  getConversationStates: () => jest.requireMock<{ FlowExecutor: { conversationStates: Map<string, unknown> } }>('@/backend/execution/flow/FlowExecutor').FlowExecutor.conversationStates,
}));
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (...args: unknown[]) => runFlowMock(...args) }));

const pin = { behaviorId: 'research', behaviorRevisionId: 'revision', flowId: 'flow', contentHash: 'hash', flowSnapshot: { id: 'flow', name: 'Research', nodes: [], edges: [] }, createdAt: 1 };
jest.mock('@/backend/services/enduringAgents/behaviorCallPins', () => ({
  behaviorCallPinId: () => 'pin', getBehaviorCallPin: async () => undefined, createBehaviorCallPin: async () => pin, completeBehaviorCallPin: async () => undefined,
}));
jest.mock('@/backend/services/enduringAgents/behaviorFlowResolver', () => ({ resolveEffectiveBehaviorById: async () => ({ revision: {} }) }));

beforeEach(() => {
  conversationStates.clear();
  runFlowMock.mockReset();
});

describe('Persona Behavior tool registry', () => {
  it('keeps platform memory maintenance internal while advertising ordinary Behaviors', () => {
    const registry = buildBehaviorToolRegistry({
      personaId: 'persona_test',
      behaviors: [
        {
          ref: 'behavior_primary',
          slotKey: 'primary',
          name: 'Primary',
        },
        {
          ref: 'behavior_maintenance',
          slotKey: 'maintain_memory',
          name: 'Maintain memory',
        },
        {
          ref: 'behavior_research',
          slotKey: 'research',
          name: 'Research',
        },
      ],
      excludeBehaviorId: 'behavior_primary',
    });

    expect(Object.values(registry).map((target) => target.behaviorId))
      .toEqual(['behavior_research']);
    expect(buildBehaviorToolDefinitions(registry)).toEqual([
      expect.objectContaining({ name: expect.stringMatching(/^call_behavior_research_/) }),
    ]);
  });

  it('does its part as work of the chat, so it works in the folder of the chat and stops with it', async () => {
    const executionAuthority = { signal: new AbortController().signal, assertCurrent: async () => undefined, commitPersonaMutation: async () => undefined };
    conversationStates.set('parent', {
      conversationId: 'parent', logicalRunId: 'this-run', executionAuthority,
      personaAttribution: { personaId: 'persona', activityId: 'activity', behaviorRevisionId: 'primary' },
      behaviorToolRegistry: { call_behavior_research: { personaId: 'persona', behaviorId: 'research', name: 'Research', description: 'Research' } },
    } as unknown as SharedState);
    runFlowMock.mockResolvedValue({ status: 'completed', outputText: 'Found.', sharedState: {} });

    await expect(executeBehaviorToolCall('call_behavior_research', { task: 'Look' }, { conversationId: 'parent' })).resolves.toMatchObject({ success: true, data: { outputText: 'Found.' } });
    expect(runFlowMock).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Look', parentRunId: 'parent' }));
  });

  it.each([
    { executionExtensionOwned: true },
    { executionExtensionContext: {} },
  ])('refuses a protected synthetic Behavior call before pinning or starting a child', async protectedFields => {
    conversationStates.set('parent', {
      conversationId: 'parent',
      behaviorToolRegistry: {
        call_behavior_research: { personaId: 'persona', behaviorId: 'research', name: 'Research', description: 'Research' },
      },
      ...protectedFields,
    } as unknown as SharedState);

    await expect(executeBehaviorToolCall('call_behavior_research', { task: 'private input' }, { conversationId: 'parent' }))
      .resolves.toEqual({ success: false, error: 'execution_subflow_child_authority_required' });
    expect(runFlowMock).not.toHaveBeenCalled();
  });
});
