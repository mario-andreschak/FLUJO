import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import { AgentNotReadableError, withoutUnreadable } from '@/backend/services/flow/agentNotReadable';
import { flowService } from '@/backend/services/flow/index';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { demandOfComputer } from '@/backend/services/approvals/permissions';
import { modelService } from '@/backend/services/model';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import { readTrashItems } from '@/backend/services/trash';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { canAnswer, standInModel } from '@/utils/shared/flowModelReplacement';
import { getQuickChatModelId, isQuickChatFlowId, quickChatFlowId, QUICK_CHAT_DISCOVERY_TOOLS } from '@/utils/shared/quickChat';
import { approvalLevelOf } from '../approvalSetting';
import type { SharedState } from '../types';
import { agentVersionOf, appsOfAgent, withoutAdditions } from './agentCopy';
import { agentOfChat } from './agentOfChat';
import { NOBODY, nameOfAi, usualAnswerer, type Answerer } from './newChat';
import { optionsOf } from './options';
import { partToTry } from './partToTry';
import { setupOfRoom } from './setupOfRoom';
import { SETUP_FIELDS, type SetupFields } from './types';

type Missing = NonNullable<ChatSetup['missing']>;
/** Who answers in a chat can be read without its messages. */
export type SavedChat = Readonly<Omit<SharedState, 'messages'>>;

export const MAIN_ROLE = 'primary';

export const memoryAgentOf = (chat: SavedChat): string | undefined =>
  chat.personaAttribution?.personaId ?? chat.personaTargetId;

/** Nobody was chosen for this chat, for example because no AI was connected when it was brought in. */
export const hasNobody = (chat: SavedChat): boolean => !chat.flowId && !chat.flowSnapshot && memoryAgentOf(chat) === undefined && !chat.personaArchived && !chat.meetingRoom;

/** Puts these fields in place of the ones that said who answers. */
export function writeSetupFields(chat: Omit<SharedState, 'messages'>, fields: SetupFields): void {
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

/** What says who answers now, to put it in place again somewhere or some time else. */
export function setupFieldsOf(chat: SavedChat): SetupFields {
  const fields = Object.fromEntries(SETUP_FIELDS.flatMap(field => chat[field] === undefined ? [] : [[field, chat[field]]])) as SetupFields;
  const memory = memoryAgentOf(chat);
  if (memory === undefined) return fields;
  const { flowSnapshot: _ofItsLastTask, ...rest } = fields;
  return { ...rest, flowId: '', personaTargetId: memory };
}

/** Whoever is gone keeps the name of the last answer, when it gave that one. */
export const nameOf = ({ id, name }: Answerer, { answer }: SavedChat): string =>
  name || (answer?.by.id === id ? answer.by.name : '');

async function nameInTrash(kind: 'model' | 'flow', id: string): Promise<string> {
  const [latest] = await readTrashItems({ kind, itemId: id });
  return latest?.label ?? '';
}

/** The chat has no version of its agent for itself: every answer takes the newest one. */
export const followsSavedAgent = (chat: Readonly<SharedState>): boolean => Boolean(chat.flowId) && !isQuickChatFlowId(chat.flowId)
  && memoryAgentOf(chat) === undefined && (!chat.flowSnapshot || chat.chosen?.newest === 'always');

/** The chat as the next answer will find it. */
export function asNextAnswerFinds<Chat extends SavedChat>(chat: Chat): Chat {
  if (!chat.nextSetup) return chat;
  const next = { ...chat };
  writeSetupFields(next, chat.nextSetup.fields);
  return next;
}

/** Who answers where nobody was chosen, or whoever was is gone. */
export async function standardAnswerer(kind: Missing['kind'], models: Model[]): Promise<Answerer | undefined> {
  const agent = await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID).catch(withoutUnreadable);
  const canWork = agent?.nodes.some(({ data }) => models.some(({ id }) => id === data.properties?.boundModel));
  const ai = standInModel(models);
  const asAgent: Answerer | undefined = canWork ? { kind: 'agent', id: agent!.id, name: agent!.name } : undefined;
  const asAi: Answerer | undefined = ai && { kind: 'ai', id: ai.id, name: nameOfAi(ai) };
  return kind === 'ai' ? asAi ?? asAgent : asAgent ?? asAi;
}

/** An AI is gone when it is not connected any more, and a choice of AIs when none of them is. */
const isGone = (id: string, models: Model[]): boolean => !models.some(model => model.id === id && canAnswer(model, models));

/** The AIs that the steps of an agent need and that are gone. Another AI stands in for them. */
export const goneAisOf = (agent: Flow, models: Model[]): string[] => agent.nodes.flatMap(({ type, data }) => {
  const ai: unknown = data.properties?.boundModel;
  return type === 'process' && typeof ai === 'string' && ai && isGone(ai, models) ? [ai] : [];
});

/** The saved agent, when the copy of this chat cannot work any more because an AI is gone and the saved one can. */
export async function savedAgentInstead(chat: SavedChat): Promise<Flow | undefined> {
  if (!chat.flowSnapshot || isQuickChatFlowId(chat.flowId) || memoryAgentOf(chat)) return undefined;
  const models = await modelService.loadModels();
  if (goneAisOf(chat.flowSnapshot, models).length === 0) return undefined;
  const saved = await flowService.getFlow(chat.flowId).catch(withoutUnreadable);
  return saved && goneAisOf(saved, models).length === 0 ? saved : undefined;
}

const isOnlyDiscovery = (tools: string[] | undefined): boolean =>
  tools?.length === QUICK_CHAT_DISCOVERY_TOOLS.length && QUICK_CHAT_DISCOVERY_TOOLS.every(tool => tools.includes(tool));

