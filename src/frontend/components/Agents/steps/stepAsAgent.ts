import type { Edge } from '@xyflow/react';
import { flowService } from '@/frontend/services/flow';
import type { Flow } from '@/shared/types/flow';
import { goesBothWays } from '@/utils/shared/stepWays';
import { addStep, appsOf, belongingsOf, filesOf, helpersOf, makeStep, withChoicesInInstructions, withValues } from './stepEdits';
import { stepConnections } from './stepTree';

/** Another agent can do the work of an AI step, as long as only one way leads on from it. */
export function canBeAgent(agent: Flow, id: string): boolean {
  const ways = stepConnections(agent).filter(edge => edge.source === id || edge.target === id);
  return agent.nodes.find(node => node.id === id)?.data.type === 'process'
    && ways.filter(edge => edge.source === id).length <= 1 && !ways.some(goesBothWays);
}

/** A step with its apps, files and helpers as an agent of its own, and the agent that asks it to do this work from now on. */
export function stepAsAgent(agent: Flow, id: string, name: string): { made: Flow; asker: Flow } {
  const step = agent.nodes.find(node => node.id === id)!;
  const { inputMode: rawInput, isolatedPrompt, allowCallerPrompt, captureVariable, captureResource, captureKv } = step.data.properties ?? {};
  const inputMode = rawInput === 'latest-message' || rawInput === 'isolated' ? rawInput : 'full-history';
  const innerStep = {
    ...step,
    data: withValues(step.data, {
      inputMode: 'full-history',
      isolatedPrompt: undefined,
      allowCallerPrompt: undefined,
      captureVariable: undefined,
      captureResource: undefined,
      captureKv: undefined,
    }),
  };
  const start = agent.nodes.find(node => node.data.type === 'start');
  const empty = flowService.createNewFlow(name);
  const alone = addStep({ ...empty, nodes: empty.nodes.map(node => ({ ...node, data: { ...node.data, properties: { ...node.data.properties, ...start?.data.properties } } })) }, innerStep);
  const { position } = alone.nodes.find(node => node.id === id)!;
  const things = [appsOf, filesOf, helpersOf].flatMap(of => of(agent, id));
  const isOfThings = (edge: Edge) => things.some(thing => [edge.source, edge.target].includes(thing.id) && [edge.source, edge.target].includes(id));
  const made = {
    ...alone,
    nodes: [...alone.nodes, ...things.map(thing => ({
      ...thing, position: { x: position.x + thing.position.x - step.position.x, y: position.y + thing.position.y - step.position.y },
    }))],
    edges: [...alone.edges, ...agent.edges.filter(isOfThings)],
  };
  const asking = makeStep('subflow', {
    label: name,
    properties: {
      subflowId: made.id,
      inputMode,
      outputMode: 'final-only',
      ...(inputMode === 'isolated' ? {
        ...(typeof isolatedPrompt === 'string' && isolatedPrompt ? { promptTemplate: isolatedPrompt } : {}),
        allowCallerPrompt: allowCallerPrompt !== false,
      } : {}),
      ...(typeof captureVariable === 'string' && captureVariable ? { captureVariable } : {}),
      ...(typeof captureResource === 'string' && captureResource ? { captureResource } : {}),
      ...(typeof captureKv === 'string' && captureKv ? { captureKv } : {}),
    },
  });
  const gone = belongingsOf(agent, id);
  return {
    made: withChoicesInInstructions(agent, made),
    asker: withChoicesInInstructions(agent, {
      ...agent,
      nodes: agent.nodes.filter(node => !gone.has(node.id)).map(node => node.id === id ? { ...asking, id, position: step.position } : node),
      edges: agent.edges.filter(edge => !isOfThings(edge)).map(edge => ({
        ...edge,
        ...(edge.source === id ? { sourceHandle: 'subflow-bottom' } : {}),
        ...(edge.target === id ? { targetHandle: 'subflow-top' } : {}),
      })),
    }),
  };
}
