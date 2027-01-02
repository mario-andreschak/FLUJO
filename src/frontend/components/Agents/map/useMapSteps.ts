import { useMemo, useState } from 'react';
import type { Edge, EdgeChangeset, NodeChangeset } from '@xyflow/react';
import { ARROW } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import type { Flow, FlowNode } from '@/shared/types/flow';

interface Look {
  measured?: { width?: number; height?: number };
  selected?: boolean;
  /** Where the step is while it is being dragged. */
  position?: { x: number; y: number };
}

const OF_THE_VIEW = new Set(['selected', 'dragging', 'measured', 'width', 'height', 'positionAbsolute', 'resizing']);

/** The line to an app or a file looks like it, also when a program wrote the agent without saying so. */
const LINES: Partial<Record<string, string>> = { mcp: 'mcpEdge', resource: 'resourceEdge' };

const withoutView = <Item extends object>(item: Item): Item =>
  Object.fromEntries(Object.entries(item).filter(([key]) => !OF_THE_VIEW.has(key))) as Item;

/** Where a line begins and ends. A program may leave that out, and the steps follow each other all the same. */
function dotsOf({ sourceHandle, targetHandle }: Edge, from: string, to: string) {
  const [start, end] = to === 'mcp' ? [`${from}-right-mcp`, 'mcp-left']
    : from === 'mcp' ? ['mcp-right', `${to}-left-mcp`]
      : to === 'resource' ? [`${from}-right-resource`, 'resource-in']
        : from === 'resource' ? ['resource-out', `${to}-left-resource`]
          : [`${from}-bottom`, `${to}-top`];
  return { sourceHandle: sourceHandle || start, targetHandle: targetHandle || end };
}

/** The steps as the map draws them. What only concerns looking at them stays here and is never saved. */
export function useMapSteps({ agent, nameOf, change, shown }: {
  agent: Flow;
  /** What a screen reader calls a step or a connection. */
  nameOf: (item: FlowNode | Edge) => string;
  change: (edit: (agent: Flow) => Flow, group?: string) => void;
  /** The step or connection that is open beside the map. */
  shown?: string;
}) {
  const [looks, setLooks] = useState<ReadonlyMap<string, Look>>(() => new Map(shown ? [[shown, { selected: true }]] : []));
  const [follows, setFollows] = useState(shown);
  if (follows !== shown) {
    setFollows(shown);
    if (!shown || !looks.get(shown)?.selected) {
      setLooks(new Map([...looks, ...(shown ? [[shown, looks.get(shown) ?? {}] as const] : [])].map(([id, look]) => [id, { ...look, selected: id === shown }])));
    }
  }

  const nodes = useMemo(() => agent.nodes.map(node => ({ ...withoutView(node), type: node.data.type, ariaLabel: nameOf(node), ...looks.get(node.id) })), [agent.nodes, nameOf, looks]);
  const edges = useMemo(() => {
    const kindOf = new Map(agent.nodes.map(({ id, data }) => [id, data.type]));
    return agent.edges.filter(({ source, target }) => kindOf.has(source) && kindOf.has(target)).map(edge => ({
      ...withoutView(edge),
      ...dotsOf(edge, kindOf.get(edge.source)!, kindOf.get(edge.target)!),
      ariaLabel: nameOf(edge),
      markerEnd: ARROW,
      markerStart: edge.markerStart && ARROW,
      selected: looks.get(edge.id)?.selected === true,
      type: LINES[kindOf.get(edge.target)!] ?? LINES[kindOf.get(edge.source)!] ?? 'custom',
    }));
  }, [agent.edges, agent.nodes, nameOf, looks]);

  const onNodesChange = (set: NodeChangeset<FlowNode>) => {
    const changes = set.toArray();
    const seen: [string, Look][] = [];
    const places = new Map<string, { x: number; y: number }>();
    for (const item of changes) {
      if (item.type === 'dimensions') seen.push([item.id, { measured: item.dimensions }]);
      if (item.type === 'select') seen.push([item.id, { selected: item.selected }]);
      if (item.type !== 'position') continue;
      const position = item.position ?? looks.get(item.id)?.position;
      if (item.dragging) seen.push([item.id, { position }]);
      else {
        if (position) places.set(item.id, position);
        seen.push([item.id, { position: undefined }]);
      }
    }
    if (places.size) {
      change(current => ({ ...current, nodes: current.nodes.map(node => {
        const place = places.get(node.id);
        return place && (place.x !== node.position.x || place.y !== node.position.y) ? { ...node, position: place } : node;
      }) }), `move:${[...places.keys()].join()}`);
    }
    if (seen.length) setLooks(current => merged(current, seen));
  };
  const onEdgesChange = (set: EdgeChangeset<Edge>) => {
    const seen = set.toArray().flatMap((item): [string, Look][] => item.type === 'select' ? [[item.id, { selected: item.selected }]] : []);
    if (seen.length) setLooks(current => merged(current, seen));
  };
  const select = (ids: readonly string[]) => setLooks(current => merged(
    new Map([...current].map(([id, look]) => [id, { ...look, selected: false }])), ids.map(id => [id, { selected: true }]),
  ));
  const chosen = (items: readonly { id: string; selected?: boolean }[]) => items.filter(({ selected }) => selected).map(({ id }) => id);
  return { nodes, edges, onNodesChange, onEdgesChange, select, chosenSteps: chosen(nodes), chosenWays: chosen(edges) };
}

function merged(current: ReadonlyMap<string, Look>, seen: readonly (readonly [string, Look])[]): ReadonlyMap<string, Look> {
  const next = new Map(current);
  for (const [id, look] of seen) {
    const { position, ...rest } = { ...next.get(id), ...look };
    next.set(id, position ? { ...rest, position } : rest);
  }
  return next;
}
