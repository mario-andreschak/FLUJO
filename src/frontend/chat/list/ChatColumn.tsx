import { useState } from 'react';
import { isPlainClick, Sidebar, useFrame } from '@/frontend/components/ui';
import WorkspaceTabs from '@/frontend/components/Navigation/WorkspaceTabs';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../store/react';
import { ChatRows } from './ChatRows';
import { ChoosingBar } from './ChoosingBar';
import { ListHead, ListRail } from './ListHead';
import { ListNotes } from './ListNotes';
import { ListQuestions } from './ListQuestions';
import type { ListView } from './listView';
import { RowMenu, type RowMenuPlace } from './RowMenu';
import { useChoosing } from './useChoosing';
import { usePointerIsHere } from './useHeldEntries';
import { useListActions, type ListPlace } from './useListActions';
import { useShownChats } from './useShownChats';
import styles from './ChatList.module.css';

export interface ChatColumnProps extends ListPlace {
  view: ListView;
  /** The address of the page for a new chat. */
  newChat: string;
}

/** The left column of the app: the chats with everything that is done with them, among the other pages of FLUJO. */
export function ChatColumn({ view, newChat, ...place }: ChatColumnProps) {
  const { t } = useI18n();
  const frame = useFrame();
  const pointer = usePointerIsHere();
  const [menu, setMenu] = useState<RowMenuPlace>();
  const [renaming, setRenaming] = useState<string>();
  const shown = useShownChats(view, pointer.isHere || menu !== undefined || renaming !== undefined);
  const choosing = useChoosing(shown.ids);
  const { actions, question } = useListActions(place, ids => {
    pointer.letGo();
    if (ids.some(id => choosing.chosen.has(id))) choosing.end();
  });
  const menuRows = useChatStore(state => {
    if (!menu) return [];
    if (menu.helper) return [state.rows.get(menu.id) ?? menu.helper];
    const ids = choosing.chosen.has(menu.id) ? [...choosing.chosen] : [menu.id];
    return ids.flatMap(id => state.rows.get(id) ?? []);
  });
  const start = {
    href: newChat,
    onClick(event: React.MouseEvent) {
      if (!isPlainClick(event)) return;
      event.preventDefault();
      frame?.done();
      place.onOpen();
    },
  };
  const { list } = shown;
  const isEmpty = list.loaded && !list.order.length;

  return (
    <>
      <Sidebar
        workspace={<WorkspaceTabs variant="name" onSwitch={frame?.done} />}
        isSearching={view.text !== undefined}
        start={start}
        head={narrow => narrow ? (
          <ListRail
            newChat={start}
            onSearch={() => {
              frame?.setNarrow(false);
              view.setText('');
            }}
          />
        ) : <ListHead view={view} actions={actions} onChoose={choosing.begin} newChat={start} />}
      >
        {scroller => (
          <section className={styles.region} aria-label={t('chat.list.name')} {...pointer.handlers}>
            <ListNotes view={view} />
            {isEmpty && <p className={styles.note}>{t(view.isWhole ? 'chat.list.empty' : 'chat.list.nothingFound')}</p>}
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
              onRenamed={(id, title) => {
                setRenaming(undefined);
                if (title !== undefined) actions.rename(id, title);
              }}
              onDelete={actions.delete}
              onChooseAll={() => void actions.everyChat().then(choosing.chooseAll)}
              loadAll={view.by !== 'day'}
            />
            {choosing.isChoosing && (
              <ChoosingBar choosing={choosing} actions={actions} isTrash={view.filter.view === 'deleted'} />
            )}
          </section>
        )}
      </Sidebar>
      {menu && menuRows.length > 0 && (
        <RowMenu
          place={menu}
          rows={menuRows}
          actions={actions}
          onRename={setRenaming}
          onClose={() => setMenu(undefined)}
        />
      )}
      <ListQuestions question={question} actions={actions} />
    </>
  );
}
