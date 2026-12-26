/**
 * Shared model-binding remapping used by package installation and dashboard
 * quick-change. Flow execution binds models by `properties.boundModel`; the
 * adjacent `modelName` is only a display cache and must move with the id.
 */

export interface FlowModelReplacementTarget {
  id: string;
  name: string;
}

export type FlowModelReplacementMap = Record<string, FlowModelReplacementTarget>;

interface ModelBoundNode {
  data?: {
    properties?: Record<string, unknown>;
  };
}

interface ModelBoundFlow {
  id?: string;
  name?: string;
  nodes?: ModelBoundNode[];
}

export interface RemapFlowModelBindingsResult<T> {
  flow: T;
  replacedNodeCount: number;
}

/** A step has its AI, and a fixed step can hold questions for one. */
function remapStepModels(properties: Record<string, unknown>, replacements: FlowModelReplacementMap): Record<string, unknown> {
  const { boundModel, modelName, entries } = properties;
  const replacement = typeof boundModel === 'string' ? replacements[boundModel] : undefined;
  if (replacement && (replacement.id !== boundModel || replacement.name !== modelName)) {
    return { ...properties, boundModel: replacement.id, modelName: replacement.name };
  }
  if (!Array.isArray(entries)) return properties;
  const next = (entries as Array<{ boundModel?: unknown } | null>).map((entry) => {
    const now = typeof entry?.boundModel === 'string' ? replacements[entry.boundModel] : undefined;
    return now && now.id !== entry?.boundModel ? { ...entry, boundModel: now.id } : entry;
  });
  return next.some((entry, index) => entry !== entries[index]) ? { ...properties, entries: next } : properties;
}

/**
 * Immutably replace every mapped model binding in a flow. Unmapped nodes and
 * their surrounding objects retain identity, making this safe for React state
 * as well as backend package preparation.
 */
export function remapFlowModelBindings<T extends ModelBoundFlow>(
  flow: T,
  replacements: FlowModelReplacementMap,
): RemapFlowModelBindingsResult<T> {
  let replacedNodeCount = 0;

  const nodes = (flow.nodes ?? []).map((node) => {
    const before = node.data?.properties;
    const properties = before && remapStepModels(before, replacements);
    if (properties === before) return node;
    replacedNodeCount += 1;
    return { ...node, data: { ...node.data, properties } };
  });

  if (replacedNodeCount === 0) return { flow, replacedNodeCount };
  return {
    flow: { ...flow, nodes } as T,
    replacedNodeCount,
  };
}

interface StandInCandidate {
  id: string;
  fallbackPolicy?: { modelIds: string[] };
  ownerCredentialBinding?: unknown;
  supportsTools?: boolean;
  outputModalities?: string[];
}

/** Whether a model can answer: a fallback policy whose models were all deleted cannot. */
export function canAnswer(model: StandInCandidate, models: readonly StandInCandidate[]): boolean {
  return !model.fallbackPolicy || models.some(({ id }) => model.fallbackPolicy!.modelIds.includes(id));
}

/** The AI that answers for one that was deleted: the first the agent may use, if possible one that writes text and uses tools. */
export function standInModel<M extends StandInCandidate>(models: readonly M[], allowed?: readonly string[]): M | undefined {
  const usable = models.filter((model) => !model.fallbackPolicy && !model.ownerCredentialBinding && (!allowed || allowed.includes(model.id)));
  return usable.find((model) => model.supportsTools !== false && (model.outputModalities?.every((kind) => kind === 'text') ?? true)) ?? usable[0];
}
