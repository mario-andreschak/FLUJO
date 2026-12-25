'use client';

import { useCallback, useEffect, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AppFrame, UndoToast } from '@/frontend/components/ui';
import { WORLD } from '@/frontend/components/ui/columnWidth';
import { rememberPage } from '@/frontend/utils/bugReportContext';
import { interceptNavigation } from '@/frontend/utils/navigationGuard';
import { createQuickActionToken, emitNewChatRequest, newChatPath } from '@/frontend/utils/quickActions';
import { chatAddress, isChatPage, isTodaysChatPage } from './addresses';
import { ChatColumn, useChatsThatNeedYou, useListView, useUndo } from './list';
import { ChatStoreProvider } from './store/react';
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
  const undo = useUndo();
  const waiting = useChatsThatNeedYou();
  useWindowTitle({ pathname, openedChat, waiting });
  useEffect(() => rememberPage(pathname), [pathname]);

  const open = useCallback((chatId?: string) => {
    const go = () => {
      const here = window.location;
      const address = chatAddress(chatId, here.pathname);
      const token = createQuickActionToken();
      if (chatId === undefined && isTodaysChatPage(here.pathname)) emitNewChatRequest(token);
      else if (chatId === undefined && isTodaysChatPage(address)) router.push(newChatPath(token));
      else if (!isChatPage(here.pathname)) router.push(address);
      else if (`${here.pathname}${here.search}` !== address) window.history.pushState(null, '', address);
    };
    if (!interceptNavigation(go)) go();
  }, [router]);

  return (
    <AppFrame
      waiting={waiting}
      isWorld={pathname === WORLD}
      notices={<UndoToast items={undo.items} onDismiss={undo.dismiss} />}
      above={above}
      below={below}
      column={(
        <ChatColumn
          view={view}
          withChats={!isTodaysChatPage(pathname)}
          openedChat={openedChat}
          addressOf={addressOf}
          onOpen={open}
          offerUndo={undo.offer}
        />
      )}
    >
      {children}
    </AppFrame>
  );
}

/** The one frame of the app. It stays when the page changes, and its chats are the same ones the page shows. */
export default function ChatFrame(props: ChatFrameProps) {
  return (
    <ChatStoreProvider>
      <FrameWithChats {...props} />
    </ChatStoreProvider>
  );
}
