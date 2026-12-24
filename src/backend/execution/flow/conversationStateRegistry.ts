import type { Flow } from '@/shared/types/flow';
import type { SharedState } from './types';
import { DEFAULT_WORKSPACE, getCurrentWorkspace } from '@/utils/workspace';

/**
 * The live in-memory conversation-state map, workspace-scoped and
 * global-backed so every Next.js module instance shares ONE map.
 *
 * This module deliberately has no runtime dependencies on the execution
 * engine. Consumers that sit inside the FlowExecutor -> ProcessNode ->
 * ModelHandler import cycle (the conversation-log bus tap, streamed-message
 * folding, cancellation checks, todo/meeting tools) import it statically.
 * They previously lazily required the FlowExecutor module at runtime, which
 * resolved to a module object without `FlowExecutor` in the production
 * webpack bundle. Every bus event was then silently refused and nothing
 * reached the conversation log until the end-of-turn snapshot (issue #1319).
 */
declare global {
  var __flujo_conversation_states: Map<string, SharedState> | undefined;
  var __flujo_conversation_states_by_workspace: Map<string, Map<string, SharedState>> | undefined;
}

export function getConversationStates(): Map<string, SharedState> {
  const workspace = getCurrentWorkspace();
  if (workspace === DEFAULT_WORKSPACE) {
    return global.__flujo_conversation_states ??= new Map<string, SharedState>();
  }
  const byWorkspace = global.__flujo_conversation_states_by_workspace ??= new Map();
  let states = byWorkspace.get(workspace);
  if (!states) {
    states = new Map<string, SharedState>();
    byWorkspace.set(workspace, states);
  }
  return states;
}

/** The workspaces that have conversations in memory. */
export function workspacesWithConversations(): string[] {
  return [...(global.__flujo_conversation_states ? [DEFAULT_WORKSPACE] : []), ...(global.__flujo_conversation_states_by_workspace?.keys() ?? [])];
}

/** How many live conversations, in every workspace, are in one of `statuses` (Fleet's "is this machine working"). */
export function countLiveConversations(statuses: ReadonlySet<string>): number {
  const maps = [global.__flujo_conversation_states, ...(global.__flujo_conversation_states_by_workspace?.values() ?? [])];
  let count = 0;
  for (const states of maps) {
    if (!states) continue;
    for (const state of states.values()) if (state.status && statuses.has(state.status)) count++;
  }
  return count;
}

const AT_WORK: ReadonlySet<SharedState['status']> = new Set(['running', 'awaiting_tool_approval', 'paused_debug'] as const);

/** When the work a chat is part of began. A helper is part of the work of the chat that started it. */
export function workStartedAt(state: SharedState | undefined): number | undefined {
  const line = new Set<SharedState>();
  for (let current = state; current && !line.has(current);) {
    line.add(current);
    current = current.parentRunId ? getConversationStates().get(current.parentRunId) : undefined;
  }
  const starts = [...line].flatMap(({ statisticsRunStartedAt }) => statisticsRunStartedAt ?? []);
  return starts.length > 0 ? Math.min(...starts) : undefined;
}

/**
 * Chats of this workspace at work whose agent, or one of whose helpers, matches.
 * A chat counts once with all its helpers. `begunBy`: only work begun until then.
 */
export function runningChatsWith(uses: (flow: Flow) => boolean, begunBy = Infinity): number {
  const chats = new Set<string>();
  for (const [id, state] of getConversationStates()) {
    if (!AT_WORK.has(state.status) || (workStartedAt(state) ?? 0) > begunBy) continue;
    if (state.flowSnapshot && uses(state.flowSnapshot)) chats.add(state.rootConversationId ?? id);
  }
  return chats.size;
}
