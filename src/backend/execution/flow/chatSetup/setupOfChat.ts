import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import { flowService } from '@/backend/services/flow/index';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { modelService } from '@/backend/services/model';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import { getQuickChatModelId, isQuickChatFlowId, quickChatFlowId, QUICK_CHAT_DISCOVERY_TOOLS } from '@/utils/shared/quickChat';
import type { SharedState } from '../types';
import { agentVersionOf, appsOfAgent, withoutAdditions } from './agentCopy';
import { agentOfChat } from './agentOfChat';
import { optionsOf } from './options';
import { SETUP_FIELDS, type SetupFields } from './types';

type Answerer = ChatSetup['answerer'];
type Missing = NonNullable<ChatSetup['missing']>;

/** A chat whose agent nobody chose yet. */
const NOBODY: Answerer = { kind: 'ai', id: '', name: '' };
export const MAIN_ROLE = 'primary';
export const nameOfAi = (model: Model): string => model.displayName || model.name;

export const memoryAgentOf = (chat: Readonly<SharedState>): string | undefined =>
  chat.personaAttribution?.personaId ?? chat.personaTargetId;

/** Puts these fields in place of the ones that said who answers. */
export function writeSetupFields(chat: SharedState, fields: SetupFields): void {
  const before = memoryAgentOf(chat);
  for (const field of SETUP_FIELDS) Reflect.deleteProperty(chat, field);
  Object.assign(chat, Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)));
  if (before === undefined || fields.personaTargetId !== before) {
    delete chat.personaAttribution;
    delete chat.personaInstructionContext;
    delete chat.personaArchived;
    delete chat.behaviorToolRegistry;
  } else if (chat.personaAttribution) {
    delete chat.personaTargetId;
  }
}

/** Whoever is gone keeps the name its last answer has. */
export const nameOf = ({ id, name }: Answerer, { answer }: Readonly<SharedState>): string =>
  name || (answer?.by.id === id ? answer.by.name : '');

/** The chat as the next answer will find it. */
export function asNextAnswerFinds(chat: Readonly<SharedState>): Readonly<SharedState> {
  if (!chat.nextSetup) return chat;
  const next = { ...chat };
  writeSetupFields(next, chat.nextSetup.fields);
  return next;
}

async function standardAnswerer(kind: Missing['kind'], models: Model[]): Promise<Answerer | undefined> {
  const agent = await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID);
  const canWork = agent?.nodes.some(({ data }) => models.some(({ id }) => id === data.properties?.boundModel));
  const ai = models.find(model => !model.fallbackPolicy);
  const asAgent: Answerer | undefined = canWork ? { kind: 'agent', id: agent!.id, name: agent!.name } : undefined;
  const asAi: Answerer | undefined = ai && { kind: 'ai', id: ai.id, name: nameOfAi(ai) };
  return kind === 'ai' ? asAi ?? asAgent : asAgent ?? asAi;
}

const isOnlyDiscovery = (tools: string[] | undefined): boolean =>
  tools?.length === QUICK_CHAT_DISCOVERY_TOOLS.length && QUICK_CHAT_DISCOVERY_TOOLS.every(tool => tools.includes(tool));

function setupWithAi(chat: Readonly<SharedState>, models: Model[]) {
  const id = getQuickChatModelId(chat.flowSnapshot) ?? '';
  const model = models.find(candidate => candidate.id === id);
  const start = chat.flowSnapshot?.nodes.find(({ type }) => type === 'start')?.data.properties?.promptTemplate;
  return {
    answerer: { kind: model?.fallbackPolicy ? 'choice' : 'ai', id, name: model ? nameOfAi(model) : '' } as Answerer,
    isGone: !model || model.fallbackPolicy?.modelIds.every(member => models.every(({ id }) => id !== member)) === true,
    instructions: typeof start === 'string' && start ? start : undefined,
    apps: chat.chosen?.apps ?? (chat.flowSnapshot ? appsOfAgent(chat.flowSnapshot).filter(({ tools }) => !isOnlyDiscovery(tools)) : []),
    options: optionsOf(chat.modelOverrides),
  };
}

