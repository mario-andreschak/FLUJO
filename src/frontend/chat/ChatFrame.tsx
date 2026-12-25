'use client';

import { useCallback, useEffect, useEffectEvent, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AppFrame, useFrame } from '@/frontend/components/ui';
import { WORLD } from '@/frontend/components/ui/columnWidth';
import { useOpenedChatId } from '@/frontend/hooks/useOpenedChatId';
import { rememberPage } from '@/frontend/utils/bugReportContext';
import { interceptNavigation } from '@/frontend/utils/navigationGuard';
import { chatAddress, isChatPage, isLinkToMeetings } from '@/frontend/utils/chatAddresses';
import { ChatColumn, useChatsThatNeedYou, useListView } from './list';
import type { ListView } from './list/listView';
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

/** A link to all meetings shows them in the list, and the list, wherever it is. */
function MeetingsOfLink({ setFilter }: Pick<ListView, 'setFilter'>) {
  const frame = useFrame();
  const isWanted = isLinkToMeetings(useSearchParams());
  const show = useEffectEvent(() => {
    setFilter({ source: 'meeting' });
    if (frame?.column === 'narrow') frame.setNarrow(false);
    if (frame?.column === 'away') frame.openColumn();
    window.history.replaceState(null, '', addressOf());
  });
  useEffect(() => { if (isWanted) show(); }, [isWanted]);
  return null;
}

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
      notices={<><Undos /><MeetingsOfLink setFilter={view.setFilter} /></>}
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
