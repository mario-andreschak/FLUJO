import { usePathname } from 'next/navigation';
import { useSearchOf } from '@/frontend/hooks/useSearchOf';
import { CHAT_PAGES, isChatPage } from '@/frontend/utils/chatAddresses';

/** The chat this window shows. */
export function useOpenedChatId(): string | undefined {
  const chatId = useSearchOf(...CHAT_PAGES).get('conversation') ?? undefined;
  return isChatPage(usePathname()) ? chatId : undefined;
}
