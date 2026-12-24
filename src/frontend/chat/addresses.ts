/** Where a new chat begins. The page of the chats without a chat shows the same. */
export const START = '/';
const CHATS = '/chat';

/** Names of what an address says beside the chat. */
export const AT_MESSAGE = 'message';
export const WITH_AGENT = 'flow';
export const DETAILS = 'details';
/** The part of the details with all chats that belong together. */
export const CONNECTED_CHATS = 'map';

export function chatAddress(chatId?: string, details?: string): string {
  const query = new URLSearchParams({
    ...(chatId === undefined ? {} : { conversation: chatId }),
    ...(details === undefined ? {} : { [DETAILS]: details }),
  }).toString();
  return `${chatId === undefined ? START : CHATS}${query && `?${query}`}`;
}

/** Start and the chats are one page, so nothing is loaded anew between them. */
export const isChatPage = (pathname: string): boolean => pathname === START || pathname === CHATS;
