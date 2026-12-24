import { getPersona, getPersonaDeletionTombstone } from '@/backend/services/enduringAgents';
import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import { flowService } from '@/backend/services/flow';
import { buildQuickChatFlow } from '@/backend/services/flow/quickChat';
import { modelService } from '@/backend/services/model';
import { assertAgentsCanWorkIn } from '@/backend/services/projects/projectAccess';
import { isProjectCheckout } from '@/backend/services/projects/projectGit';
import { bindChatProject, getChatProject, loadWorkspaceProjectRoots } from '@/backend/services/projects/projectStore';
import { isQuickChatEnabled, QUICK_CHAT_DISABLED_MESSAGE } from '@/backend/services/workspace/modelAccess';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { getQuickChatModelId, QUICK_CHAT_DISCOVERY_TOOLS } from '@/utils/shared/quickChat';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { createLogger } from '@/utils/logger';
import { ChatRequestError } from './chatRequestError';
import { saveConversationFile } from './conversationFiles';
import { warmConversationSequence } from './conversationLog';
import { persistConversationSummary } from './conversationSummaryStore';
import { executionEventBus } from './engine/ExecutionEventBus';
import { loadConversationStateReadOnly } from './loadConversationState';
import { chatFolderOf } from './summarizeConversation';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/chatSetup');

type AnsweredBy = Pick<SharedState, 'flowId' | 'flowSnapshot' | 'personaTargetId' | 'personaBehaviorSlotKey'>;

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

export function isChatSetup(value: unknown): value is ChatSetup {
  const setup = value as ChatSetup | null;
  return typeof setup === 'object' && setup !== null
    && isText(setup.answerer?.id) && ['ai', 'agent', 'memory', 'choice'].includes(setup.answerer.kind)
    && ['ask', 'matters', 'never'].includes(setup.level)
    && (setup.instructions === undefined || typeof setup.instructions === 'string')
    && (setup.folder === undefined || isText(setup.folder?.path))
    && Array.isArray(setup.apps) && setup.apps.every(app => isText(app?.server)
      && (app.tools === undefined || (Array.isArray(app.tools) && app.tools.every(isText))));
}

async function answeredBy(chat: string, { answerer, instructions, apps }: ChatSetup): Promise<AnsweredBy> {
  if (answerer.kind === 'memory') {
    const persona = await getPersonaDeletionTombstone(answerer.id) ? undefined : await getPersona(answerer.id);
    if (!persona || persona.provisioningState === 'pending' || ['disabled', 'error'].includes(persona.lifecycleState)) {
      throw new ChatRequestError(400, 'This agent with memory cannot answer now. Choose somebody else for this chat.');
    }
    return { flowId: '', personaTargetId: answerer.id, personaBehaviorSlotKey: 'primary' };
  }
  if (answerer.kind === 'agent') {
    if (!await flowService.getFlow(answerer.id)) {
      throw new ChatRequestError(400, 'This agent does not exist any more. Choose another one for this chat.');
    }
    return { flowId: answerer.id };
  }
  if (!await isQuickChatEnabled()) throw new ChatRequestError(403, QUICK_CHAT_DISABLED_MESSAGE);
  const built = await buildQuickChatFlow({
    conversationId: chat,
    modelId: answerer.id,
    servers: apps.map(({ server, tools }) => ({ name: server, ...(tools ? { enabledTools: tools } : {}) })),
    ...(instructions ? { systemPrompt: instructions } : {}),
  });
  if (!built.success) throw new ChatRequestError(built.statusCode, built.error);
  return { flowId: built.flow.id, flowSnapshot: built.flow };
}

async function projectOf(folder: string): Promise<string> {
  await assertAgentsCanWorkIn(folder);
  for (const project of await loadWorkspaceProjectRoots()) {
    if (await isProjectCheckout(project, folder)) return project;
  }
  throw new ChatRequestError(400, 'This folder does not belong to a project of FLUJO any more. Choose another one for this chat.');
}

/** Makes the chat its first message belongs to. */
export async function createChat(chat: string, setup: ChatSetup, firstText: string): Promise<SharedState> {
  const answered = await answeredBy(chat, setup);
  const project = setup.folder && await projectOf(setup.folder.path);
  const now = Date.now();
  const firstWordsTitle = buildConversationTitle(firstText);
  const state: SharedState = {
    conversationId: chat,
    title: firstWordsTitle,
    firstWordsTitle,
    ...answered,
    trackingInfo: { executionId: `exec-${chat}-${now}`, startTime: now, nodeExecutionTracker: [] },
    messages: [],
    createdAt: now,
    updatedAt: now,
    source: 'chat',
    ...(setup.level === 'never' ? {} : { requireApproval: true }),
  };
  if (project) await bindChatProject(chat, project, setup.folder!.path);
  await saveNewChat(chat, state);
  return state;
}

