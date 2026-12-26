import type { MarkerType } from '@xyflow/react';

/** Written out, because the list of agents needs it too and would bring the whole library of the maps along. */
const ARROW: `${MarkerType}` = 'arrowclosed';

/** How a connection to a file is saved. */
export const resourceEdgeOptions = {
  type: 'resourceEdge',
  animated: false,
  style: { stroke: '#009688', strokeWidth: 2 },
  markerEnd: {
    type: ARROW,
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
    type: ARROW,
    width: 20,
    height: 20,
    color: '#1976d2',
  },
  markerStart: {
    type: ARROW,
    width: 20,
    height: 20,
    color: '#1976d2',
  },
};
