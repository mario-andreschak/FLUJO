import { modelBilling } from '@/backend/services/model/allowance/projection';
import { answeringModel } from '@/backend/services/model/catalogAdmission';
import { modelService } from '@/backend/services/model';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import type { AnsweredBy } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { createLogger } from '@/utils/logger';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import { approvalLevelOf } from '../approvalSetting';
import type { SharedState } from '../types';
import { agentVersionOf, appsOfAgent, instructionsOfAgent, markOfInstructions, withoutAdditions } from './agentCopy';
import { agentOfChat } from './agentOfChat';
import { wordForMemoryAgent } from './memoryAgents';
import { nameOfAi } from './newChat';
import { memoryAgentOf, nameOf, setupParts } from './setupOfChat';
import { tellSetup } from './tellSetup';

const log = createLogger('backend/execution/flow/chatSetup/recordOfAnswer');

async function aisOfAgent(agent: Flow | null, models: Model[]): Promise<AnsweredBy['ais']> {
  const run = { startedAt: Date.now(), allowedModels: agent?.allowedModels };
  const chosen = new Set((agent?.nodes ?? []).flatMap(({ data }): string[] => typeof data.properties?.boundModel === 'string' ? [data.properties.boundModel] : []));
  const answering = await Promise.all([...chosen].map(id => answeringModel(id, models, run)));
  const used = new Set(answering.flatMap(model => model ? [model.id, ...(model.fallbackPolicy?.modelIds ?? [])] : []));
  return models
    .filter(model => !model.fallbackPolicy && used.has(model.id))
    .map(model => ({ id: model.id, name: nameOfAi(model), billing: modelBilling(model) }));
}

const SPEAKING = new Set<Flow['nodes'][number]['type']>(['process', 'subflow', 'human']);

function namesOfSteps({ nodes }: Flow): AnsweredBy['steps'] {
  const speaking = nodes.filter(({ type, data }) => SPEAKING.has(type ?? data.type) && data.label);
  return speaking.length > 1 ? Object.fromEntries(speaking.map(({ id, data }) => [id, data.label])) : undefined;
}

/** Who and what gives the answer that starts now, for good. An agent with memory gets its place in the chat. */
async function recordOfAnswer(conversationId: string, chat: SharedState): Promise<AnsweredBy> {
  const [agent, models, folder] = await Promise.all([
    agentOfChat(chat), modelService.loadModels(), folderOfChat(conversationId),
  ]);
  const { answerer: chosen, gone, apps, options, instructions: said } = await setupParts(chat, models);
  const ais = await aisOfAgent(agent, models);
  const answerer = gone && isQuickChatFlowId(chat.flowId) && ais[0] ? { ...ais[0], kind: 'ai' as const } : chosen;
  const memory = memoryAgentOf(chat);
  const ofAgent = answerer.kind === 'agent' || answerer.kind === 'memory' ? agent : null;
  const own = ofAgent ? appsOfAgent(ofAgent).filter(({ server }) => !apps.some(app => app.server === server)).map(({ server }) => ({ server })) : [];
  const version = ofAgent ? agentVersionOf(withoutAdditions(ofAgent, chat.chosen)) : undefined;
  const steps = agent && answerer.kind === 'agent' ? namesOfSteps(agent) : undefined;
  const instructions = markOfInstructions(ofAgent ? [chat.personaInstructionContext?.instruction, ...instructionsOfAgent(ofAgent), memory && said] : [said]);
  return {
    kind: answerer.kind,
    id: memory ? wordForMemoryAgent(chat, memory) : answerer.id,
    name: memory ? '' : nameOf(answerer, chat),
    ...(version ? { version } : {}),
    ...(steps ? { steps } : {}),
    ais,
    ...(instructions ? { instructions } : {}),
    apps: [...own, ...apps],
    ...(folder ? { folder: folder.path } : {}),
    level: approvalLevelOf(chat),
    ...(options ? { options } : {}),
  };
}

/** Without a record the answer comes all the same; the talk then shows the one before. */
export async function noteWhoAnswers(conversationId: string, chat: SharedState): Promise<void> {
  const before = chat.answer?.by.version;
  try {
    chat.answer = { by: await recordOfAnswer(conversationId, chat) };
    if (before && before !== chat.answer.by.version) await tellSetup(conversationId, chat);
  } catch (error) {
    delete chat.answer;
    log.warn('Could not write down who answers', { conversationId, error });
  }
}