function setupWithAi(chat: SavedChat, models: Model[]) {
  const id = getQuickChatModelId(chat.flowSnapshot) ?? '';
  const model = models.find(candidate => candidate.id === id);
  const start = chat.flowSnapshot?.nodes.find(({ type }) => type === 'start')?.data.properties?.promptTemplate;
  return {
    answerer: { kind: model?.fallbackPolicy ? 'choice' : 'ai', id, name: model ? nameOfAi(model) : '' } as Answerer,
    gone: isGone(id, models) ? { kind: 'ai' as const } : undefined,
    instructions: typeof start === 'string' && start ? start : undefined,
    apps: chat.chosen?.apps ?? (chat.flowSnapshot ? appsOfAgent(chat.flowSnapshot).filter(({ tools }) => !isOnlyDiscovery(tools)) : []),
    options: optionsOf(chat.modelOverrides),
  };
}

async function setupWithAgent(chat: SavedChat, models: Model[]) {
  const { flowId, flowSnapshot, chosen, answer } = chat;
  if (hasNobody(chat)) return { answerer: await usualAnswerer() ?? NOBODY, gone: undefined, instructions: chosen?.instructions, apps: chosen?.apps ?? [], options: undefined };
  const instead = await savedAgentInstead(chat);
  let isUnread = false;
  const agent = instead ?? await agentOfChat(chat).catch((error) => {
    isUnread = error instanceof AgentNotReadableError;
    return withoutUnreadable(error);
  });
  const [goneAi] = agent ? goneAisOf(agent, models) : [];
  const version = flowSnapshot && !instead && !chosen?.newest ? agentVersionOf(withoutAdditions(flowSnapshot, chosen)) : undefined;
  return {
    answerer: {
      kind: 'agent', id: flowId ?? '', name: agent?.name ?? '', ...(version ? { version } : {}),
    } as Answerer,
    gone: isUnread ? undefined : !agent ? { kind: 'agent' as const }
      : goneAi ? { kind: 'ai' as const, name: answer?.by.ais.find(({ id }) => id === goneAi)?.name ?? await nameInTrash('model', goneAi) } : undefined,
    instructions: chosen?.instructions,
    apps: chosen?.apps ?? [],
    options: optionsOf(undefined, chosen),
  };
}

/** Whether the agent was changed since: the chat goes on with the version it has, or takes the newest one next. */
async function newsOfAgent({ kind, id, version }: Answerer, { answer, chosen }: SavedChat): Promise<Pick<ChatSetup, 'newerVersion' | 'newestNext'>> {
  const known = version ?? (answer?.by.id === id ? answer.by.version : undefined);
  const saved = kind === 'agent' && known ? await flowService.getFlow(id).catch(withoutUnreadable) : null;
  const part = saved && partToTry(saved, chosen);
  if (!part || agentVersionOf(part) === known) return {};
  return version ? { newerVersion: true } : { newestNext: true };
}

async function setupWithMemory(chat: SavedChat) {
  const id = memoryAgentOf(chat) ?? '';
  const persona = id ? await getPersona(id) : null;
  const startAt = chat.personaBehaviorSlotKey === MAIN_ROLE ? undefined : chat.personaBehaviorSlotKey;
  return {
    answerer: { kind: 'memory', id, name: persona?.name ?? '' } as Answerer,
    gone: persona ? undefined : { kind: 'memory' as const },
    instructions: chat.chosen?.instructions,
    apps: [] as ChatSetup['apps'],
    options: optionsOf(undefined, { startAt }),
  };
}

export function setupParts(chat: SavedChat, models: Model[]) {
  if (memoryAgentOf(chat) || chat.personaArchived) return setupWithMemory(chat);
  return isQuickChatFlowId(chat.flowId) ? setupWithAi(chat, models) : setupWithAgent(chat, models);
}

/** Who and what gives the next answer of a chat. */
export async function setupOfChat(conversationId: string, chat: SavedChat): Promise<ChatSetup> {
  if (chat.meetingRoom) return setupOfRoom(conversationId, chat);
  const next = asNextAnswerFinds(chat);
  const models = await modelService.loadModels();
  const [{ answerer, gone, instructions, apps, options }, folder] = await Promise.all([
    setupParts(next, models),
    folderOfChat(conversationId, chat.nextSetup?.folder),
  ]);
  const name = nameOf(answerer, chat)
    || (gone && gone.kind !== 'memory' ? await nameInTrash(gone.kind === 'ai' ? 'model' : 'flow', answerer.id) : '');
  const [instead, news, demand] = await Promise.all([gone && standardAnswerer(gone.kind, models), newsOfAgent(answerer, next), demandOfComputer()]);
  return {
    answerer: { ...answerer, name },
    ...(instructions ? { instructions } : {}),
    apps,
    ...(folder ? { folder } : {}),
    level: approvalLevelOf(next),
    ...demand,
    ...(options ? { options } : {}),
    ...(chat.isTry ? { isTry: true } : {}),
    ...news,
    ...(gone ? { missing: { name, ...gone, ...(instead ? { instead } : {}) } } : {}),
  };
}

/** The same for a copy of the chat. */
export function setupForCopy(chat: SavedChat, conversationId: string): SetupFields & Pick<SharedState, 'memoryAgents'> {
  const fields = structuredClone(setupFieldsOf(asNextAnswerFinds(chat)));
  const copy = { ...fields, ...(chat.memoryAgents ? { memoryAgents: [...chat.memoryAgents] } : {}) };
  if (!isQuickChatFlowId(fields.flowId)) return copy;
  const flowId = quickChatFlowId(conversationId);
  return { ...copy, flowId, ...(fields.flowSnapshot ? { flowSnapshot: { ...fields.flowSnapshot, id: flowId } } : {}) };
}
