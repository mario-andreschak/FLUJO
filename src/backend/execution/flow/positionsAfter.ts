import { mattersVersionAfter } from '@/backend/services/pendingInputs/matterNews';
import type { Positions } from '@/shared/types/chatPage';
import { touchConversationsInIndex } from './conversationIndex';

/** The numbers at which a change of these chats is in. */
export async function positionsAfter(chats: readonly string[]): Promise<Positions> {
  const matters = await mattersVersionAfter(chats);
  return { list: touchConversationsInIndex([]), matters };
}
