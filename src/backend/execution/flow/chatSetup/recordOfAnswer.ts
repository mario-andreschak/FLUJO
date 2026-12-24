import { modelBilling } from '@/backend/services/model/allowance/projection';
import { modelService } from '@/backend/services/model';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import type { AnsweredBy } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { createLogger } from '@/utils/logger';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import type { SharedState } from '../types';
import { agentVersionOf, appsOfAgent, instructionsOfAgent, markOfInstructions, withoutAdditions } from './agentCopy';
import { agentOfChat } from './agentOfChat';
import { wordForMemoryAgent } from './memoryAgents';
import { goneAisOf, levelOf, memoryAgentOf, nameOf, nameOfAi, setupParts } from './setupOfChat';

const log = createLogger('backend/execution/flow/chatSetup/recordOfAnswer');

function aisOfAgent(agent: Flow | null, models: Model[]): AnsweredBy['ais'] {
  const ids = new Set<unknown>(agent?.nodes.map(({ data }) => data.properties?.boundModel));
  if (agent && goneAisOf(agent, models).length > 0) ids.add(standInModel(models, agent.allowedModels)?.id);
  const used = models.filter(({ id }) => ids.has(id));
  const members = new Set(used.flatMap(({ fallbackPolicy }) => fallbackPolicy?.modelIds ?? []));
  return models
    .filter(model => !model.fallbackPolicy && (used.includes(model) || members.has(model.id)))
    .map(model => ({ id: model.id, name: nameOfAi(model), billing: modelBilling(model) }));
}

/** Who and what gives the answer that starts now, for good. An agent with memory gets its place in the chat. */
async function recordOfAnswer(conversationId: string, chat: SharedState): Promise<AnsweredBy> {
  const [agent, models, folder] = await Promise.all([
    agentOfChat(chat), modelService.loadModels(), folderOfChat(conversationId),
  ]);
  const { answerer: chosen, gone, apps, options, instructions: said } = await setupParts(chat, models);
  const ais = aisOfAgent(agent, models);
  const answerer = gone && isQuickChatFlowId(chat.flowId) && ais[0] ? { ...ais[0], kind: 'ai' as const } : chosen;
  const memory = memoryAgentOf(chat);
  const ofAgent = answerer.kind === 'agent' || answerer.kind === 'memory' ? agent : null;
  const own = ofAgent ? appsOfAgent(ofAgent).filter(({ server }) => !apps.some(app => app.server === server)).map(({ server }) => ({ server })) : [];
  const version = ofAgent ? agentVersionOf(withoutAdditions(ofAgent, chat.chosen)) : undefined;
  const instructions = markOfInstructions(ofAgent ? [chat.personaInstructionContext?.instruction, ...instructionsOfAgent(ofAgent), memory && said] : [said]);
  return {
    kind: answerer.kind,
    id: memory ? wordForMemoryAgent(chat, memory) : answerer.id,
    name: memory ? '' : nameOf(answerer, chat),
    ...(version ? { version } : {}),
    ais,
    ...(instructions ? { instructions } : {}),
    apps: [...own, ...apps],
    ...(folder ? { folder: folder.path } : {}),
    level: levelOf(chat),
    ...(options ? { options } : {}),
  };
}

/** Without a record the answer comes all the same; the talk then shows the one before. */
export async function noteWhoAnswers(conversationId: string, chat: SharedState): Promise<void> {
  try {
    chat.answer = { by: await recordOfAnswer(conversationId, chat) };
  } catch (error) {
    delete chat.answer;
    log.warn('Could not write down who answers', { conversationId, error });
  }
}
