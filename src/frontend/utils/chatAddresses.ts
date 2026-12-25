import type { ChatSetup } from '@/shared/types/chatPage';

type Answerer = ChatSetup['answerer'];

/** Where a new chat begins. The page of the chats without a chat shows the same. */
export const START = '/';
const CHATS = '/chat';

/** Names of what an address says beside the chat. */
export const AT_MESSAGE = 'message';
export const WITH_AGENT = 'flow';
const WITH_AI = 'ai';
export const DETAILS = 'details';
/** The part of the details with all chats that belong together. */
export const CONNECTED_CHATS = 'map';

export function chatAddress(chatId?: string, { message, details }: { message?: string; details?: string } = {}): string {
  const query = new URLSearchParams({
    ...(chatId === undefined ? {} : { conversation: chatId }),
    ...(message === undefined ? {} : { [AT_MESSAGE]: message }),
    ...(details === undefined ? {} : { [DETAILS]: details }),
  }).toString();
  return `${chatId === undefined ? START : CHATS}${query && `?${query}`}`;
}

/** Where a chat with this AI begins, without an agent. */
export const newChatWithAi = (id: string): string => `${START}?${new URLSearchParams({ [WITH_AI]: id })}`;

/** Who answers in the new chat a link begins. The page finds out the name. */
export function answererOfLink(params: URLSearchParams): Answerer | undefined {
  const agent = params.get(WITH_AGENT);
  if (agent) return { kind: 'agent', id: agent, name: '' };
  const ai = params.get(WITH_AI);
  return ai ? { kind: 'ai', id: ai, name: '' } : undefined;
}

/** Start and the chats are one page, so nothing is loaded anew between them. */
export const CHAT_PAGES = [START, CHATS];
export const isChatPage = (pathname: string): boolean => CHAT_PAGES.includes(pathname);
