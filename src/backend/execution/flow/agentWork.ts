import { letGoOfLinkedWork } from './linkedAsk';
import type { SharedState } from './types';
import { clearFrozenSystemPrompts } from './systemPromptFreeze';

/** Instructions and sessions at a provider are made anew from the agent as it is now. The talk stays. */
export function forgetPromptsOfAgent(state: SharedState): void {
  clearFrozenSystemPrompts(state);
  state.codexSessions = undefined;
  state.responsesSessions = undefined;
}

/**
 * Somebody else answers from now on. The talk and what a person set stay, but no ability, open decision or
 * unfinished helper of the agent before may reach the next one.
 */
export function forgetWorkOfAgent(state: SharedState): void {
  forgetPromptsOfAgent(state);
  state.currentNodeId = undefined;

  // What the steps of the agent before were allowed to use.
  state.mcpContext = undefined;
  state.currentMCPNodes = undefined;
  delete state.personaCoreAppRefs;
  state.armedSyntheticTools = undefined;
  state.loadedDeferredTools = undefined;
  state.learnedTools = undefined;
  state.toolNameMap = undefined;
  state.offeredToolNames = undefined;
  state.allowedToolNames = undefined;
  state.inheritedAllowedToolNames = undefined;
  state.allowedCalls = undefined;
  letGoOfLinkedWork(state);
  state.turnBudgets = undefined;
  state.mcpAppContexts = undefined;
  state.mcpSkillSelections = undefined;

  // Its way through its steps, and its helpers.
  state.handoffRequested = undefined;
  state.handoffInput = undefined;
  state.handoffNameMap = undefined;
  state.handoffTargetTypes = undefined;
  state.pendingSubflowReturn = undefined;
  state.subflowToolNameMap = undefined;
  state.subflowDetachedToolNameMap = undefined;
  state.subflowInvocations = undefined;
  state.activeSubflowInvocationByNode = undefined;
  state.subflowSessions = undefined;
  state.launchedTaskIds = undefined;
  state.subflowOrchestratorNodeId = undefined;
  state.staticInjected = undefined;

  // Tool calls and debugger stops that were still open.
  state.pendingToolCalls = undefined;
  state.debugPendingToolCalls = undefined;
  state.debugPendingAction = undefined;
  state.debugPauseRequested = false;
  state.resumesPausedRun = false;
  state.breakpoints = [];
  state.lastBreakNodeId = undefined;
  state.executionTrace = undefined;
}