async function setupWithAgent(chat: Readonly<SharedState>) {
  const { flowId, flowSnapshot, chosen } = chat;
  if (!flowId && !flowSnapshot) return { answerer: NOBODY, isGone: false, instructions: chosen?.instructions, apps: chosen?.apps ?? [], options: undefined };
  const agent = await agentOfChat(chat);
  const version = flowSnapshot && !chosen?.newest ? agentVersionOf(withoutAdditions(flowSnapshot, chosen)) : undefined;
  return {
    answerer: {
      kind: 'agent', id: flowId ?? '', name: agent?.name ?? '', ...(version ? { version } : {}),
    } as Answerer,
    isGone: !agent,
    instructions: chosen?.instructions,
    apps: chosen?.apps ?? [],
    options: optionsOf(undefined, chosen?.startAt),
  };
}

async function wasChangedSince({ kind, id, version }: Answerer): Promise<boolean> {
  const saved = kind === 'agent' && version ? await flowService.getFlow(id) : null;
  return saved !== null && agentVersionOf(saved) !== version;
}

async function setupWithMemory(chat: Readonly<SharedState>) {
  const id = memoryAgentOf(chat) ?? '';
  const persona = id ? await getPersona(id) : null;
  const startAt = chat.personaBehaviorSlotKey === MAIN_ROLE ? undefined : chat.personaBehaviorSlotKey;
  return {
    answerer: { kind: 'memory', id, name: persona?.name ?? '' } as Answerer,
    isGone: !persona,
    instructions: undefined,
    apps: [] as ChatSetup['apps'],
    options: optionsOf(undefined, startAt),
  };
}

export function setupParts(chat: Readonly<SharedState>, models: Model[]) {
  if (memoryAgentOf(chat) || chat.personaArchived) return setupWithMemory(chat);
  return isQuickChatFlowId(chat.flowId) ? setupWithAi(chat, models) : setupWithAgent(chat);
}

export const levelOf = ({ requireApproval, chosen }: Pick<SharedState, 'requireApproval' | 'chosen'>): ChatSetup['level'] =>
  requireApproval ? chosen?.level ?? 'ask' : 'never';

/** Who and what gives the next answer of a chat. */
export async function setupOfChat(conversationId: string, chat: Readonly<SharedState>): Promise<ChatSetup> {
  const next = asNextAnswerFinds(chat);
  const nextFolder = chat.nextSetup?.folder;
  const models = await modelService.loadModels();
  const [{ answerer, isGone, instructions, apps, options }, folder] = await Promise.all([
    setupParts(next, models),
    nextFolder === undefined ? folderOfChat(conversationId) : nextFolder ?? undefined,
  ]);
  const name = nameOf(answerer, chat);
  const kind = answerer.kind === 'choice' ? 'ai' : answerer.kind;
  const [instead, newerVersion] = await Promise.all([isGone ? standardAnswerer(kind, models) : undefined, wasChangedSince(answerer)]);
  return {
    answerer: { ...answerer, name },
    ...(instructions ? { instructions } : {}),
    apps,
    ...(folder ? { folder } : {}),
    level: levelOf(next),
    ...(options ? { options } : {}),
    ...(newerVersion ? { newerVersion } : {}),
    ...(isGone ? { missing: { kind, name, ...(instead ? { instead } : {}) } } : {}),
  };
}

/** The same for a copy of the chat. */
export function setupForCopy(chat: Readonly<SharedState>, conversationId: string): SetupFields & Pick<SharedState, 'memoryAgents'> {
  const next = asNextAnswerFinds(chat);
  const { memoryAgents, ...fields } = structuredClone(Object.fromEntries([...SETUP_FIELDS, 'memoryAgents' as const]
    .flatMap(field => next[field] === undefined ? [] : [[field, next[field]]]))) as SetupFields & Pick<SharedState, 'memoryAgents'>;
  const copy = { ...fields, ...(memoryAgents ? { memoryAgents } : {}) };
  if (!isQuickChatFlowId(fields.flowId)) return copy;
  const flowId = quickChatFlowId(conversationId);
  return { ...copy, flowId, ...(fields.flowSnapshot ? { flowSnapshot: { ...fields.flowSnapshot, id: flowId } } : {}) };
}

/** Whether an AI answers this chat alone and is not connected any more. */
export const isAiGone = async (chat: Readonly<SharedState>): Promise<boolean> =>
  isQuickChatFlowId(chat.flowId) && setupWithAi(chat, await modelService.loadModels()).isGone;
