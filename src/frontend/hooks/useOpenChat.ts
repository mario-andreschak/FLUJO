'use client';

import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { chatAddress, isChatPage } from '@/frontend/utils/chatAddresses';
import { writeAddress } from './useSearchOf';

/** Leads to a chat, or to a message in it. Without one it leads to where a new chat begins. */
export function useOpenChat(): (chatId?: string, message?: string) => void {
  const router = useRouter();
  return useCallback((chatId, message) => {
    const address = chatAddress(chatId, { message });
    const here = window.location;
    if (!isChatPage(here.pathname)) router.push(address);
    else if (`${here.pathname}${here.search}` !== address) writeAddress('pushState', address);
  }, [router]);
}
