import type { EdgeMarker } from '@xyflow/react';
import type { NodeType } from '@/shared/types/flow';
import StepOnMap from '../CustomNodes/StepOnMap';
import { AppWay, FileWay, StepWay } from '../CustomEdges/StepWay';

/** How each kind of step and connection is drawn, on the map and in every picture of an agent. */
export const nodeTypes: Record<NodeType, typeof StepOnMap> = {
  start: StepOnMap,
  process: StepOnMap,
  finish: StepOnMap,
  mcp: StepOnMap,
  subflow: StepOnMap,
  resource: StepOnMap,
  signal: StepOnMap,
  trigger: StepOnMap,
  static: StepOnMap,
  human: StepOnMap,
};

export const edgeTypes = {
  custom: StepWay,
  mcpEdge: AppWay,
  resourceEdge: FileWay,
};

/** Which way a line goes. */
export const ARROW: EdgeMarker = { type: 'arrowclosed', width: 18, height: 18 };
