'use client';

import { useCallback, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AppFrame } from '@/frontend/components/ui';
import { WORLD } from '@/frontend/components/ui/columnWidth';
import { interceptNavigation } from '@/frontend/utils/navigationGuard';
import { chatAddress, isChatPage } from '@/frontend/utils/chatAddresses';
import { ChatColumn, useChatsThatNeedYou, useListView } from './list';
import { ChatStoreProvider } from './store/react';
import { Undos } from './Undos';
import { useWindowTitle } from './useWindowTitle';

export interface ChatFrameProps {
  /** Lines at the top that concern every page. */
  above?: ReactNode;
  /** What stays at the bottom of every page. */
  below?: ReactNode;
  children: ReactNode;
}

const addressOf = (chatId?: string) => chatAddress(chatId);

/** The frame inside of a `ChatStoreProvider`. */
export function FrameWithChats({ above, below, children }: ChatFrameProps) {
  const router = useRouter();
  const pathname = usePathname();
  const conversation = useSearchParams().get('conversation') ?? undefined;
  const openedChat = isChatPage(pathname) ? conversation : undefined;
  const view = useListView();
  const waiting = useChatsThatNeedYou();
  useWindowTitle({ pathname, openedChat, waiting });

  const open = useCallback((chatId?: string) => {
    const address = chatAddress(chatId);
    const go = () => {
      const here = window.location;
      if (!isChatPage(here.pathname)) router.push(address);
      else if (`${here.pathname}${here.search}` !== address) window.history.pushState(null, '', address);
    };
    if (!interceptNavigation(go)) go();
  }, [router]);

  return (
    <AppFrame
      waiting={waiting}
      isWorld={pathname === WORLD}
      notices={<Undos />}
      above={above}
      below={below}
      column={<ChatColumn view={view} openedChat={openedChat} addressOf={addressOf} onOpen={open} />}
    >
      {children}
    </AppFrame>
  );
}

/** The left column with the chats, around a page. The chats are the same ones the page shows. */
export default function ChatFrame(props: ChatFrameProps) {
  return (
    <ChatStoreProvider>
      <FrameWithChats {...props} />
    </ChatStoreProvider>
  );
}
