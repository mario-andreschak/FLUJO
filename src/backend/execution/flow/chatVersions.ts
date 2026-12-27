import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { isRunOfChatWorking, saveBetweenRuns, saveDuringRun } from './conversationChange';
import { chatVersionsOf } from './conversationIndex';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/chatVersions');

const firstOfPerson = (messages: readonly FlujoChatMessage[]) => messages.find(({ role }) => role === 'user');

/** The first message a person writes in a new version of a chat is the corrected one. */
export function noteCorrection(state: SharedState, written: readonly FlujoChatMessage[]): void {
  const message = firstOfPerson(written);
  if (state.versionOf && state.versionOf.message === undefined && message) {
    if (state.versionOf.again && state.versionOf.answerAgainFiles?.length) {
      const at = state.messages.findIndex(({ id }) => id === message.id);
      if (at >= 0) state.messages[at] = { ...message, answerAgainFiles: state.versionOf.answerAgainFiles };
    }
    state.versionOf = { ...state.versionOf, message: message.id };
  }
}

/** The person took the corrected message out again. What they write next stands in its place. */
export function forgetCorrection(state: SharedState, removed: readonly FlujoChatMessage[]): void {
  if (state.versionOf?.message !== undefined && firstOfPerson(removed)?.id === state.versionOf.message) {
    state.versionOf = { ...state.versionOf, message: undefined, again: undefined, answerAgainFiles: undefined };
  }
}

async function rename(id: string, title: string): Promise<void> {
  const settings = { title, firstWordsTitle: undefined };
  const { persistConversationState } = await import('./persistConversationState');
  try {
    if (isRunOfChatWorking(id) && await saveDuringRun(id, settings, state => persistConversationState(`conversations/${id}` as StorageKey, state))) return;
    await saveBetweenRuns(id, state => { Object.assign(state, settings); return true; });
  } catch (error) {
    log.warn(`The version ${id} of a chat keeps its old name.`, error);
  }
}

/** All versions of a chat have one name. Nobody waits for it: a version that waits for the person gets it when that is over. */
export function nameOtherVersions(id: string, title: string): void {
  for (const version of chatVersionsOf(id)) if (version !== id) void rename(version, title);
}
