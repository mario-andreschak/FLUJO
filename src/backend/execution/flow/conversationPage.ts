import type { FlujoChatMessage } from '@/shared/types/chat';
import {
  findLastSavedMessage,
  loadConversationFile,
  loadConversationFileMetadata,
  pageConversationMessages,
  readConversationMessagePage,
  type ConversationMessagePage,
  type ConversationMessagePageQuery,
  type ConversationMetadata,
} from './conversationFiles';
import { flushConversationLogForRead, hasMessagesAfter, recoverConversationTranscript } from './conversationLog';
import { withNamesOfMemoryAgents } from './chatSetup/memoryAgents';
import { withNamesOfSteps } from './chatSetup/namesOfSteps';
import { forgetOutdatedCopy } from './conversationStateCache';
import { getConversationStates } from './conversationStateRegistry';
import { isInterruptedRun } from './interruptedRun';
import { loadConversationState } from './loadConversationState';
import { isAnsweredByPersona } from './personaConversationOwnership';
import { displayedMessage, isInModelContext, tellsContextUsage } from './shownMessages';
import type { SharedState } from './types';

const MESSAGES_AT_ONCE = 200;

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
  return page && withNamesOfSteps(await withNamesOfMemoryAgents(page, page.state), page.state);
}

async function readPage(conversationId: string, query?: ConversationMessagePageQuery): Promise<ConversationPage | undefined> {
  await forgetOutdatedCopy(conversationId);
  const live = getConversationStates().get(conversationId);
  if (live) return wholeConversation(live, true, query);

  const saved = query && await completeFilesOf(conversationId);
  if (query && saved) {
    const page = await readConversationMessagePage(conversationId, saved, query);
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

/** What a chat shows after one message, or from its beginning, the oldest first. A chat that has to be put together first is put together once. */
export async function* readConversationForwards(conversationId: string, after?: string): AsyncGenerator<ConversationMessagePage & Pick<SharedState, 'memoryAgents'>> {
  const saved = getConversationStates().has(conversationId) ? undefined : await completeFilesOf(conversationId);
  let whole: ConversationPage | undefined;
  const read = async (query: ConversationMessagePageQuery) => {
    const page = saved && !whole && await readConversationMessagePage(conversationId, saved, query);
    if (page) {
      return { ...await withNamesOfMemoryAgents({ ...page, messages: page.messages.map(displayedMessage) }, saved), memoryAgents: saved.memoryAgents };
    }
    whole ??= await readConversationPage(conversationId);
    return whole && { ...pageConversationMessages(whole.messages, query), memoryAgents: whole.state.memoryAgents };
  };
  let page = await read({ limit: MESSAGES_AT_ONCE, ...(after === undefined ? { from: 0 } : { after }) });
  while (page) {
    yield page;
    page = page.hasMoreAfter ? await read({ limit: MESSAGES_AT_ONCE, from: page.endIndex }) : undefined;
  }
}

/** A saved chat whose files hold everything it shows. */
async function completeFilesOf(conversationId: string): Promise<ConversationMetadata<SharedState> | undefined> {
  const saved = await loadConversationFileMetadata<SharedState>(conversationId);
  if (!saved?.coveredLogPosition || mayFinishInterruptedRun(saved)) return undefined;
  await flushConversationLogForRead(conversationId);
  return await hasMessagesAfter(conversationId, saved.coveredLogPosition) ? undefined : saved;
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
