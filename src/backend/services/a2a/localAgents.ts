import packageJson from '../../../../package.json';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import { A2A_PROTOCOL_VERSION, type A2AAgentCard, type A2AAgentSkill } from '@/shared/types/a2a';
import type { Flow } from '@/shared/types/flow';
import { flowApiName } from '@/shared/types/flow/apiName';
import type { Model } from '@/shared/types/model';
import { modelApiName } from '@/shared/types/model/apiName';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { isDirectModelCallsEnabled } from '@/backend/services/workspace/modelAccess';
import { getStartNodeId } from '@/utils/shared/getStartNode';
import { synthesizeQuickChatFlow } from '@/utils/shared/quickChat';

/** What FLUJO's agents take: text, and the files a chat here takes. */
export const INPUT_MODES = [
  'text', 'text/plain', 'text/markdown', 'text/csv', 'application/json', 'application/pdf',
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'audio/mpeg', 'audio/wav',
];

function findByExactIdThenName<T extends { id: string }>(
  records: readonly T[],
  reference: string,
  names: (record: T) => readonly (string | undefined)[],
): T | undefined {
  const exact = records.find((record) => record.id === reference);
  if (exact) return exact;
  const normalized = reference.toLowerCase();
  return records.find((record) => names(record).some((name) => name?.toLowerCase() === normalized));
}

async function synthesizeFlowForModel(
  modelRef: string,
  conversationId: string,
): Promise<{ flow: Flow; modelName: string; modelId: string } | { error: string }> {
  const models = await modelService.loadModelsFor('outside-app');
  const matched = findByExactIdThenName(
    models,
    modelRef,
    (model) => [modelApiName(model), model.name],
  );
  if (!matched) return { error: `Model "${modelRef}" is not available to outside apps.` };
  const modelName = labelOf(matched);
  const synthesized = synthesizeQuickChatFlow(
    { conversationId, modelId: matched.id },
    {
      models: models.map((model) => materializeFallbackPolicy(model, models)),
      servers: [],
    },
    {
      flowId: `a2a-direct-${conversationId}`,
      flowName: `A2A direct · ${modelName}`,
    },
  );
  if (!synthesized.flow) return { error: synthesized.error ?? 'Could not build the direct model call.' };
  return { flow: synthesized.flow, modelName, modelId: matched.id };
}

const labelOf = (model: Model) => model.displayName?.trim() || model.name || model.id;

function modelSkill(model: Model): A2AAgentSkill {
  const label = labelOf(model);
  return {
    id: `model:${model.id}`,
    name: label,
    description: `Asks the model "${label}".`,
    tags: ['flujo', 'model', ...(model.provider ? [model.provider] : [])],
  };
}

/** The Agent Card of this FLUJO, or of one agent or model in it. */
export async function buildLocalAgentCard(
  originInput: string,
  options: { agentRef?: string } = {},
): Promise<A2AAgentCard> {
  const origin = originInput.replace(/\/+$/, '');
  const [flowsResult, directModelsAllowed] = await Promise.all([
    flowService.loadFlows(),
    isDirectModelCallsEnabled(),
  ]);
  const flows = (Array.isArray(flowsResult) ? flowsResult : []).filter((flow) => Boolean(getStartNodeId(flow)));
  const models = directModelsAllowed ? await modelService.loadModelsFor('outside-app') : [];

  const card = (own: Pick<A2AAgentCard, 'name' | 'description' | 'url' | 'skills'>): A2AAgentCard => ({
    protocolVersion: A2A_PROTOCOL_VERSION,
    preferredTransport: 'JSONRPC',
    version: packageJson.version,
    provider: { organization: 'FLUJO', url: origin },
    capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: false },
    supportedInterfaces: ['1.0', '0.3'].map((protocolVersion) => ({ url: own.url, protocolBinding: 'JSONRPC', protocolVersion })),
    defaultInputModes: INPUT_MODES,
    defaultOutputModes: ['text', 'text/plain', 'application/json'],
    ...own,
  });

  if (options.agentRef) {
    const wanted = options.agentRef.trim();
    const forcedModelRef = wanted.startsWith('model:') ? wanted.slice('model:'.length) : null;
    const matchedFlow = forcedModelRef === null
      ? findByExactIdThenName(flows, wanted, (flow) => [flowApiName(flow), `flow-${flowApiName(flow)}`])
      : undefined;
    if (matchedFlow) {
      return card({
        name: matchedFlow.name,
        description: `FLUJO agent "${matchedFlow.name}".`,
        url: `${origin}/v1/a2a?agent=${encodeURIComponent(matchedFlow.id)}`,
        skills: [{
          id: matchedFlow.id,
          name: matchedFlow.name,
          description: `Asks the agent "${matchedFlow.name}".`,
          tags: ['flujo', 'agent', 'flow'],
        }],
      });
    }
    const matchedModel = findByExactIdThenName(models, forcedModelRef ?? wanted.replace(/^model-/, ''), (model) => [modelApiName(model), model.name]);
    if (matchedModel) {
      const label = labelOf(matchedModel);
      return card({
        name: label,
        description: `The model "${label}" in FLUJO.`,
        url: `${origin}/v1/a2a?agent=${encodeURIComponent(`model:${matchedModel.id}`)}`,
        skills: [modelSkill(matchedModel)],
      });
    }
    throw new Error(`Unknown A2A agent or skill "${wanted}".`);
  }

  return card({
    name: 'FLUJO',
    description: 'The agents and models of one FLUJO.',
    url: `${origin}/v1/a2a`,
    skills: [
      ...flows.map((flow): A2AAgentSkill => (flow.id === DEFAULT_FLUJO_AGENT_ID
        ? { id: flow.id, name: flow.name, description: 'FLUJO\'s own general agent. It finds the tools it needs.', tags: ['flujo', 'agent', 'default'] }
        : { id: flow.id, name: flow.name, description: `The agent "${flow.name}".`, tags: ['flujo', 'agent', 'flow'] })),
      ...models.map(modelSkill),
    ],
  });
}

