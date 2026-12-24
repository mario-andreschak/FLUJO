import type { FlujoChatMessage } from '@/shared/types/chat';
import {
  findLastSavedMessage,
  loadConversationFile,
  loadConversationFileMetadata,
  pageConversationMessages,
  readConversationMessagePage,
  type ConversationMessagePage,
  type ConversationMessagePageQuery,
} from './conversationFiles';
import { flushConversationLogForRead, hasMessagesAfter, recoverConversationTranscript } from './conversationLog';
import { withNamesOfMemoryAgents } from './chatSetup/memoryAgents';
import { getConversationStates } from './conversationStateRegistry';
import { isInterruptedRun } from './interruptedRun';
import { loadConversationState } from './loadConversationState';
import { isAnsweredByPersona } from './personaConversationOwnership';
import { displayedMessage, isInModelContext, tellsContextUsage } from './shownMessages';
import type { SharedState } from './types';

/** A chat, or one page of it, as a person sees it. */
export interface ConversationPage extends ConversationMessagePage {
  state: Omit<SharedState, 'messages'>;
  live: boolean;
  source: 'snapshot' | 'durable-log';
  /** The newest message that says how much of the AI's memory is used. */
  contextUsage: FlujoChatMessage | undefined;
}

/**
 * Reads what a chat shows, or with `query` one page of it. A page comes from the files it lies in
 * and nothing else is read, unless the chat has to be put together first: it is open in this
 * process, was saved by an older FLUJO, or a crash left its log ahead of what was saved.
 */
export async function readConversationPage(
  conversationId: string,
  query?: ConversationMessagePageQuery,
): Promise<ConversationPage | undefined> {
  const page = await readPage(conversationId, query);
  return page && { ...page, messages: await withNamesOfMemoryAgents(page.messages, page.state) };
}

async function readPage(conversationId: string, query?: ConversationMessagePageQuery): Promise<ConversationPage | undefined> {
  const live = getConversationStates().get(conversationId);
  if (live) return wholeConversation(live, true, query);

  const saved = query && await loadConversationFileMetadata<SharedState>(conversationId);
  if (query && saved?.coveredLogPosition && !mayFinishInterruptedRun(saved)) {
    await flushConversationLogForRead(conversationId);
    const page = await hasMessagesAfter(conversationId, saved.coveredLogPosition)
      ? undefined : await readConversationMessagePage(conversationId, saved, query);
    if (page) {
      return {
        ...page,
        messages: page.messages.map(displayedMessage),
        state: saved,
        live: false,
        source: 'durable-log',
        contextUsage: page.hasMoreAfter ? undefined
          : page.messages.findLast(message => isInModelContext(message) && tellsContextUsage(message))
            ?? await findLastSavedMessage(conversationId, saved, tellsContextUsage, segment => segment.tellsContextUsage),
      };
    }
  }

  const state = await loadConversationFile<SharedState | undefined>(conversationId, undefined);
  if (!state) return undefined;
  if (!mayFinishInterruptedRun(state)) return wholeConversation(state, false, query);
  const settled = await loadConversationState(conversationId, { throwOnReadError: true }) ?? state;
  return wholeConversation(settled, getConversationStates().get(conversationId) === settled, query);
}

function mayFinishInterruptedRun(state: Omit<SharedState, 'messages'>): boolean {
  return isInterruptedRun(state) && !isAnsweredByPersona(state);
}

async function wholeConversation(state: SharedState, live: boolean, query?: ConversationMessagePageQuery): Promise<ConversationPage> {
  const { messages, source } = await recoverConversationTranscript(state);
  return {
    ...pageConversationMessages(messages, query ?? { limit: messages.length || 1 }),
    state,
    live,
    source,
    contextUsage: state.messages?.findLast(tellsContextUsage),
  };
}
