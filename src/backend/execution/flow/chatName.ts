import { isPlanNearlyUsedUp } from '@/backend/services/model/allowance';
import { admitCatalogModel } from '@/backend/services/model/catalogAdmission';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';
import type { Model } from '@/shared/types/model/model';
import { isOpenAiReasoningModel } from '@/shared/types/model/modelGenerations';
import { getModelConfigurationCapabilities, resolveModelAdapter } from '@/shared/types/model/provider';
import { extractMessageText } from '@/utils/shared/conversationPreview';
import { buildConversationTitle, CHAT_NAME_INSTRUCTION, chatNameFrom, chatToName, isDefaultConversationTitle } from '@/utils/shared/conversationTitle';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { isConversationDeleted } from './cancellation';
import { nameOtherVersions } from './chatVersions';
import { isRunOfChatWorking, saveBetweenRuns } from './conversationChange';
import { ModelHandler } from './handlers/ModelHandler';
import { loadConversationStateReadOnly } from './loadConversationState';
import type { SharedState } from './types';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

const log = createLogger('backend/execution/flow/chatName');

const TEXT_TO_NAME = 2_000;
const MORE_THAN_LOW = new Set(['medium', 'high', 'xhigh', 'max', 'ultra']);

const host = globalThis as typeof globalThis & { __flujoChatsBeingNamed?: Map<string, Promise<void>> };
const beingNamed = host.__flujoChatsBeingNamed ??= new Map<string, Promise<void>>();

function firstWordsOf(state: Readonly<SharedState>): string {
  const own = state.messages.slice(state.messages.findIndex(({ id }) => id === state.branchOf?.upTo) + 1);
  return extractMessageText((own.length ? own : state.messages).find(message => message.role === 'user')?.content);
}

/** Gives a chat that has no name yet the first words of its first message. */
export function nameByFirstWords(state: SharedState): void {
  if (!isDefaultConversationTitle(state.title)) return;
  const words = firstWordsOf(state);
  if (words) state.title = buildConversationTitle(words);
  state.firstWordsTitle = state.title;
}

function waitsForItsName(state: Readonly<SharedState> | undefined): state is SharedState {
  return state?.firstWordsTitle !== undefined && state.firstWordsTitle === state.title;
}

function mayBeNamed(state: SharedState): boolean {
  return state.source === 'chat' && state.modelCaller !== 'outside-app' && !state.ephemeral && !(state.runDepth ?? 0) && waitsForItsName(state)
    && !isExecutionProtectedState(state);
}

function thinkingLittle(model: Model): ConversationModelOverrides {
  const { customEffortConfig } = getModelConfigurationCapabilities(model.provider, model.adapter, model.name);
  const takesEffort = !customEffortConfig || isOpenAiReasoningModel(model.name);
  return {
    ...((model.reasoningEffort ? MORE_THAN_LOW.has(model.reasoningEffort) : takesEffort) ? { reasoningEffort: 'low' } : {}),
    ...(!model.thinkingLevel || MORE_THAN_LOW.has(model.thinkingLevel) ? { thinkingLevel: 'low' } : {}),
  };
}

function startOf(text: unknown): string {
  return typeof text === 'string' ? text.slice(0, TEXT_TO_NAME).toWellFormed() : '';
}

async function askForName(conversationId: string, modelId: string, runId: string | undefined): Promise<string | undefined> {
  const state = await loadConversationStateReadOnly(conversationId);
  if (!waitsForItsName(state)) return undefined;
  const admission = await admitCatalogModel(modelId);
  const { model } = admission;
  if (resolveModelAdapter(model.provider, model.adapter) === 'fleet' || await isPlanNearlyUsedUp(model)) return undefined;
  const reply = await ModelHandler.askOnce(admission, {
    system: CHAT_NAME_INSTRUCTION,
    user: chatToName(startOf(firstWordsOf(state)), startOf(state.lastResponse)),
    answerTokens: 200,
    modelOverrides: thinkingLittle(model),
    runId,
    shouldAbort: () => isConversationDeleted(conversationId) || isRunOfChatWorking(conversationId),
  });
  if (!reply.success) throw new Error(reply.error.message);
  return reply.value.content ?? '';
}

async function giveName(conversationId: string, reply: string | undefined): Promise<void> {
  if (reply === undefined) return;
  let name: string | undefined;
  await saveBetweenRuns(conversationId, saved => {
    if (!waitsForItsName(saved)) return false;
    saved.title = chatNameFrom(reply) ?? saved.title;
    saved.firstWordsTitle = undefined;
    name = saved.title;
    return true;
  });
  if (name !== undefined) await nameOtherVersions(conversationId, name);
}

/**
 * After an answer, asks the AI that gave it for the chat's name, once. The
 * chats of one AI take turns, and the person's next message goes first. When
 * the AI cannot be asked now, the first words stay and the next answer tries again.
 */
export function nameChatByItsAi(state: SharedState): void {
  const { answeringModelId: modelId, conversationId, logicalRunId } = state;
  if (!modelId || !conversationId || !mayBeNamed(state)) return;
  void oneAfterTheOther(beingNamed, workspaceCacheKey('chat-name', modelId), () => askForName(conversationId, modelId, logicalRunId))
    .then(reply => giveName(conversationId, reply))
    .catch(error => log.info('The chat keeps its first words as its name for now', { conversationId, modelId, error }));
}