async function saveNewChat(chat: string, state: SharedState): Promise<void> {
  await saveConversationFile(chat, state);
  await persistConversationSummary(chat, state);
}

/**
 * Makes a chat beside the one of an agent with memory. Work that the agent hands out belongs there: it gets the AI and
 * the apps of the agent, and none of its memories.
 */
export async function createChatBeside(of: SharedState, chat: string, title: string): Promise<void> {
  const now = Date.now();
  const parent = of.conversationId!;
  const { revision: { flowSnapshot } } = await resolveEffectiveBehaviorRevision(
    of.personaAttribution?.personaId ?? of.personaTargetId!, of.personaBehaviorSlotKey ?? 'primary');
  await saveNewChat(chat, {
    conversationId: chat,
    title,
    flowId: flowSnapshot.id,
    flowSnapshot,
    trackingInfo: { executionId: `exec-${chat}-${now}`, startTime: now, nodeExecutionTracker: [] },
    messages: [],
    createdAt: now,
    updatedAt: now,
    source: 'subflow',
    parentRunId: parent,
    parentConversationId: parent,
    rootConversationId: of.rootConversationId ?? parent,
    ...(of.requireApproval ? { requireApproval: of.requireApproval } : {}),
  });
}

function appsOf(flow: Flow): ChatSetup['apps'] {
  return flow.nodes.flatMap(({ type, data }) => {
    const { boundServer, enabledTools } = data?.properties ?? {};
    if (type !== 'mcp' || !isText(boundServer)) return [];
    const tools = Array.isArray(enabledTools)
      ? enabledTools.filter(isText).filter(tool => !(QUICK_CHAT_DISCOVERY_TOOLS as readonly string[]).includes(tool)) : undefined;
    return tools?.length === 0 ? [] : [{ server: boundServer, ...(tools ? { tools } : {}) }];
  });
}

async function answererOf(state: Omit<SharedState, 'messages'>): Promise<Pick<ChatSetup, 'answerer' | 'instructions' | 'apps'>> {
  const persona = state.personaAttribution?.personaId ?? state.personaTargetId;
  if (persona) {
    return { answerer: { kind: 'memory', id: persona, name: (await getPersona(persona))?.name ?? '' }, apps: [] };
  }
  const modelId = getQuickChatModelId(state.flowSnapshot);
  if (state.flowSnapshot && modelId) {
    const model = (await modelService.loadModels()).find(({ id }) => id === modelId);
    const instructions = state.flowSnapshot.nodes.find(({ type }) => type === 'start')?.data?.properties?.promptTemplate;
    return {
      answerer: { kind: model?.fallbackPolicy ? 'choice' : 'ai', id: modelId, name: model?.displayName ?? model?.name ?? '' },
      ...(isText(instructions) ? { instructions } : {}),
      apps: appsOf(state.flowSnapshot),
    };
  }
  const flow = await flowService.getFlow(state.flowId);
  return { answerer: { kind: 'agent', id: state.flowId, name: flow?.name ?? state.statisticsFlowName ?? '' }, apps: [] };
}

/** How a chat is set up, read from what its next answer is made with. */
export async function setupOf(chat: string, state: Omit<SharedState, 'messages'>): Promise<ChatSetup> {
  const [answered, binding] = await Promise.all([answererOf(state), getChatProject(chat)]);
  return {
    ...answered,
    ...(binding ? { folder: chatFolderOf(binding) } : {}),
    level: state.requireApproval ? 'ask' : 'never',
  };
}

/** The setup of a chat changed, and that is saved. Windows that show the chat hear of it, or see it when they open it again. */
export async function tellSetup(chat: string): Promise<void> {
  try {
    const state = await loadConversationStateReadOnly(chat);
    await warmConversationSequence(chat);
    if (state) executionEventBus.change(chat, { type: 'setup', setup: await setupOf(chat, state) });
  } catch (error) {
    log.warn(`The windows that show chat ${chat} did not hear how it is set up now.`, error);
  }
}
