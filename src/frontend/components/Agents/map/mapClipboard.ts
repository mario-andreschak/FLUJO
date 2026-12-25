import type { Edge } from '@xyflow/react';
import { v4 as uuidv4 } from 'uuid';
import { flowClipboardStorageKey } from '@/frontend/utils/workspaceContentKeys';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { withChoicesInInstructions, withChoicesOfCopies } from '../steps/stepEdits';

interface Copied { nodes: FlowNode[]; edges: Edge[] }

const OFFSET = 40;

/** Copied steps stay in the browser, so they can be put into another agent of the workspace. */
export function copySteps(agent: Flow, ids: readonly string[]): boolean {
  const { nodes, edges } = agent;
  const chosen = nodes.filter(node => ids.includes(node.id) && node.data.type !== 'start');
  if (!chosen.length) return false;
  const isChosen = (id: string) => chosen.some(node => node.id === id);
  const { nodes: steps, edges: ways } = withChoicesInInstructions(agent, { ...agent, nodes: chosen, edges: edges.filter(edge => isChosen(edge.source) && isChosen(edge.target)) });
  const copied: Copied = { nodes: steps, edges: ways };
  try {
    localStorage.setItem(flowClipboardStorageKey(), JSON.stringify(copied));
    return true;
  } catch {
    return false;
  }
}

function readCopied(): Copied | null {
  try {
    const copied = JSON.parse(localStorage.getItem(flowClipboardStorageKey()) ?? 'null') as Copied | null;
    return copied?.nodes?.length ? copied : null;
  } catch {
    return null;
  }
}

export const hasCopiedSteps = () => readCopied() !== null;

export function pasteSteps(agent: Flow): { agent: Flow; ids: string[] } {
  const copied = readCopied();
  if (!copied) return { agent, ids: [] };
  const ids = new Map(copied.nodes.map(({ id }) => [id, uuidv4()]));
  return {
    ids: [...ids.values()],
    agent: withChoicesOfCopies(copied, {
      ...agent,
      nodes: [...agent.nodes, ...copied.nodes.map(node => ({ ...node, id: ids.get(node.id)!, position: { x: node.position.x + OFFSET, y: node.position.y + OFFSET } }))],
      edges: [...agent.edges, ...(copied.edges ?? []).map(edge => ({ ...edge, id: uuidv4(), source: ids.get(edge.source)!, target: ids.get(edge.target)! }))],
    }, ids),
  };
}
