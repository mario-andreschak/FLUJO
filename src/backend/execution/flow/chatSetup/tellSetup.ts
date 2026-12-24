import { createLogger } from '@/utils/logger';
import { warmConversationSequence } from '../conversationLog';
import { executionEventBus } from '../engine/ExecutionEventBus';
import { loadConversationStateReadOnly } from '../loadConversationState';
import { setupOfChat } from './setupOfChat';

const log = createLogger('backend/execution/flow/chatSetup/tellSetup');

/**
 * Who or what answers next changed. Windows that show the chat hear of it. The change is made by now, so nobody hears it
 * failed because the windows could not be told.
 */
export async function tellSetup(chat: string): Promise<void> {
  try {
    const state = await loadConversationStateReadOnly(chat);
    if (!state) return;
    await warmConversationSequence(chat);
    executionEventBus.change(chat, { type: 'setup', setup: await setupOfChat(chat, state) });
  } catch (error) {
    log.warn('Could not tell the open windows that the setup of a chat changed', { chat, error });
  }
}
