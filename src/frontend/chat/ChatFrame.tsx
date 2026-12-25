'use client';

import { useCallback, useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { AppFrame } from '@/frontend/components/ui';
import { WORLD } from '@/frontend/components/ui/columnWidth';
import { useOpenedChatId } from '@/frontend/hooks/useOpenedChatId';
import { rememberPage } from '@/frontend/utils/bugReportContext';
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

const addressOf = (chatId?: string, message?: string) => chatAddress(chatId, { message });

/** The frame inside of a `ChatStoreProvider`. */
export function FrameWithChats({ above, below, children }: ChatFrameProps) {
  const router = useRouter();
  const pathname = usePathname();
  const openedChat = useOpenedChatId();
  const view = useListView();
  const waiting = useChatsThatNeedYou();
  useWindowTitle({ pathname, openedChat, waiting });
  useEffect(() => rememberPage(pathname), [pathname]);

  const open = useCallback((chatId?: string, message?: string) => {
    const address = addressOf(chatId, message);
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
