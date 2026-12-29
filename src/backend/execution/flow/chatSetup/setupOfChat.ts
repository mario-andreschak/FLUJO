import { AgentNotReadableError, withoutUnreadable } from '@/backend/services/flow/agentNotReadable';
import { flowService } from '@/backend/services/flow/index';
import { nameOfAgent } from '@/backend/services/flow/listedAgents';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { demandOfComputer } from '@/backend/services/approvals/permissions';
import { modelService } from '@/backend/services/model';
import { AisNotReadableError } from '@/backend/services/model/storedModels';
import { answeringModel } from '@/backend/services/model/catalogAdmission';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import { goneIfNotHere, goneThing } from '@/backend/services/missing/goneThings';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MissingInChat } from '@/shared/types/gone';
import type { Model } from '@/shared/types/model';
import { canAnswer } from '@/utils/shared/flowModelReplacement';
import { getQuickChatModelId, isQuickChatFlowId, quickChatFlowId, QUICK_CHAT_DISCOVERY_TOOLS } from '@/utils/shared/quickChat';
import { approvalLevelOf, savedLevel } from '../approvalSetting';
import type { SharedState } from '../types';
import { agentVersionOf, appsOfAgent, withoutAdditions } from './agentCopy';
import { agentOfChat } from './agentOfChat';
import { NOBODY, nameOfAi, usualAnswerer, type Answerer } from './newChat';
import { optionsOf } from './options';
import { partToTry } from './partToTry';
import { levelOfRoom, setupOfRoom } from './setupOfRoom';
import { SETUP_FIELDS, type SetupFields } from './types';

/** Who answers in a chat can be read without its messages. */
export type SavedChat = Readonly<Omit<SharedState, 'messages'>>;

/** What the next answer needs besides whoever gives it. */
interface Needs { ais: string[]; apps: string[]; allowedAis?: readonly string[] }
const NOTHING: Needs = { ais: [], apps: [] };
export const MAIN_ROLE = 'primary';

export const memoryAgentOf = (chat: SavedChat): string | undefined =>
  chat.personaAttribution?.personaId ?? chat.personaTargetId;

/** Nobody was chosen for this chat, for example because no AI was connected when it was brought in. */
export const hasNobody = (chat: SavedChat): boolean =>
  (!chat.flowId || isQuickChatFlowId(chat.flowId))
  && !chat.flowSnapshot && memoryAgentOf(chat) === undefined && !chat.personaArchived && !chat.meetingRoom;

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

/** An AI is gone when it is not connected any more, and a choice of AIs when none of them is. */
const isGone = (id: string, models: Model[]): boolean => !models.some(model => model.id === id && canAnswer(model, models));

/** The AIs that the steps of an agent need and that are gone. Another AI stands in for them. */
export const goneAisOf = (agent: Flow, models: Model[]): string[] => agent.nodes.flatMap(({ type, data }) => {
  const ai: unknown = data.properties?.boundModel;
  return type === 'process' && typeof ai === 'string' && ai && isGone(ai, models) ? [ai] : [];
});

/** The AIs, or nothing when they cannot be read just now: a chat opens all the same, and none of its AIs is called deleted. */
const readableAis = (): Promise<Model[] | undefined> => modelService.loadModels().catch((error: unknown) => {
  if (error instanceof AisNotReadableError) return undefined;
  throw error;
});

/** The saved agent, when the copy of this chat cannot work any more because an AI is gone and the saved one can. */
export async function savedAgentInstead(chat: SavedChat): Promise<Flow | undefined> {
  if (!chat.flowSnapshot || isQuickChatFlowId(chat.flowId) || memoryAgentOf(chat)) return undefined;
  const models = await readableAis();
  if (!models || goneAisOf(chat.flowSnapshot, models).length === 0) return undefined;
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
    gone: isGone(id, models) ? { kind: 'ai' as const, id } : undefined,
    needs: { ais: [id], apps: [] } as Needs,
    instructions: typeof start === 'string' && start ? start : undefined,
    apps: chat.chosen?.apps ?? (chat.flowSnapshot ? appsOfAgent(chat.flowSnapshot).filter(({ tools }) => !isOnlyDiscovery(tools)) : []),
    options: optionsOf(chat.modelOverrides),
  };
}

async function setupWithAgent(chat: SavedChat, models: Model[]) {
  const { flowId, flowSnapshot, chosen } = chat;
  if (hasNobody(chat)) return { answerer: await usualAnswerer() ?? NOBODY, gone: undefined, needs: NOTHING, instructions: chosen?.instructions, apps: chosen?.apps ?? [], options: undefined };
  const instead = await savedAgentInstead(chat);
  const nameNow = flowSnapshot && !instead && flowId ? await nameOfAgent(flowId) : undefined;
  let isUnread = false;
  const agent = instead ?? await agentOfChat(chat).catch((error) => {
    isUnread = error instanceof AgentNotReadableError;
    return withoutUnreadable(error);
  });
  const [goneAi] = agent ? goneAisOf(agent, models) : [];
  const version = flowSnapshot && !instead && !chosen?.newest ? agentVersionOf(withoutAdditions(flowSnapshot, chosen)) : undefined;
  return {
    answerer: {
      kind: 'agent', id: flowId ?? '', name: nameNow || agent?.name || '', ...(version ? { version } : {}),
    } as Answerer,
    gone: isUnread ? undefined : !agent ? { kind: 'agent' as const, id: flowId ?? '' }
      : goneAi ? { kind: 'ai' as const, id: goneAi } : undefined,
    needs: agent ? {
      ais: agent.nodes.flatMap(({ data }) => typeof data.properties?.boundModel === 'string' ? [data.properties.boundModel] : []),
      apps: appsOfAgent(agent).map(({ server }) => server), allowedAis: agent.allowedModels,
    } : NOTHING,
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
    gone: persona ? undefined : { kind: 'memory' as const, id },
    needs: NOTHING,
    instructions: chat.chosen?.instructions,
    apps: [] as ChatSetup['apps'],
    options: optionsOf(undefined, { startAt }),
  };
}

