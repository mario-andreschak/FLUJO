import { mattersVersionAfter } from '@/backend/services/pendingInputs/matterNews';
import type { Positions } from '@/shared/types/chatPage';
import { touchConversationsInIndex } from './conversationIndex';

/** The numbers at which a change of these chats is in. Only the owner at this machine sees the open matters. */
export async function positionsAfter(chats: readonly string[], owner: boolean): Promise<Positions> {
  const matters = owner ? await mattersVersionAfter(chats) : undefined;
  return { list: touchConversationsInIndex([]), ...(matters === undefined ? {} : { matters }) };
}
