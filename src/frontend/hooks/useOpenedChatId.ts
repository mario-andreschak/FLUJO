import { usePathname, useSearchParams } from 'next/navigation';
import { isChatPage } from '@/frontend/utils/chatAddresses';

/** The chat this window shows. */
export function useOpenedChatId(): string | undefined {
  const chatId = useSearchParams().get('conversation') ?? undefined;
  return isChatPage(usePathname()) ? chatId : undefined;
}
