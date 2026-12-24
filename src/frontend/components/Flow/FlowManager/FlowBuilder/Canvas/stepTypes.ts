import {
  FinishNode, HumanNode, MCPNode, ProcessNode, ResourceNode, SignalNode, StartNode, StaticNode, SubflowNode, TriggerNode,
} from '../CustomNodes';
import { CustomEdge, MCPEdge, ResourceEdge } from '../CustomEdges';

/** How each kind of step and connection is drawn, on the map and in every picture of an agent. */
export const nodeTypes = {
  start: StartNode,
  process: ProcessNode,
  finish: FinishNode,
  mcp: MCPNode,
  subflow: SubflowNode,
  resource: ResourceNode,
  signal: SignalNode,
  trigger: TriggerNode,
  static: StaticNode,
  human: HumanNode,
};

export const edgeTypes = {
  custom: CustomEdge,
  mcpEdge: MCPEdge,
  resourceEdge: ResourceEdge,
};
