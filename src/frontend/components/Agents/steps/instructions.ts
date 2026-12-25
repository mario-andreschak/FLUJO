import type { Flow, FlowNode } from '@/shared/types/flow';
import { isOwnCondition, promptHandoffsForNode, readPrompt, writePrompt, type WrittenPrompt } from '@/utils/shared/handoffPrompt';
import { changeStep, withValues } from './stepEdits';

/** A way somebody wrote a rule for in their own words. */
export interface OwnWay {
  /** The connection. */
  id: string;
  to: FlowNode;
  words: string;
}

const readStep = (agent: Flow, step: FlowNode) => {
  const ways = promptHandoffsForNode(agent, step.id);
  return { ways, written: readPrompt(step.data.properties?.promptTemplate, ways) };
};

function rewrite(agent: Flow, id: string, edit: (step: ReturnType<typeof readStep>) => WrittenPrompt): Flow {
  const step = agent.nodes.find(node => node.id === id);
  return step ? changeStep(agent, id, data => withValues(data, { promptTemplate: writePrompt(edit(readStep(agent, step))) })) : agent;
}

/** What somebody wrote for an AI. The AI also reads there when it goes to which step; a person reads that at the way itself. */
export const instructionsOf = (agent: Flow, step: FlowNode): string => readStep(agent, step).written.text;

export const withInstructions = (agent: Flow, id: string, text: string): Flow => rewrite(agent, id, ({ written }) => ({ ...written, text }));

export function ownWaysOf(agent: Flow, step: FlowNode): OwnWay[] {
  const { ways, written } = readStep(agent, step);
  return ways.flatMap(way => {
    const words = written.conditions.get(way.toolName);
    const edge = agent.edges.find(({ source, target }) => (source === step.id && target === way.targetId) || (source === way.targetId && target === step.id));
    const to = agent.nodes.find(({ id }) => id === way.targetId);
    return edge && to && isOwnCondition(words, way) ? [{ id: edge.id, to, words }] : [];
  });
}

/** Writes when an AI goes to another step. Without words it decides by itself. */
export const withWordsOfWay = (agent: Flow, from: string, to: string, words: string): Flow => rewrite(agent, from, ({ ways, written }) => {
  const toolName = ways.find(({ targetId }) => targetId === to)?.toolName;
  if (!toolName) return written;
  const conditions = new Map(written.conditions);
  if (words.trim()) conditions.set(toolName, words.trimStart().replace(/\s*\n\s*/g, ' '));
  else conditions.delete(toolName);
  return { ...written, conditions };
});
