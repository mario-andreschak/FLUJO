import { randomUUID } from 'node:crypto';
import { isPlanNearlyUsedUp } from '@/backend/services/model/allowance';
import { admitCatalogModel, isModelCatalogEditWaiting, withModelCatalogLease } from '@/backend/services/model/catalogAdmission';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import type { StorageKey } from '@/shared/types/storage';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';
import type { Model } from '@/shared/types/model/model';
import { getModelConfigurationCapabilities, resolveModelAdapter } from '@/shared/types/model/provider';
import { extractMessageText } from '@/utils/shared/conversationPreview';
import { buildConversationTitle, CHAT_NAME_INSTRUCTION, chatNameFrom, isDefaultConversationTitle } from '@/utils/shared/conversationTitle';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { isConversationDeleted } from './cancellation';
import { runningConversation, saveBetweenRuns, saveDuringRun } from './conversationChange';
import { ModelHandler } from './handlers/ModelHandler';
import { loadConversationStateReadOnly } from './loadConversationState';
import { persistConversationState } from './persistConversationState';
import { isPersonaOwnedConversationState } from './personaConversationOwnership';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/chatName');

const TEXT_TO_NAME = 2_000;
const MORE_THAN_LOW = new Set(['medium', 'high', 'xhigh', 'max', 'ultra']);

const host = globalThis as typeof globalThis & { __flujoChatsBeingNamed?: Map<string, Promise<void>> };
const beingNamed = host.__flujoChatsBeingNamed ??= new Map<string, Promise<void>>();

function firstWordsOf(state: Readonly<SharedState>): string {
  return extractMessageText(state.messages.find(message => message.role === 'user')?.content);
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
    && !isPersonaOwnedConversationState(state) && !isExecutionProtectedState(state);
}

function thinkingLittle(model: Model): ConversationModelOverrides {
  const { customEffortConfig } = getModelConfigurationCapabilities(model.provider, model.adapter, model.name);
  return {
    ...(model.reasoningEffort ? MORE_THAN_LOW.has(model.reasoningEffort) : !customEffortConfig) ? { reasoningEffort: 'low' } : {},
    ...(MORE_THAN_LOW.has(model.thinkingLevel ?? '') ? { thinkingLevel: 'low' } : {}),
  };
}

function startOf(text: unknown): string {
  return typeof text === 'string' ? text.slice(0, TEXT_TO_NAME).toWellFormed() : '';
}

async function askForName(conversationId: string, modelId: string, message: string, answer: string): Promise<string | undefined> {
  return withModelCatalogLease(async () => {
    const admission = await admitCatalogModel(modelId);
    const { model } = admission;
    if (resolveModelAdapter(model.provider, model.adapter) === 'fleet' || await isPlanNearlyUsedUp(model)) return undefined;
    const line = `TEXT-${randomUUID()}`;
    const reply = await ModelHandler.askOnce(admission, {
      system: CHAT_NAME_INSTRUCTION,
      user: `First message:\n${line}\n${message}\n${line}\n\nAnswer:\n${line}\n${answer}\n${line}`,
      answerTokens: 200,
      modelOverrides: thinkingLittle(model),
      shouldAbort: () => isConversationDeleted(conversationId) || isModelCatalogEditWaiting([modelId]),
    });
    if (!reply.success) throw new Error(reply.error.message);
    return reply.value.content ?? '';
  }, { modelIds: [modelId] });
}

async function nameByItsAi(conversationId: string, modelId: string): Promise<void> {
  const state = await loadConversationStateReadOnly(conversationId);
  if (!waitsForItsName(state)) return;
  const reply = await askForName(conversationId, modelId, startOf(firstWordsOf(state)), startOf(state.lastResponse));
  if (reply === undefined) return;
  const named = (current: Readonly<SharedState>) => ({ title: chatNameFrom(reply) ?? current.title, firstWordsTitle: undefined });

  const running = runningConversation(conversationId);
  if (running && !waitsForItsName(running)) return;
  if (running) {
    await saveDuringRun(conversationId, named(running), live => persistConversationState(`conversations/${conversationId}` as StorageKey, live));
    return;
  }
  await saveBetweenRuns(conversationId, (saved): saved is SharedState => {
    if (!waitsForItsName(saved)) return false;
    Object.assign(saved, named(saved));
    return true;
  });
}

/**
 * After an answer, asks the AI that gave it for the chat's name, once. The
 * chats of one AI take turns. When the AI cannot be asked now, the first words
 * stay and the next answer tries again.
 */
export function nameChatByItsAi(state: SharedState): void {
  const modelId = state.modelsUsed?.at(-1);
  const conversationId = state.conversationId;
  if (!modelId || !conversationId || !mayBeNamed(state)) return;
  const key = workspaceCacheKey('chat-name', modelId);
  const turn = (beingNamed.get(key) ?? Promise.resolve())
    .then(() => nameByItsAi(conversationId, modelId))
    .catch(error => log.info('The chat keeps its first words as its name for now', { conversationId, modelId, error }))
    .finally(() => { if (beingNamed.get(key) === turn) beingNamed.delete(key); });
  beingNamed.set(key, turn);
}
