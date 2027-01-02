import isEqual from 'lodash/isEqual';
import { useCallback, useRef, useState } from 'react';
import { useForkRef } from '@mui/material/utils';
import { isPlainClick, QuietButton, Sidebar, useFrame } from '@/frontend/components/ui';
import { ComingInLine } from '@/frontend/components/BringIn/ComingInLine';
import type { usePeopleNews } from '@/frontend/access/PeopleNews';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';
import WorkspaceMenu from '@/frontend/components/WorkspaceMenu';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { lazyOptional } from '@/frontend/lazy/LazyPiece';
import { useChatStore } from '../store/react';
import { ChatRows } from './ChatRows';
import { ChoosingBar } from './ChoosingBar';
import { ListHead, ListRail } from './ListHead';
import { FoundNote, ListProblems, StillReading } from './ListNotes';
import { NeedsYouNews } from './NeedsYouNews';
import { ListQuestions } from './ListQuestions';
import type { ListView } from './listView';
import { RowMenu, type RowMenuPlace } from './RowMenu';
import { useChoosing } from './useChoosing';
import { usePointerIsHere } from './useHeld';
import { useListActions, type ListPlace } from './useListActions';
import { useListFocus } from './useListFocus';
import { useShownChats } from './useShownChats';
import styles from './ChatList.module.css';

const AlsoInFlujo = lazyOptional(() => import('./AlsoInFlujo'), { name: 'AlsoInFlujo', fallback: () => null });

export interface ChatColumnProps extends ListPlace {
  view: ListView;
  people: ReturnType<typeof usePeopleNews>;
}

function whyEmpty({ isWhole, query }: ListView): TranslationKey {
  if (isWhole) return 'chat.list.empty';
  if (isEqual(query, { view: 'deleted' })) return 'chat.list.nothingDeleted';
  if (isEqual(query, { source: 'meeting' })) return 'chat.meeting.none';
  return isEqual(query, { only: 'with-helpers' }) ? 'chat.page.noneConnected' : 'chat.list.nothingFound';
}

