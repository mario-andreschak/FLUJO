import type { FlowEngine } from './engine/FlowEngine';
import { DEFAULT_WORKSPACE, getCurrentWorkspace } from '@/utils/workspace';

/**
 * The flow engine of each workspace, with its compiled flows. Global-backed so
 * every module instance shares one engine, and apart from FlowExecutor so that
 * deleting a chat does not load the engine only to clear its compiled flow.
 */
declare global {
  var __flujo_flow_engine: FlowEngine | undefined;
  var __flujo_flow_engines_by_workspace: Map<string, FlowEngine> | undefined;
}

export function currentFlowEngine(): FlowEngine | undefined {
  const workspace = getCurrentWorkspace();
  return workspace === DEFAULT_WORKSPACE
    ? global.__flujo_flow_engine
    : global.__flujo_flow_engines_by_workspace?.get(workspace);
}

export function setCurrentFlowEngine(engine: FlowEngine): void {
  const workspace = getCurrentWorkspace();
  if (workspace === DEFAULT_WORKSPACE) global.__flujo_flow_engine = engine;
  else (global.__flujo_flow_engines_by_workspace ??= new Map()).set(workspace, engine);
}

/** Forgets compiled flows, all of the workspace or only one, for example after a flow was edited. */
export function clearFlowCache(flowId?: string): void {
  currentFlowEngine()?.clearCache(flowId);
}
