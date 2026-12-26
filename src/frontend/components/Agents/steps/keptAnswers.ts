import type { Flow, FlowNode } from '@/shared/types/flow';
import { DEFAULT_HUMAN_OUTPUT_VARIABLE } from '@/utils/shared/humanStep';
import type { PromptRef } from '@/utils/shared/promptRefs';
import { parseKvRef } from '@/utils/shared/resolveKvRefs';
import uniqBy from 'lodash/uniqBy';

const isName = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Some answers are kept with how they came about; what the others want is the answer. */
const valueOf = (name: unknown) => isName(name) ? `${name}.value` : undefined;

function keptBy({ data: { type, properties = {} } }: FlowNode): PromptRef[] {
  const fixed = Array.isArray(properties.entries) ? properties.entries as Array<{ kind?: unknown; captureVariable?: unknown }> : [];
  const variables = [
    properties.captureVariable,
    ...fixed.map(entry => entry?.kind === 'modelDecision' ? valueOf(entry.captureVariable) : entry?.captureVariable),
    ...type === 'human' ? [valueOf(properties.outputVariable ?? DEFAULT_HUMAN_OUTPUT_VARIABLE)] : [],
  ];
  const forGood = isName(properties.captureKv) && parseKvRef(properties.captureKv).key ? [properties.captureKv] : [];
  const files = [properties.captureResource, ...type === 'resource' && !properties.boundServer ? [properties.runName] : []];
  const as = (kind: PromptRef['kind'], names: unknown[]) => names.filter(isName).map(name => ({ kind, server: '', name }));
  return [...as('var', variables), ...as('runres', files), ...as('kv', forGood)];
}

/** What the other steps keep under a name, so that this one can use it. */
export function keptAnswers(agent: Pick<Flow, 'nodes'>, forStep: string): Array<{ step: FlowNode; ref: PromptRef }> {
  const all = agent.nodes.filter(({ id }) => id !== forStep).flatMap(step => keptBy(step).map(ref => ({ step, ref })));
  return uniqBy(all, ({ ref }) => `${ref.kind}:${ref.name}`);
}