export async function setupParts(chat: SavedChat, models: Model[]) {
  if (memoryAgentOf(chat) || chat.personaArchived) return setupWithMemory(chat);
  if (isQuickChatFlowId(chat.flowId)) {
    if (chat.flowSnapshot) return setupWithAi(chat, models);
    const { withQuickChatCopy } = await import('@/backend/services/flow/quickChatCopy');
    const resolved = await withQuickChatCopy(chat.conversationId || 'quickchat-copy', { ...chat });
    return resolved.flowSnapshot ? setupWithAi(resolved, models) : setupWithAgent(chat, models);
  }
  return setupWithAgent(chat, models);
}

/** What of all this was deleted, the most important first, and with what the chat goes on until it is back or replaced. */
async function missingIn(chat: SavedChat, { answerer, gone, needs, apps }: Awaited<ReturnType<typeof setupParts>>, models: Model[]): Promise<MissingInChat | undefined> {
  if (gone) {
    const instead = gone.kind === 'ai' ? await answeringModel(gone.id, models, { startedAt: Date.now(), allowedModels: needs.allowedAis }) : undefined;
    const thing = await goneThing(gone.kind, gone.id);
    const name = thing.name || chat.answer?.by.ais.find(({ id }) => id === gone.id)?.name || nameOf(answerer, chat);
    return { ...thing, name, ...(instead ? { goesOnWith: { kind: 'ai' as const, name: nameOfAi(instead) } } : {}) };
  }
  const machine = models.find(({ id, fleet }) => fleet && needs.ais.includes(id))?.fleet?.machineId;
  const machineGone = machine && await goneIfNotHere('machine', machine);
  if (machineGone) return machineGone;
  const copied = answerer.kind === 'agent' && chat.flowSnapshot && await goneIfNotHere('agent', answerer.id);
  if (copied) return { ...copied, goesOnWith: { kind: 'copy' } };
  for (const app of new Set([...needs.apps, ...apps.map(({ server }) => server)])) {
    const appGone = await goneIfNotHere('app', app);
    if (appGone?.trashId) return { ...appGone, goesOnWith: { kind: 'without' } };
  }
  return undefined;
}

/** Who and what gives the next answer of a chat. */
export async function setupOfChat(conversationId: string, chat: SavedChat): Promise<ChatSetup> {
  if (chat.meetingRoom) return setupOfRoom(conversationId, chat);
  let next = asNextAnswerFinds(chat);
  if (!next.flowSnapshot && isQuickChatFlowId(next.flowId)) {
    const { withQuickChatCopy } = await import('@/backend/services/flow/quickChatCopy');
    next = await withQuickChatCopy(conversationId, { ...next });
  }
  const readable = await readableAis();
  const models = readable ?? [];
  const [parts, folder] = await Promise.all([
    setupParts(next, models),
    folderOfChat(conversationId, chat.nextSetup?.folder),
  ]);
  if (!readable && parts.gone?.kind === 'ai') parts.gone = undefined;
  const { answerer, instructions, apps, options } = parts;
  const [missing, news, demand] = await Promise.all([missingIn(next, parts, models), newsOfAgent(answerer, next), demandOfComputer()]);
  return {
    answerer: { ...answerer, name: (missing?.id === answerer.id ? missing.name : '') || nameOf(answerer, chat) },
    ...(instructions ? { instructions } : {}),
    apps,
    ...(folder ? { folder } : {}),
    level: approvalLevelOf(next),
    ...demand,
    ...(options ? { options } : {}),
    ...(chat.isTry ? { isTry: true } : {}),
    ...news,
    ...(missing ? { missing } : {}),
  };
}

/** The same for a copy of the chat. It says itself when it asks: what else said that about the chat is not copied. */
export async function setupForCopy(
  chat: SavedChat,
  conversationId: string,
  seen?: ReadonlySet<string>,
): Promise<SetupFields & Pick<SharedState, 'memoryAgents'>> {
  let next = asNextAnswerFinds(chat);
  if (!next.flowSnapshot && isQuickChatFlowId(next.flowId)) {
    const { withQuickChatCopy } = await import('@/backend/services/flow/quickChatCopy');
    next = await withQuickChatCopy(chat.conversationId || conversationId, { ...next }, seen);
  }
  const fields = structuredClone(setupFieldsOf(next));
  const level = chat.meetingRoom ? await levelOfRoom(chat.conversationId!) : approvalLevelOf(next);
  const copy = { ...fields, ...savedLevel(level, fields), ...(chat.memoryAgents ? { memoryAgents: [...chat.memoryAgents] } : {}) };
  if (!isQuickChatFlowId(fields.flowId)) return copy;
  if (!fields.flowSnapshot) return { ...copy, flowId: '' };
  const flowId = quickChatFlowId(conversationId);
  return { ...copy, flowId, flowSnapshot: { ...fields.flowSnapshot, id: flowId } };
}
