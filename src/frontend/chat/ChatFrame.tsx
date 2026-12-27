'use client';

import { useCallback, useEffect, useEffectEvent, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useMyPeopleNews } from '@/frontend/access/PeopleNews';
import { useGuideTarget } from '@/frontend/components/Tour/useGuideTarget';
import { AppFrame, useFrame } from '@/frontend/components/ui';
import { WORLD } from '@/frontend/components/ui/columnWidth';
import { PAGES_AHEAD } from '@/frontend/components/ui/places';
import { useOnTheWay } from '@/frontend/hooks/useOnTheWay';
import { useOpenedChatId } from '@/frontend/hooks/useOpenedChatId';
import { usePagesAhead } from '@/frontend/hooks/usePagesAhead';
import { useSearchOf, writeAddress } from '@/frontend/hooks/useSearchOf';
import { rememberPage } from '@/frontend/utils/bugReportContext';
import { CHAT_PAGES, chatAddress, chatOfAddress, isChatPage, listOfLink, newsOfLink } from '@/frontend/utils/chatAddresses';
import { ChatKeys } from './ChatKeys';
import { ChatColumn, useChatsThatNeedYou, useListView, type ListView } from './list';
import { ChatStoreProvider, useChatStore } from './store/react';
import { Undos } from './Undos';
import { useWindowTitle } from './useWindowTitle';
import { useAway } from './visits';

export interface ChatFrameProps {
  /** Lines at the top that concern every page. */
  above?: ReactNode;
  /** What stays at the bottom of every page. */
  below?: ReactNode;
  children: ReactNode;
}

const addressOf = (chatId?: string, message?: string) => chatAddress(chatId, { message });

/** A link to a part of the chats shows them in the list, and the list, wherever it is. */
function PartOfLink({ setFilter, showNeedsYou }: Pick<ListView, 'setFilter' | 'showNeedsYou'>) {
  const frame = useFrame();
  const search = useSearchOf(...CHAT_PAGES);
  const show = useEffectEvent(() => {
    const part = listOfLink(search);
    const news = newsOfLink(search);
    if (!part && !news) return;
    if (news) setFilter(news);
    else if (part === 'meetings') setFilter({ source: 'meeting' });
    else if (part === 'answers') setFilter({ source: 'schedule' });
    else if (part === 'working') setFilter({ state: 'working' });
    else if (part === 'connected') setFilter({ only: 'with-helpers' });
    else if (part) showNeedsYou(part);
    if (frame?.column === 'narrow') frame.setNarrow(false);
    if (frame?.column === 'away') frame.openColumn();
    writeAddress('replaceState', addressOf());
  });
  useEffect(() => show(), [search]);
  return null;
}

function PagesAhead() {
  usePagesAhead(PAGES_AHEAD);
  return null;
}

/** While the guide points at something in the column, the column stands there open and without a search. */
function ColumnForGuide({ text, setText }: Pick<ListView, 'text' | 'setText'>) {
  const frame = useFrame();
  const pathname = usePathname();
  const isWanted = useGuideTarget()?.includes('"nav-') ?? false;
  const isSearching = text !== undefined;
  const show = useEffectEvent(() => {
    if (frame?.column === 'away') {
      frame.openColumn();
      return frame.done;
    }
    if (frame?.column !== 'narrow') return undefined;
    frame.setNarrow(false);
    return () => frame.setNarrow(true);
  });
  const endSearch = useEffectEvent(() => setText(undefined));
  useEffect(() => { if (isWanted && isSearching) endSearch(); }, [isWanted, isSearching]);
  useEffect(() => isWanted ? show() : undefined, [isWanted, pathname]);
  return null;
}

/** The frame inside of a `ChatStoreProvider`. */
export function FrameWithChats({ above, below, children }: ChatFrameProps) {
  const router = useRouter();
  const pathname = usePathname();
  const openedChat = useOpenedChatId();
  const chatToMark = useOnTheWay(openedChat, chatOfAddress);
  const entryToMark = useChatStore(({ rows }) => chatToMark && (rows.get(chatToMark)?.shownAs ?? chatToMark));
  const view = useListView();
  const people = useMyPeopleNews();
  const waiting = useChatsThatNeedYou() + people.count;
  useWindowTitle({ pathname, openedChat, waiting });
  useAway();
  useEffect(() => rememberPage(pathname), [pathname]);

  const open = useCallback((chatId?: string, message?: string) => {
    const address = addressOf(chatId, message);
    const here = window.location;
    if (!isChatPage(here.pathname)) router.push(address);
    else if (`${here.pathname}${here.search}` !== address) writeAddress('pushState', address);
  }, [router]);

  return (
    <AppFrame
      waiting={waiting}
      isWorld={pathname === WORLD}
      notices={<><Undos /><PartOfLink setFilter={view.setFilter} showNeedsYou={view.showNeedsYou} /><PagesAhead /></>}
      above={above}
      below={below}
      column={<ChatColumn view={view} people={people} openedChat={entryToMark} addressOf={addressOf} onOpen={open} />}
    >
      <ChatKeys view={view} isStart={isChatPage(pathname) && openedChat === undefined} onNewChat={open} />
      <ColumnForGuide text={view.text} setText={view.setText} />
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