/** The left column of the app: the chats with everything that is done with them, among the other pages of FLUJO. */
export function ChatColumn({ view, people, ...place }: ChatColumnProps) {
  const { t } = useI18n();
  const frame = useFrame();
  const pointer = usePointerIsHere();
  const [menu, setMenu] = useState<RowMenuPlace>();
  const [renaming, setRenaming] = useState<string>();
  const focus = useListFocus();
  const isAtWork = useChatStore(({ list: { order }, rows }) => [menu?.runs?.[0] ?? menu?.id, renaming]
    .some(id => id !== undefined && (order.includes(id) || rows.get(id)?.parentConversationId)));
  const shown = useShownChats(view, pointer.isHere || isAtWork, place.openedChat);
  if (renaming !== undefined && !shown.known.includes(renaming)) setRenaming(undefined);
  const { select } = useWorkspaces();
  const hasNews = view.isWhole && (people.count > 0 || people.joined !== undefined);
  const choosing = useChoosing(shown.name, shown.ids, shown.known);
  const onMove: ListPlace['onOpen'] = (chatId, message) => {
    if (frame?.column === 'away') frame.stayFor(new URL(place.addressOf(chatId), window.location.href).pathname);
    else if (chatId === undefined) focus.letGo();
    place.onOpen(chatId, message);
  };
  const { actions, question } = useListActions({ ...place, onMove }, ids => {
    pointer.letGo();
    if (ids.some(id => choosing.chosen.has(id))) choosing.end();
  });
  const menuRows = useChatStore(state => {
    if (!menu) return [];
    const own = menu.runs ?? [menu.id];
    const ids = own.some(id => choosing.chosen.has(id)) ? [...choosing.chosen] : own;
    return ids.flatMap(id => state.rows.get(id) ?? []);
  });
  if (menu && !menuRows.length) setMenu(undefined);
  const newChat = {
    href: place.addressOf(),
    onClick(event: React.MouseEvent) {
      if (!isPlainClick(event)) return;
      event.preventDefault();
      frame?.done();
      place.onOpen();
    },
  };
  const onRenamed = useCallback((id: string, title: string | undefined) => {
    setRenaming(undefined);
    if (title !== undefined) actions.rename(id, title);
  }, [actions]);
  const isOverPage = frame?.column === 'away';
  const [isOpenedWanted, setOpenedWanted] = useState(false);
  const hasOpened = useChatStore(({ rows }) => place.openedChat !== undefined && rows.has(place.openedChat));
  const region = useRef<HTMLElement>(null);
  const regionRef = useForkRef(region, pointer.handlers.ref);
  const firstChat = () => region.current?.querySelector<HTMLElement>('[data-chat] a') ?? region.current?.querySelector<HTMLElement>('a[data-found]');
  const { list } = shown;
  const isLooking = useChatStore(state => state.list.isReading || (state.list.query.q !== undefined && (!state.said || state.said.isReading)));
  const isEmpty = shown.entries.every(({ id }) => id === shown.beside);
  const isNothingFound = isEmpty && list.loaded && !isLooking;

  return (
    <>
      <Sidebar
        workspace={<WorkspaceMenu onSwitch={frame?.done} />}
        isSearching={view.text !== undefined}
        head={narrow => narrow ? (
          <ListRail
            newChat={newChat}
            onSearch={() => {
              frame?.setNarrow(false);
              view.setText('');
            }}
          />
        ) : <ListHead view={view} actions={actions} onChoose={choosing.begin} newChat={newChat} firstChat={firstChat} />}
        below={(
          <>
            <ListProblems />
            <StillReading />
            <ComingInLine />
            {choosing.isChoosing && <ChoosingBar choosing={choosing} actions={actions} focus={focus.handlers} />}
          </>
        )}
      >
        {scroller => (
          <section
            className={styles.region}
            aria-label={t('chat.list.name')}
            {...pointer.handlers}
            {...focus.handlers}
            ref={regionRef}
          >
            <FoundNote view={view}>
              {view.text?.trim() && <AlsoInFlujo text={view.text} isOnly={isNothingFound} onOpen={() => frame?.done()} />}
            </FoundNote>
            {hasNews && <NeedsYouNews people={people} onOpen={select} onPutAway={actions.putAway} />}
            {isOverPage && hasOpened && shown.isWhole && !isOpenedWanted && (
              <QuietButton className={styles.toOpened} onClick={() => setOpenedWanted(true)}>{t('chat.list.showOpened')}</QuietButton>
            )}
            {isEmpty && (isNothingFound
              ? <p className={styles.note}>{t(whyEmpty(view))}</p>
              : view.isWhole && <p className={`${styles.note} ${styles.soon}`} role="status">{t('chat.list.reading')}</p>)}
            <ChatRows
              shown={shown}
              scroller={scroller}
              openedChat={place.openedChat}
              showsOpened={!isOverPage || isOpenedWanted}
              addressOf={place.addressOf}
              onOpen={(id, message) => {
                frame?.done();
                place.onOpen(id, message);
              }}
              choosing={choosing}
              menu={menu}
              onMenu={setMenu}
              renaming={renaming}
              onRename={setRenaming}
              onRenamed={onRenamed}
              onDelete={actions.delete}
              sought={view.sought}
              onFound={view.onFound}
              onShowOfGroup={(key, shows) => {
                pointer.letGo();
                view.showOfGroup(key, shows);
              }}
              onPutAway={actions.putAway}
              onChooseAll={() => void choosing.chooseAll(actions.everyChat)}
              needsYouIsNamed={hasNews}
              hasFocus={focus.isHere}
            />
          </section>
        )}
      </Sidebar>
      <div {...focus.handlers}>
        {menu && (
          <RowMenu
            place={menu}
            rows={menuRows}
            actions={actions}
            onRename={setRenaming}
            onClose={() => setMenu(undefined)}
          />
        )}
        <ListQuestions question={question} actions={actions} />
      </div>
    </>
  );
}
