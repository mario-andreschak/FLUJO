import { useCallback, useState } from 'react';
import { isPlainClick, Sidebar, useFrame } from '@/frontend/components/ui';
import WorkspaceMenu from '@/frontend/components/WorkspaceMenu';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../store/react';
import { ChatRows } from './ChatRows';
import { ChoosingBar } from './ChoosingBar';
import { ListHead, ListRail } from './ListHead';
import { FoundNote, ListProblems } from './ListNotes';
import { ListQuestions } from './ListQuestions';
import type { ListView } from './listView';
import { RowMenu, type RowMenuPlace } from './RowMenu';
import { useChoosing } from './useChoosing';
import { usePointerIsHere } from './useHeld';
import { useListActions, type ListPlace } from './useListActions';
import { useListFocus } from './useListFocus';
import { useShownChats } from './useShownChats';
import styles from './ChatList.module.css';

export interface ChatColumnProps extends ListPlace {
  view: ListView;
  /** Whether the chats stand in the column. Beside a page with a list of its own they do not. */
  withChats: boolean;
}

/** The left column of the app: the chats with everything that is done with them, among the other pages of FLUJO. */
export function ChatColumn({ view, withChats, ...place }: ChatColumnProps) {
  const { t } = useI18n();
  const frame = useFrame();
  const pointer = usePointerIsHere();
  const [menu, setMenu] = useState<RowMenuPlace>();
  const [renaming, setRenaming] = useState<string>();
  const focus = useListFocus();
  const isAtWork = useChatStore(({ list: { order }, rows }) => [menu?.id, renaming]
    .some(id => id !== undefined && (order.includes(id) || rows.get(id)?.parentConversationId)));
  const shown = useShownChats(view, pointer.isHere || isAtWork);
  if (renaming !== undefined && !shown.ids.includes(renaming)) setRenaming(undefined);
  const choosing = useChoosing(shown.ids);
  const { actions, question } = useListActions(place, ids => {
    pointer.letGo();
    if (ids.some(id => choosing.chosen.has(id))) choosing.end();
  });
  const menuRows = useChatStore(state => {
    if (!menu) return [];
    const ids = choosing.chosen.has(menu.id) ? [...choosing.chosen] : [menu.id];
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
  const { list } = shown;

  return (
    <>
      <Sidebar
        workspace={<WorkspaceMenu onSwitch={frame?.done} />}
        isSearching={withChats && view.text !== undefined}
        head={narrow => narrow ? (
          <ListRail
            newChat={newChat}
            onSearch={withChats ? () => {
              frame?.setNarrow(false);
              view.setText('');
            } : undefined}
          />
        ) : <ListHead view={view} actions={actions} onChoose={choosing.begin} newChat={newChat} withChats={withChats} />}
        below={withChats && (
          <>
            <ListProblems />
            {choosing.isChoosing && <ChoosingBar choosing={choosing} actions={actions} focus={focus.handlers} />}
          </>
        )}
      >
        {withChats ? scroller => (
          <section
            className={styles.region}
            aria-label={t('chat.list.name')}
            {...pointer.handlers}
            {...focus.handlers}
          >
            <FoundNote view={view} />
            {!list.order.length && (list.loaded
              ? <p className={styles.note}>{t(view.isWhole ? 'chat.list.empty' : 'chat.list.nothingFound')}</p>
              : view.isWhole && <p className={`${styles.note} ${styles.soon}`} role="status">{t('chat.list.reading')}</p>)}
            <ChatRows
              shown={shown}
              scroller={scroller}
              openedChat={place.openedChat}
              addressOf={place.addressOf}
              onOpen={id => {
                frame?.done();
                place.onOpen(id);
              }}
              choosing={choosing}
              menu={menu}
              onMenu={setMenu}
              renaming={renaming}
              onRename={setRenaming}
              onRenamed={onRenamed}
              onDelete={actions.delete}
              onChooseAll={() => void actions.everyChat().then(choosing.chooseAll)}
              loadAll={view.by !== 'day'}
              hasFocus={focus.isHere}
            />
          </section>
        ) : undefined}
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
