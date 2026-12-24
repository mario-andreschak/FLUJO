'use client';

import { useCallback, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AppFrame } from '@/frontend/components/ui';
import { interceptNavigation } from '@/frontend/utils/navigationGuard';
import { chatAddress, isChatPage } from './addresses';
import { ChatColumn, useChatsThatNeedYou, useListView } from './list';
import { ChatStoreProvider } from './store/react';
import { Undos } from './Undos';

/** The frame inside of a `ChatStoreProvider`. */
export function FrameWithChats({ children }: { children: ReactNode }) {
  const router = useRouter();
  const showsChats = isChatPage(usePathname());
  const conversation = useSearchParams().get('conversation') ?? undefined;
  const view = useListView();

  const open = useCallback((chatId?: string) => {
    const address = chatAddress(chatId);
    const go = () => {
      if (!isChatPage(window.location.pathname)) router.push(address);
      else if (`${window.location.pathname}${window.location.search}` !== address) {
        window.history.pushState(null, '', address);
      }
    };
    if (!interceptNavigation(go)) go();
  }, [router]);

  return (
    <AppFrame
      waiting={useChatsThatNeedYou()}
      notices={<Undos />}
      column={(
        <ChatColumn
          view={view}
          openedChat={showsChats ? conversation : undefined}
          newChat={chatAddress()}
          addressOf={chatAddress}
          onOpen={open}
        />
      )}
    >
      {children}
    </AppFrame>
  );
}

/** The left column with the chats, around a page. The chats are the same ones the page shows. */
export default function ChatFrame({ children }: { children: ReactNode }) {
  return (
    <ChatStoreProvider>
      <FrameWithChats>{children}</FrameWithChats>
    </ChatStoreProvider>
  );
}
