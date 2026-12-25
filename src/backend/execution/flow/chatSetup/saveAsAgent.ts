import { randomUUID } from 'node:crypto';
import { flowService } from '@/backend/services/flow';
import type { SavedAgentAnswer } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { computeAutoLayout } from '@/shared/utils/flowLayout/autoLayout';
import { controlEdge, sanitizeFlowName } from '@/utils/shared/flowSpecCompiler';
import type { SharedState } from '../types';
import { withOwnAdditions } from './agentCopy';
import { agentOfChat } from './agentOfChat';
import { withOptions } from './options';
import { asNextAnswerFinds, memoryAgentOf } from './setupOfChat';
import { ChatSetupError } from './types';

/** An agent starts where its Start leads to. The steps before that one stay in it, for whoever wants them back. */
function startingAt(agent: Flow, stepId: string | undefined): Flow {
  const step = agent.nodes.find(({ id }) => id === stepId);
  const start = agent.nodes.find(({ type }) => type === 'start');
  if (!step || !start || step === start) return agent;
  return { ...agent, edges: [...agent.edges.filter(({ source }) => source !== start.id), controlEdge(start, step)] };
}

/** Makes a saved agent of who answers next in a chat. The chat goes on as it is. Asked again with the same id it is one agent. */
export async function saveSetupAsAgent(chat: Readonly<SharedState>, name: string, id: string = randomUUID()): Promise<SavedAgentAnswer['agent']> {
  const made = await flowService.getFlow(id);
  if (made) return { id, name: made.name };
  const next = asNextAnswerFinds(chat);
  if (memoryAgentOf(next)) throw new ChatSetupError('An agent with memory is an agent already.', 409);
  const agent = await agentOfChat(next);
  if (!agent) throw new ChatSetupError('Nobody is chosen who answers in this chat.', 409, 'answerer_missing');
  const names = (await flowService.loadFlows()).map(flow => flow.name);
  const own = startingAt(withOwnAdditions(structuredClone(agent)), next.chosen?.startAt);
  const { nodes, ...rest } = withOptions(own, next.modelOverrides);
  const flow: Flow = {
    ...rest,
    id,
    name: sanitizeFlowName(name, names),
    nodes: computeAutoLayout(nodes, rest.edges, { direction: 'TB' }),
    personaOwnership: undefined,
  };
  const saved = await flowService.saveFlow(flow);
  if (!saved.success) throw new ChatSetupError(saved.error ?? 'Could not save the agent.', 500);
  return { id, name: flow.name };
}
