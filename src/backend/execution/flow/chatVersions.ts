import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { isRunOfChatWorking, saveBetweenRuns, saveDuringRun } from './conversationChange';
import { chatVersionsOf } from './conversationIndex';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/chatVersions');

const firstOfPerson = (messages: readonly FlujoChatMessage[]) => messages.find(({ role }) => role === 'user')?.id;

/** The first message a person writes in a new version of a chat is the corrected one. */
export function noteCorrection(state: SharedState, written: readonly FlujoChatMessage[]): void {
  const message = firstOfPerson(written);
  if (state.versionOf && state.versionOf.message === undefined && message) state.versionOf = { ...state.versionOf, message };
}

/** The person took the corrected message out again. What they write next stands in its place. */
export function forgetCorrection(state: SharedState, removed: readonly FlujoChatMessage[]): void {
  if (state.versionOf?.message !== undefined && firstOfPerson(removed) === state.versionOf.message) {
    state.versionOf = { ...state.versionOf, message: undefined };
  }
}

/** All versions of a chat have one name. */
export async function nameOtherVersions(id: string, title: string): Promise<void> {
  const settings = { title, firstWordsTitle: undefined };
  const { persistConversationState } = await import('./persistConversationState');
  await Promise.all(chatVersionsOf(id).filter(version => version !== id).map(async version => {
    try {
      if (isRunOfChatWorking(version) && await saveDuringRun(version, settings, state => persistConversationState(`conversations/${version}` as StorageKey, state))) return;
      await saveBetweenRuns(version, state => { Object.assign(state, settings); return true; });
    } catch (error) {
      log.warn(`The version ${version} of a chat keeps its old name.`, error);
    }
  }));
}