interface ResolvedA2ATarget {
  targetKey: string;
  title: string;
  flowId?: string;
  flowDefinition?: Flow;
}

export async function resolveTargetForTurn(
  requestedRef: string | undefined,
  conversationIdHint: string,
): Promise<ResolvedA2ATarget | { error: string }> {
  const flowsResult = await flowService.loadFlows();
  const flows = (Array.isArray(flowsResult) ? flowsResult : []).filter((flow) => Boolean(getStartNodeId(flow)));
  const wanted = requestedRef?.trim();

  if (wanted) {
    const forcedModel = wanted.startsWith('model:');
    const exactFlow = forcedModel ? undefined : flows.find((flow) => flow.id === wanted);
    if (exactFlow) {
      return {
        targetKey: `flow:${exactFlow.id}`,
        title: `A2A · ${exactFlow.name}`,
        flowId: exactFlow.id,
      };
    }

    const strippedModel = forcedModel
      ? wanted.slice('model:'.length)
      : wanted.startsWith('model-')
        ? wanted.slice('model-'.length)
        : null;
    if (strippedModel) {
      if (!(await isDirectModelCallsEnabled())) {
        return { error: 'Direct outside-app model calls are disabled in this workspace.' };
      }
      const built = await synthesizeFlowForModel(strippedModel, conversationIdHint);
      if ('error' in built) return built;
      return {
        targetKey: `model:${built.modelId}`,
        title: `A2A · ${built.modelName}`,
        flowDefinition: built.flow,
      };
    }

    const strippedFlow = wanted.startsWith('flow-') ? wanted.slice('flow-'.length) : wanted;
    const matched = findByExactIdThenName(flows, strippedFlow, (flow) => [flowApiName(flow)]);
    if (matched) {
      return {
        targetKey: `flow:${matched.id}`,
        title: `A2A · ${matched.name}`,
        flowId: matched.id,
      };
    }

    if (await isDirectModelCallsEnabled()) {
      const built = await synthesizeFlowForModel(wanted, conversationIdHint);
      if (!('error' in built)) {
        return {
          targetKey: `model:${built.modelId}`,
          title: `A2A · ${built.modelName}`,
          flowDefinition: built.flow,
        };
      }
    }
    return { error: `Unknown A2A agent or skill "${wanted}".` };
  }

  const defaultFlow = flows.find((flow) => flow.id === DEFAULT_FLUJO_AGENT_ID);
  if (!defaultFlow) {
    return { error: 'No default FLUJO agent is available. Select one of the skills from this Agent Card.' };
  }
  return {
    targetKey: `flow:${defaultFlow.id}`,
    title: `A2A · ${defaultFlow.name}`,
    flowId: defaultFlow.id,
  };
}
