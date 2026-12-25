import { machineInId } from '@/shared/types/chatPage';

/** The page of the chats. */
export const CHAT_PAGE = '/chat';
/** Where the next page of the chats stands until it takes the place of today's. */
const NEXT_CHAT_PAGE = '/chat/new';

export const isChatPage = (pathname: string): boolean => pathname === CHAT_PAGE || pathname === NEXT_CHAT_PAGE;

/**
 * The address of a chat, or of a new one. `from` is the page the person is on: a chat page shows it itself.
 * Today's page cannot show a chat of another machine.
 */
export function chatAddress(chatId?: string, from = CHAT_PAGE): string {
  const isElsewhere = chatId !== undefined && machineInId(chatId) !== undefined;
  const page = isElsewhere ? NEXT_CHAT_PAGE : isChatPage(from) ? from : CHAT_PAGE;
  return chatId === undefined ? page : `${page}?conversation=${encodeURIComponent(chatId)}`;
}

/**
 * Today's page of the chats has a list of its own, so the column shows none beside it, and it makes a new chat only
 * when it is told to. This goes away together with that page.
 */
export const isTodaysChatPage = (pathname: string): boolean => pathname === '/chat';
