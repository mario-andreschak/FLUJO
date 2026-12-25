/**
 * Makes a saved agent of an AI (issue #496): the same one that answers in a chat with this AI, with its tools for
 * finding apps and its to-do list. Callers give ids and choices, never a graph or credentials.
 */
import { overridesOf, withOptions } from '@/backend/execution/flow/chatSetup/options';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import type { ChatSetup } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { computeAutoLayout } from '@/shared/utils/flowLayout/autoLayout';
import type { Flow } from '@/shared/types/flow';
import { sanitizeFlowName } from '@/utils/shared/flowSpecCompiler';
import type { QuickChatServerSelection } from '@/utils/shared/quickChat';
import { buildQuickChatFlow } from './quickChat';

const log = createLogger('backend/services/flow/modelAgent');

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CreateModelAgentRequest {
  creationId: string;
  modelId: string;
  name: string;
  servers?: QuickChatServerSelection[];
  systemPrompt?: string;
  options?: ChatSetup['options'];
}

export type CreateModelAgentResult =
  | { success: true; flowId: string; name: string; reused?: boolean }
  | { success: false; error: string; statusCode: number };

export async function createModelAgent(
  request: CreateModelAgentRequest,
): Promise<CreateModelAgentResult> {
  if (!UUID_PATTERN.test(request.creationId)) {
    return { success: false, error: 'A valid creationId is required.', statusCode: 400 };
  }
  if (!request.modelId || typeof request.modelId !== 'string') {
    return { success: false, error: 'A model is required.', statusCode: 400 };
  }
  if (!request.name || typeof request.name !== 'string') {
    return { success: false, error: 'An agent name is required.', statusCode: 400 };
  }

  // The client reuses one UUID while retrying. A completed first request is
  // therefore returned instead of creating a second flow after an uncertain
  // network failure. A UUID collision with a different model fails closed.
  const existing = await flowService.getFlow(request.creationId);
  if (existing) {
    const existingModel = existing.nodes.find((node) => node.type === 'process')
      ?.data.properties?.boundModel;
    if (existingModel !== request.modelId) {
      return { success: false, error: 'That creationId is already in use.', statusCode: 409 };
    }
    return {
      success: true,
      flowId: existing.id,
      name: existing.name,
      reused: true,
    };
  }

  const built = await buildQuickChatFlow({
    conversationId: request.creationId, modelId: request.modelId, servers: request.servers, systemPrompt: request.systemPrompt,
  }, { isDiscoveryOptional: true });
  if (!built.success) return { success: false, error: built.error, statusCode: built.statusCode };

  const [models, flows] = await Promise.all([modelService.loadModels(), flowService.loadFlows()]);
  const model = models.find(({ id }) => id === request.modelId);
  const { nodes, ...own } = withOptions(built.flow, model && overridesOf(request.options, model, models));
  const flow: Flow = {
    ...own,
    id: request.creationId,
    // Leaves room for the _2 of a name that is taken.
    name: sanitizeFlowName(request.name.slice(0, 150), flows.map(({ name }) => name)),
    nodes: computeAutoLayout(nodes, own.edges, { direction: 'TB' }),
    personaOwnership: undefined,
  };

  const saved = await flowService.saveFlow(flow);
  if (!saved.success) {
    log.warn('Model-agent persistence failed', {
      flowId: request.creationId,
      modelId: request.modelId,
    });
    return {
      success: false,
      error: saved.error ?? 'Could not save the agent.',
      statusCode: 500,
    };
  }

  log.info('Created model agent', {
    flowId: flow.id,
    modelId: request.modelId,
    serverCount: request.servers?.length ?? 0,
  });
  return { success: true, flowId: flow.id, name: flow.name };
}
