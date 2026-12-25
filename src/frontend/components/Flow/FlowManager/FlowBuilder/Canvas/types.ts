import { MarkerType } from '@xyflow/react';

/** How a connection to a file is saved. */
export const resourceEdgeOptions = {
  type: 'resourceEdge',
  animated: false,
  style: { stroke: '#009688', strokeWidth: 2 },
  markerEnd: {
    type: MarkerType.ArrowClosed,
    width: 20,
    height: 20,
    color: '#009688',
  },
};

/** How a connection to an app is saved. */
export const mcpEdgeOptions = {
  type: 'mcpEdge',
  animated: false,
  style: { stroke: '#1976d2', strokeWidth: 2 },
  markerEnd: {
    type: MarkerType.ArrowClosed,
    width: 20,
    height: 20,
    color: '#1976d2',
  },
  markerStart: {
    type: MarkerType.ArrowClosed,
    width: 20,
    height: 20,
    color: '#1976d2',
  },
};
