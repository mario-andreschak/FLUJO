/** @jest-environment node */
jest.mock('@/backend/execution/flow/ultracode/ultracodeTurn', () => ({ installUltracodeTurn: jest.fn(async () => undefined) }));
jest.mock('@/backend/execution/flow/recoveryCheckpoint', () => ({ initializeRecovery: jest.fn(async () => undefined) }));

import { installRunInputs } from '@/backend/execution/flow/runStateSetup';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlowRunInput } from '@/backend/execution/flow/runFlowContract';

function install(sharedState: SharedState, input: Partial<FlowRunInput>) {
  return installRunInputs({
    sharedState, input: { flowId: 'flow-1', messages: [], ...input } as FlowRunInput, effectiveConvId: sharedState.conversationId ?? 'child-1',
    flujodebug: false, userTurn: true, ephemeral: false, requireApproval: undefined, resumingPausedLogicalRun: false,
    resetPersonaPromptPrefix: false, personaInstructionContext: undefined, personaCoreAppRefs: undefined,
  });
}

describe('a run\'s own model settings (#1889)', () => {
  it('puts the settings a helper hands over on the conversation, keeps them when a run names none, and clears them with null', async () => {
    const state = { conversationId: 'child-1', messages: [], flowId: 'flow-1' } as unknown as SharedState;
    await install(state, { modelOverrides: { reasoningEffort: 'high' } });
    expect(state.modelOverrides).toEqual({ reasoningEffort: 'high' });
    await install(state, {});
    expect(state.modelOverrides).toEqual({ reasoningEffort: 'high' });
    await install(state, { modelOverrides: null });
    expect(state.modelOverrides).toBeUndefined();
  });

  it('keeps outside-request settings through internal resumes and clears them for the next request', async () => {
    const state = { conversationId: 'child-1', messages: [], flowId: 'flow-1' } as unknown as SharedState;
    await install(state, { requestModelOverrides: { temperature: 0.2, maxTokens: 50 } });
    expect(state.requestModelOverrides).toEqual({ temperature: 0.2, maxTokens: 50 });
    await install(state, {});
    expect(state.requestModelOverrides).toEqual({ temperature: 0.2, maxTokens: 50 });
    await install(state, { requestModelOverrides: null });
    expect(state.requestModelOverrides).toBeUndefined();
  });
});
