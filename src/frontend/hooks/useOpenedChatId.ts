import { usePathname } from 'next/navigation';
import { useSearchOf } from '@/frontend/hooks/useSearchOf';
import { CHAT_PAGES, chatOfAddress } from '@/frontend/utils/chatAddresses';

/** The chat this window shows. */
export function useOpenedChatId(): string | undefined {
  const searchParams = useSearchOf(...CHAT_PAGES);
  return chatOfAddress({ pathname: usePathname(), searchParams });
}
