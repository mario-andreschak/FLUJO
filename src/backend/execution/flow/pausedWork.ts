import { resumePersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import type { ChatRun } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { approvalLevelOf } from './approvalSetting';
import { getConversationStates } from './conversationStateRegistry';
import { persistConversationState } from './persistConversationState';
import type { SharedState } from './types';

type HeldChat = Pick<SharedState, 'status' | 'debugBoundary' | 'statisticsRunStartedAt' | 'updatedAt'>;

/** The work of a chat that was held before a step when FLUJO was closed. It stays held, and nothing else knows of it. */
export function heldRunOf({ status, debugBoundary, statisticsRunStartedAt, updatedAt }: HeldChat): ChatRun | undefined {
  if (status !== 'paused_debug') return undefined;
  return {
    id: `held-${debugBoundary?.timestamp ?? updatedAt}`, startedAt: statisticsRunStartedAt ?? updatedAt ?? 0, steps: [], waitsFor: 'test', held: debugBoundary?.held,
  };
}

/** Nothing holds the work any more. The step it was held before is still to be done. */
export async function letGo(chat: string, state: SharedState): Promise<void> {
  Object.assign(state, {
    debugMode: false, debugPauseRequested: false, debugBoundary: undefined, breakpoints: [], lastBreakNodeId: undefined,
    status: 'running', resumesPausedRun: true,
  } satisfies Partial<SharedState>);
  getConversationStates().set(chat, state);
  await persistConversationState(`conversations/${chat}` as StorageKey, state);
}

/** Lets an agent with memory go on with work that was held. Undefined when nobody knows any more which work it was. */
export function letPersonaGoOn(chat: string, state: SharedState) {
  const { personaId, activityId, behaviorRevisionId } = state.personaAttribution ?? {};
  if (!personaId || !activityId || !behaviorRevisionId) return undefined;
  return resumePersonaFlowDispatch({
    personaId,
    activityId,
    behaviorRevisionId,
    conversationId: chat,
    reason: 'debug',
    flowInputPatch: { requireApproval: approvalLevelOf(state), debug: false, continueDebug: true, userTurn: false },
    prepare: async ({ installExecutionAuthority }) => {
      installExecutionAuthority(state);
      await letGo(chat, state);
      return 'resume' as const;
    },
  });
}
