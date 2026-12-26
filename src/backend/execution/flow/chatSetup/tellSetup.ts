import { createLogger } from '@/utils/logger';
import { warmConversationSequence } from '../conversationLog';
import { executionEventBus } from '../engine/ExecutionEventBus';
import { loadConversationStateReadOnly } from '../loadConversationState';
import type { SharedState } from '../types';
import { setupOfChat } from './setupOfChat';

const log = createLogger('backend/execution/flow/chatSetup/tellSetup');

/** The setup of a chat changed, in what is saved or in the `chat` that is at work. Windows that show the chat hear of it, or see it when they open it again. */
export async function tellSetup(conversationId: string, atWork?: SharedState): Promise<void> {
  try {
    const chat = atWork ?? await loadConversationStateReadOnly(conversationId);
    await warmConversationSequence(conversationId);
    if (chat) executionEventBus.change(conversationId, { type: 'setup', setup: await setupOfChat(conversationId, chat) });
  } catch (error) {
    log.warn(`The windows that show chat ${conversationId} did not hear how it is set up now.`, error);
  }
}

/** Something changed that is part of the setup of every chat. */
export const tellShownSetups = () => Promise.all(executionEventBus.followedChats().map(id => tellSetup(id)));
