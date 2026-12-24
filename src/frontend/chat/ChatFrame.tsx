'use client';

import { useCallback, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AppFrame, UndoToast } from '@/frontend/components/ui';
import { interceptNavigation } from '@/frontend/utils/navigationGuard';
import { CHAT_PAGE, chatAddress } from './addresses';
import { ChatColumn, useChatsThatNeedYou, useListView, useUndo } from './list';
import { ChatStoreProvider } from './store/react';

/** The frame inside of a `ChatStoreProvider`. */
export function FrameWithChats({ children }: { children: ReactNode }) {
  const router = useRouter();
  const isChatPage = usePathname() === CHAT_PAGE;
  const conversation = useSearchParams().get('conversation') ?? undefined;
  const view = useListView();
  const undo = useUndo();

  const open = useCallback((chatId?: string) => {
    const address = chatAddress(chatId);
    const go = () => {
      if (window.location.pathname !== CHAT_PAGE) router.push(address);
      else if (`${window.location.pathname}${window.location.search}` !== address) {
        window.history.pushState(null, '', address);
      }
    };
    if (!interceptNavigation(go)) go();
  }, [router]);

  return (
    <AppFrame
      waiting={useChatsThatNeedYou()}
      notices={<UndoToast items={undo.items} onDismiss={undo.dismiss} />}
      column={(
        <ChatColumn
          view={view}
          openedChat={isChatPage ? conversation : undefined}
          newChat={chatAddress()}
          addressOf={chatAddress}
          onOpen={open}
          offerUndo={undo.offer}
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
