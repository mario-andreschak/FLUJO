/** The page of the chats. */
export const CHAT_PAGE = '/chat/new';

export function chatAddress(chatId?: string): string {
  return chatId === undefined ? CHAT_PAGE : `${CHAT_PAGE}?conversation=${encodeURIComponent(chatId)}`;
}

/** The only place that decides which pages stand in the new frame and which still have the old navigation. */
export function usesNewFrame(pathname: string): boolean {
  return pathname === CHAT_PAGE;
}
