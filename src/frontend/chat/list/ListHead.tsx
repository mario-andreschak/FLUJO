import { useRef, useState } from 'react';
import Link from 'next/link';
import { Divider, ListItemText, Menu, MenuItem } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useGoing } from '@/frontend/components/ui';
import { BringInSheet } from '@/frontend/components/BringIn/BringInSheet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeyNames } from '@/frontend/hooks/useKeyNames';
import { useAnimationFrame } from '@/frontend/hooks/timing';
import { chatAddress, CONNECTED_CHATS } from '@/frontend/utils/chatAddresses';
import { isPartOfWord } from '@/frontend/utils/keyboard';
import { useChatStore } from '../store/react';
import { FilterPanel } from './FilterPanel';
import type { ListView } from './listView';
import type { ListActions } from './useListActions';
import styles from './ListHead.module.css';

/** The field that searches the chats. */
export const CHAT_SEARCH = 'chat-search';

export interface ListHeadProps {
  view: ListView;
  actions: ListActions;
  onChoose: () => void;
  newChat: { href: string; onClick: (event: React.MouseEvent) => void };
  /** The first chat the list shows now. */
  firstChat: () => HTMLElement | null | undefined;
}

function NewChat({ newChat, onlyIcon = false }: Pick<ListHeadProps, 'newChat'> & { onlyIcon?: boolean }) {
  const { t } = useI18n();
  const { withKeys } = useKeyNames();
  const name = t('chat.list.new');
  if (useIsLookOnly()) return null;
  return (
    <a className={styles.newChat} {...newChat} data-tour="nav-chat" title={withKeys(name, 'Ctrl+Shift+O')} aria-keyshortcuts="Control+Shift+O" aria-label={onlyIcon ? name : undefined}>
      <AddRounded aria-hidden />
      {!onlyIcon && <span>{name}</span>}
    </a>
  );
}

/** New chat, the search and the menu of the list. */
export function ListHead({ view, actions, onChoose, newChat, firstChat }: ListHeadProps) {
  const { t } = useI18n();
  const { withKeys } = useKeyNames();
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const [filterAt, setFilterAt] = useState<HTMLElement | null>(null);
  const [isBringingIn, setIsBringingIn] = useState(false);
  const isLookOnly = useIsLookOnly();
  const search = useRef<HTMLButtonElement>(null);
  const afterPaint = useAnimationFrame();
  const going = useGoing();
  const isEmpty = useChatStore(state => state.list.total === 0);
  const isTrash = view.filter.view === 'deleted';

  const endSearch = () => {
    view.setText(undefined);
    afterPaint(() => search.current?.focus());
  };
  const item = (name: string, act: () => void, disabled = false) => (
    <MenuItem
      disabled={disabled}
      onClick={() => {
        setMenuAt(null);
        act();
      }}
    >
      <ListItemText>{name}</ListItemText>
    </MenuItem>
  );

  const page = (name: string, path: string) => (
    <MenuItem
      component={Link}
      href={path}
      onClick={(event: React.MouseEvent) => {
        setMenuAt(null);
        going(event);
      }}
    >
      <ListItemText>{name}</ListItemText>
    </MenuItem>
  );

  return (
    <div className={styles.head}>
      {view.text === undefined ? (
        <>
          <NewChat newChat={newChat} />
          <button
            ref={search}
            type="button"
            className={styles.icon}
            aria-label={t('chat.list.search')}
            title={withKeys(t('chat.list.search'), 'Ctrl+K')}
            aria-keyshortcuts="Control+K"
            onClick={() => view.setText('')}
          >
            <SearchRounded aria-hidden />
          </button>
        </>
      ) : (
        <div className={styles.search} role="search">
          <SearchRounded aria-hidden />
          {/* eslint-disable-next-line flujo/heard-as-seen -- FoundNote above the list says it */}
          <input
            id={CHAT_SEARCH}
            type="search"
            autoFocus
            value={view.text}
            aria-label={t('chat.list.search')}
            placeholder={t('chat.list.search')}
            autoComplete="off"
            onChange={event => view.setText(event.target.value)}
            onKeyDown={event => {
              if (isPartOfWord(event)) return;
              if (event.key === 'Enter') firstChat()?.click();
              else if (event.key === 'ArrowDown') firstChat()?.focus();
              else if (event.key === 'Escape') endSearch();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          <button type="button" className={styles.icon} aria-label={t('chat.list.endSearch')} onClick={endSearch}>
            <CloseRounded aria-hidden />
          </button>
        </div>
      )}
      <button
        type="button"
        className={`${styles.icon} ${styles.quiet}`}
        aria-label={t('chat.list.more')}
        title={t('chat.list.more')}
        aria-haspopup="menu"
        aria-expanded={Boolean(menuAt)}
        onClick={event => setMenuAt(event.currentTarget)}
      >
        <MoreHorizRounded aria-hidden />
      </button>
      <Menu open={Boolean(menuAt)} anchorEl={menuAt} onClose={() => setMenuAt(null)}>
        {item(t('chat.list.menu.filter'), () => setFilterAt(menuAt))}
        {!isLookOnly && item(t('chat.list.menu.choose'), onChoose)}
        {!isLookOnly && item(t('bringIn.title'), () => setIsBringingIn(true))}
        <Divider />
        {item(t('chat.list.menu.archived'), () => view.setFilter({ view: 'archived' }))}
        {item(t('chat.list.menu.deleted'), () => view.setFilter({ view: 'deleted' }))}
        {item(t('chat.list.menu.meetings'), () => view.setFilter({ source: 'meeting' }))}
        {page(t('chat.list.menu.connected'), chatAddress(undefined, { details: CONNECTED_CHATS }))}
        {!isLookOnly && <Divider />}
        {!isLookOnly && (isTrash
          ? item(t('chat.list.menu.emptyTrash'), actions.askToEmptyTrash, isEmpty)
          : item(t('chat.list.menu.deleteAll'), () => void actions.everyChat().then(actions.delete), isEmpty))}
      </Menu>
      <FilterPanel anchor={filterAt} view={view} onClose={() => setFilterAt(null)} />
      <BringInSheet open={isBringingIn} onClose={() => setIsBringingIn(false)} />
    </div>
  );
}

/** The same two things in the narrow column. */
export function ListRail({ newChat, onSearch }: Pick<ListHeadProps, 'newChat'> & { onSearch?: () => void }) {
  const { t } = useI18n();
  const { withKeys } = useKeyNames();
  return (
    <div className={styles.rail}>
      <NewChat newChat={newChat} onlyIcon />
      {onSearch && (
        <button
          type="button"
          className={`${styles.icon} ${styles.quiet}`}
          aria-label={t('chat.list.search')}
          title={withKeys(t('chat.list.search'), 'Ctrl+K')}
          aria-keyshortcuts="Control+K"
          onClick={onSearch}
        >
          <SearchRounded aria-hidden />
        </button>
      )}
    </div>
  );
}
