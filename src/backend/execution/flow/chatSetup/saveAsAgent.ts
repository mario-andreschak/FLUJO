import { randomUUID } from 'node:crypto';
import { flowService } from '@/backend/services/flow';
import type { SavedAgentAnswer } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { computeAutoLayout } from '@/shared/utils/flowLayout/autoLayout';
import { sanitizeFlowName } from '@/utils/shared/flowSpecCompiler';
import type { SharedState } from '../types';
import { agentOfChat } from './agentOfChat';
import { asNextAnswerFinds, memoryAgentOf } from './setupOfChat';
import { ChatSetupError } from './types';

/** An agent has no choice of its own per chat, so what was chosen here becomes what its steps do. */
function withOptions(agent: Flow, { modelOverrides }: Readonly<SharedState>): Flow {
  const { reasoningEffort, maxTokens } = modelOverrides ?? {};
  const chosen = { ...(reasoningEffort ? { reasoningEffort } : {}), ...(maxTokens ? { maxTokens } : {}) };
  return {
    ...agent,
    nodes: agent.nodes.map(node => node.type === 'process'
      ? { ...node, data: { ...node.data, properties: { ...node.data.properties, ...chosen } } }
      : node),
  };
}

/** Makes a saved agent of who answers next in a chat. The chat goes on as it is. */
export async function saveSetupAsAgent(chat: Readonly<SharedState>, name: string): Promise<SavedAgentAnswer['agent']> {
  const next = asNextAnswerFinds(chat);
  if (memoryAgentOf(next)) throw new ChatSetupError('An agent with memory is an agent already.', 409);
  const agent = await agentOfChat(next);
  if (!agent) throw new ChatSetupError('Nobody is chosen who answers in this chat.', 409, 'answerer_missing');
  const names = (await flowService.loadFlows()).map(flow => flow.name);
  const { nodes, ...rest } = withOptions(structuredClone(agent), next);
  const flow: Flow = {
    ...rest,
    id: randomUUID(),
    name: sanitizeFlowName(name, names),
    nodes: computeAutoLayout(nodes, rest.edges, { direction: 'TB' }),
    personaOwnership: undefined,
  };
  const saved = await flowService.saveFlow(flow);
  if (!saved.success) throw new ChatSetupError(saved.error ?? 'Could not save the agent.', 500);
  return { id: flow.id, name: flow.name };
}
