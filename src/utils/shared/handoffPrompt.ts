import type { Edge } from '@xyflow/react';
import type { FlowNode } from '@/shared/types/flow';
import type { EdgeCondition } from './edgeConditions';
import { buildHandoffToolNameMap } from '@/shared/utils/handoffNaming';
import { encodeBindingPill, findBindings } from './mcpBinding';

export interface PromptHandoff {
  targetId: string;
  toolName: string;
  targetLabel: string;
  targetType: string;
  edgeCondition?: EdgeCondition;
}

interface HandoffGraph {
  nodes: FlowNode[];
  edges: Edge[];
}

interface ReconcileHandoffPromptInput {
  prompt: string;
  nodeId: string;
  previous: HandoffGraph;
  next: HandoffGraph;
}

const HANDOFF_SECTION = /(?:^|(?:\r?\n){2})(?:#{1,6}\s*)?handoff conditions\s*:[^\S\n]*(?:\n|$)/gi;
const CONDITION = /^\s*-\s*(\S.*?),\s*hand off to\s*$/i;
const STEP_IS_COMPLETE = 'When this step is complete';
const GOES_ON = 'When the workflow should continue to ';

/** What a person wrote for an AI, and when the AI takes each way. Both stand in one prompt. */
export interface WrittenPrompt {
  text: string;
  /** By the name of the handoff tool. */
  conditions: ReadonlyMap<string, string>;
}

function isAttachmentEdge(edge: Edge): boolean {
  const edgeType = (edge.data as { edgeType?: string } | undefined)?.edgeType;
  return edge.type === 'mcpEdge'
    || edgeType === 'mcp'
    || edgeType === 'resource'
    || !!edgeType?.includes('mcp');
}

/** Return every handoff tool exposed by a Process node, in runtime edge order. */
export function promptHandoffsForNode(graph: HandoffGraph, nodeId: string): PromptHandoff[] {
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const targets: Array<{ id: string; edgeCondition?: EdgeCondition }> = [];
  const seen = new Set<string>();

  for (const edge of graph.edges) {
    if (isAttachmentEdge(edge)) continue;
    const data = edge.data as {
      bidirectional?: boolean;
      condition?: EdgeCondition;
    } | undefined;
    let targetId: string | undefined;
    let edgeCondition: EdgeCondition | undefined;
    if (edge.source === nodeId) {
      targetId = edge.target;
      edgeCondition = data?.condition;
    } else if (edge.target === nodeId && data?.bidirectional === true) {
      targetId = edge.source;
    }
    if (!targetId || seen.has(targetId) || !nodesById.has(targetId)) continue;
    seen.add(targetId);
    targets.push({ id: targetId, edgeCondition });
  }

  const nameMap = buildHandoffToolNameMap(targets.map(({ id }) => {
    const target = nodesById.get(id)!;
    return { id, label: target.data.label, type: target.type || target.data.type };
  }));

  return targets.map(({ id, edgeCondition }) => {
    const target = nodesById.get(id)!;
    return {
      targetId: id,
      toolName: nameMap.get(id) || `handoff_to_${id}`,
      targetLabel: target.data.label || target.data.type || 'next step',
      targetType: target.data.type || target.type || 'node',
      ...(edgeCondition ? { edgeCondition } : {}),
    };
  });
}

function fallbackPromptHandoffCondition(handoff: PromptHandoff): string {
  const condition = handoff.edgeCondition;
  if (!condition || condition.kind === 'always') {
    return handoff.targetType === 'finish'
      ? STEP_IS_COMPLETE
      : `${GOES_ON}${handoff.targetLabel}`;
  }
  const value = typeof condition.value === 'string' ? condition.value : '';
  const target = condition.target === 'last-message' ? 'latest message' : 'result';
  if (condition.kind === 'contains') {
    return condition.negate
      ? `If the ${target} does not contain "${value}"`
      : `If the ${target} contains "${value}"`;
  }
  if (condition.kind === 'equals') {
    return condition.negate
      ? `If the ${target} does not equal "${value}"`
      : `If the ${target} equals "${value}"`;
  }
  return condition.negate
    ? `If the ${target} does not match /${value}/`
    : `If the ${target} matches /${value}/`;
}

const isHandoffBinding = ({ kind, server }: { kind: string; server: string }) => kind === 'tool' && server === 'handoff';

/** Lines of the section that say something else, or name a way that is not there, belong to the text, so nothing a person wrote gets lost. */
export function readPrompt(prompt: unknown, ways?: readonly PromptHandoff[]): WrittenPrompt {
  const conditions = new Map<string, string>();
  if (typeof prompt !== 'string') return { text: '', conditions };
  const header = [...prompt.matchAll(HANDOFF_SECTION)].at(-1);
  if (!header) return { text: prompt, conditions };
  const others = prompt.slice(header.index + header[0].length).split(/\r?\n/).filter((line) => {
    const binding = findBindings(line).find(isHandoffBinding);
    const condition = binding && CONDITION.exec(line.slice(0, binding.index))?.[1];
    if (!binding || !condition || ways?.every(({ toolName }) => toolName !== binding.name)) return true;
    conditions.set(binding.name, condition);
    return false;
  });
  if (conditions.size === 0) return { text: prompt, conditions };
  return { text: [prompt.slice(0, header.index), others.join('\n').trim()].filter(Boolean).join('\n\n'), conditions };
}

export function writePrompt({ text, conditions }: WrittenPrompt): string {
  if (conditions.size === 0) return text;
  const lines = [...conditions].map(([toolName, condition]) => `- ${condition}, hand off to ${encodeBindingPill('tool', 'handoff', toolName)}.`);
  return `${text}${text ? '\n\n' : ''}Handoff conditions:\n${lines.join('\n')}`;
}

/** The agent without what FLUJO writes into the instructions by itself about each way, as its person knows it. */
export function withoutAddedConditions<Graph extends HandoffGraph>(graph: Graph): Graph {
  return { ...graph, nodes: graph.nodes.map((node) => {
    const { promptTemplate, ...properties } = node.data?.properties ?? {};
    if (typeof promptTemplate !== 'string') return node;
    const ways = promptHandoffsForNode(graph, node.id);
    const { text, conditions } = readPrompt(promptTemplate, ways);
    const isAdded = (toolName: string, words: string) => ways.some((way) => way.toolName === toolName && !isOwnCondition(words, way));
    const written = writePrompt({ text, conditions: new Map([...conditions].filter(([toolName, words]) => !isAdded(toolName, words))) });
    return { ...node, data: { ...node.data, properties: { ...properties, ...(written ? { promptTemplate: written } : {}) } } };
  }) };
}

/** Whether somebody said when the AI takes this way. What FLUJO puts there by itself says no more than the way does. */
export function isOwnCondition(condition: string | undefined, handoff: PromptHandoff): condition is string {
  return condition !== undefined && condition !== STEP_IS_COMPLETE && !condition.startsWith(GOES_ON) && condition !== fallbackPromptHandoffCondition(handoff);
}

function rewriteHandoffBindings(text: string, renameMap: Map<string, string>): string {
  const bindings = findBindings(text)
    .filter(isHandoffBinding)
    .sort((a, b) => b.index - a.index);
  let result = text;
  for (const binding of bindings) {
    const replacement = renameMap.get(binding.name);
    if (!replacement || replacement === binding.name) continue;
    result = `${result.slice(0, binding.index)}${encodeBindingPill('tool', 'handoff', replacement)}${result.slice(binding.index + binding.fullMatch.length)}`;
  }
  return result;
}

/**
 * Keep the generated handoff section synchronized after the ways of a step changed.
 * Existing conditions for unchanged targets survive; a one-for-one successor
 * replacement (a step put in between) also carries its condition over.
 */
export function reconcileHandoffPromptForTopologyChange(
  input: ReconcileHandoffPromptInput,
): string {
  const previous = promptHandoffsForNode(input.previous, input.nodeId);
  const next = promptHandoffsForNode(input.next, input.nodeId);
  const { text, conditions } = readPrompt(input.prompt);
  const previousById = new Map(previous.map((handoff) => [handoff.targetId, handoff]));
  const removed = previous.filter(({ targetId }) => next.every((handoff) => handoff.targetId !== targetId));
  const added = next.filter(({ targetId }) => !previousById.has(targetId));
  const [replaced] = removed.length === 1 && added.length === 1 ? removed : [];
  const formerOf = ({ targetId }: PromptHandoff) => previousById.get(targetId) ?? replaced;

  const base = rewriteHandoffBindings(text, new Map(next.flatMap((handoff) => {
    const former = formerOf(handoff);
    return former ? [[former.toolName, handoff.toolName] as const] : [];
  })));
  const namedInText = new Set(findBindings(base).filter(isHandoffBinding).map(({ name }) => name));
  const hasOtherWays = added.length > 0 || removed.length > 0;
  return writePrompt({
    text: base,
    conditions: new Map(next.flatMap((handoff) => {
      if (conditions.size === 0 && (!hasOtherWays || namedInText.has(handoff.toolName))) return [];
      const former = formerOf(handoff);
      const condition = former && conditions.get(former.toolName);
      const isUpToDate = condition !== undefined
        && (!former || condition !== `${GOES_ON}${former.targetLabel}`)
        && (former === replaced || condition !== fallbackPromptHandoffCondition(former));
      return [[handoff.toolName, isUpToDate ? condition : fallbackPromptHandoffCondition(handoff)] as const];
    })),
  });
}
