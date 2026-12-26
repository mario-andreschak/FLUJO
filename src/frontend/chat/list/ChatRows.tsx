import without from 'lodash/without';
import { useEffect, useMemo, useState } from 'react';
import { useMediaQuery } from '@mui/material';
import { MoreMenu } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { chatGroupOf, hasNoChatHere, isNewFailure, isUnread } from '@/shared/types/chatPage';
import { areChatsKnown } from '../goesOn';
import { useChatActions, useChatStore } from '../store/react';
import { ChatRow } from './ChatRow';
import { CutNameHint } from './CutNameHint';
import { groupNameOf } from './groupName';
import { canFold, chatsOf, type GroupShows, type ListGroup } from './listEntries';
import { layoutOf, rowsBetween, type PlacedRow } from './listLayout';
import type { ListView } from './listView';
import { nameOfTrouble, TroubleRow } from './TroubleRow';
import { useOpenedInView } from './useOpenedInView';
import { useOpenHelpers } from './useOpenHelpers';
import type { ShownChats } from './useShownChats';
import type { Choosing } from './useChoosing';
import { useListWindow } from './useListWindow';
import { useRowKeys } from './useRowKeys';
import type { RowMenuPlace } from './RowMenu';
import { actionsFor } from './rowActions';
import styles from './ChatList.module.css';

const forMouse = { heading: 32, oneLine: 32, twoLines: 52, threeLines: 71 };
const forFingers = { heading: 36, oneLine: 44, twoLines: 58, threeLines: 77 };
/** So much of the list is still below what is drawn when the next chats are asked for. */
const LOAD_AHEAD = 3_000;

export interface ChatRowsProps {
  shown: ShownChats;
  scroller: HTMLElement | null;
  openedChat?: string;
  addressOf: (chatId: string, messageId?: string) => string;
  onOpen: (chatId: string, messageId?: string) => void;
  choosing: Choosing;
  menu?: RowMenuPlace;
  onMenu: (place: RowMenuPlace) => void;
  renaming?: string;
  onRename: (chatId: string) => void;
  onRenamed: (chatId: string, title: string | undefined) => void;
  onDelete: (chatIds: readonly string[]) => void;
  onChooseAll: () => void;
  sought?: ListView['sought'];
  onFound: () => void;
  onShowOfGroup: (key: string, shows: GroupShows) => void;
  onPutAway: (chatIds: readonly string[]) => void;
  hasFocus: React.RefObject<boolean>;
  /** The opened chat comes into view by itself. */
  showsOpened: boolean;
  /** Grouped by something else than the day, only all chats together are right. */
  loadAll: boolean;
}

function chatAt(target: EventTarget): string | undefined {
  return (target as Element).closest<HTMLElement>('[data-chat]')?.dataset.chat;
}

/** Everything that failed goes to its date at once. */
function TidyUp({ name, onPutAway }: { name: string; onPutAway: ChatRowsProps['onPutAway'] }) {
  const { t } = useI18n();
  const failed = useChatStore(({ list, rows }) => list.order.slice(0, list.needsYou).filter(id => isNewFailure(rows.get(id)!)));
  return (
    <span className={styles.tidy}>
      <MoreMenu
        label={t('chat.list.actionsOf', { name })}
        items={failed.length ? [{ key: 'put-away', label: t('chat.list.putAwayFailed'), onSelect: () => onPutAway(failed) }] : []}
      />
    </span>
  );
}

/** How many automations have an answer nobody has seen, also while their group is closed. */
function NewAnswers() {
  const { tp } = useI18n();
  const count = useChatStore(({ list, rows }) => list.order.filter(id => {
    const row = rows.get(id)!;
    return chatGroupOf(row) === 'automations' && isUnread(row);
  }).length);
  return count > 0 && <span className={styles.count}>· {tp('chat.list.newAnswers', count)}</span>;
}

/** What the button in the heading of a group does. A group with one row for all of them opens by that row. */
function lessOf(group: ListGroup, shows: GroupShows, rows: number): { shows: GroupShows; label: TranslationKey } | undefined {
  if (shows === 'all' && canFold(group, rows)) return { shows: 'first', label: 'chat.list.showFewer' };
  return group.key === 'automations' && shows !== 'none' ? { shows: 'none', label: 'chat.list.closeGroup' } : undefined;
}

/** The rows of the list. Only those in view are drawn, and a row is painted again only when its own chat changes. */
export function ChatRows(props: ChatRowsProps) {
  const { shown, scroller, openedChat, choosing, menu, renaming, sought, onFound } = props;
  const { entries, startOfToday, worthSaying } = shown;
  const { t, formatDate, formatNumber } = useI18n();
  const { showMore, getState } = useChatActions();
  const isCounted = useChatStore(areChatsKnown);
  const { helpers, toggle } = useOpenHelpers(shown.held);
  const heights = useMediaQuery('(pointer: coarse)', { noSsr: true }) ? forFingers : forMouse;
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(new Set());
  const layout = useMemo(() => layoutOf(entries, helpers, openRuns, heights), [entries, helpers, openRuns, heights]);
  const { list, setList, drawn, showRow } = useListWindow(scroller, { name: shown.name, isWhole: shown.isWhole, layout });
  const [reached, setReached] = useState<Pick<PlacedRow, 'id' | 'place'>>();
  const reachable = reached !== undefined && !layout.byId.has(reached.id)
    ? layout.rows[Math.min(reached.place, layout.rows.length - 1)]?.id
    : reached?.id ?? (layout.byId.has(openedChat ?? '') ? openedChat : layout.rows[0]?.id);
  const rows = rowsBetween(layout, drawn.from, drawn.to, reachable);

  const { more, read } = shown;
  const isAtTheEnd = more && (props.loadAll || layout.height - drawn.to < LOAD_AHEAD);
  useEffect(() => { if (isAtTheEnd) void showMore(); }, [isAtTheEnd, read, showMore]);
  useEffect(() => {
    if (sought === undefined || !shown.isWhole) return;
    const { rows } = getState();
    const row = layout.rows.find(row => layout.groups[row.group].group.key === 'needs-you'
      && (sought === 'needs-you' || chatsOf(row).some(id => isNewFailure(rows.get(id)!))));
    if (row ? showRow(row, 'at the top') : shown.list.loaded) onFound();
  }, [sought, shown, layout, showRow, onFound, getState]);
  useOpenedInView({ openedChat: props.showsOpened ? openedChat : undefined, shown, layout, showRow });

  const placeOf = (id: string): [chatId: string, messageId?: string] => {
    const place = getState().said?.places.get(id);
    return place ? [place.chat, place.message] : [id];
  };
  const reach = (id: string) => {
    const row = layout.byId.get(id);
    if (row) setReached(row);
  };
  const openRow = (id: string, open?: boolean) => {
    if (getState().rows.get(id)?.helpers?.total) toggle(id, open);
    if (layout.byId.get(id)?.runs) setOpenRuns(now => open ?? !now.has(id) ? new Set([...now, id]) : new Set(without([...now], id)));
  };
  const onKeyDown = useRowKeys({
    layout, list, scroller, reachable, hasFocus: props.hasFocus, showRow, choosing,
    openRow,
    actionsOf: ids => actionsFor(ids.flatMap(id => getState().rows.get(id) ?? [])),
    onMove: reach,
    onRename: props.onRename,
    onDelete: props.onDelete,
    onChooseAll: props.onChooseAll,
  });

  const onMenu = (id: string, anchor: RowMenuPlace['anchor']) => {
    const runs = layout.byId.get(id)?.runs;
    const [newest] = runs?.flatMap(run => getState().rows.get(run) ?? []) ?? [];
    props.onMenu({ id, anchor, ...(newest ? { runs, name: nameOfTrouble(newest) } : {}) });
  };

  const onClick = (event: React.MouseEvent) => {
    const id = chatAt(event.target);
    const control = (event.target as Element).closest<HTMLElement>('a, [data-part]');
    if (id === undefined || !control) return;
    const { part } = control.dataset;
    const row = layout.byId.get(id);
    const chats = row ? chatsOf(row) : [id];
    if (row?.all !== undefined) props.onShowOfGroup(layout.groups[row.group].group.key, 'all');
    else if (part === 'helpers') toggle(id);
    else if (part === 'more') onMenu(id, control);
    else if (part === 'check') choosing.toggle(chats);
    else {
      event.preventDefault();
      const canBeChosen = !row?.helper && !chats.some(hasNoChatHere);
      if (canBeChosen && event.shiftKey) choosing.chooseUpTo(chats, openedChat);
      else if (canBeChosen && (event.ctrlKey || event.metaKey || choosing.isChoosing)) choosing.toggle(chats);
      else {
        choosing.setStart(chats[0]);
        if (part === 'runs') openRow(id);
        else props.onOpen(...placeOf(id));
      }
    }
  };

  const onContextMenu = (event: React.MouseEvent) => {
    const id = chatAt(event.target);
    if (id === undefined || renaming === id || layout.byId.get(id)?.all !== undefined) return;
    event.preventDefault();
    reach(id);
    onMenu(id, { left: event.clientX, top: event.clientY });
  };

  const groups = [...new Set(rows.map(row => row.group))].map(index => {
    const placed = layout.groups[index];
    const { key } = placed.group;
    const isFirst = layout.groups.findIndex(({ group }) => group.key === key) === index;
    return { index, placed, key: isFirst ? key : `${key} ${index}`, rows: rows.filter(row => row.group === index) };
  });

  return (
    <div
      ref={setList}
      className={styles.rows}
      style={{ height: layout.height }}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onFocus={event => reach(chatAt(event.target) ?? '')}
    >
      {groups.map(({ index, placed, key, rows: inView }) => {
        const { group } = placed;
        const headingId = `chat-group-${index}`;
        const needsYou = group.key === 'needs-you';
        const less = shown.isWhole ? lessOf(group, shown.showsOf(group.key), placed.own) : undefined;
        const stays = less?.shows === 'first';
        return (
          <section
            key={key}
            className={styles.group}
            style={{ top: placed.top, height: placed.height }}
            aria-labelledby={headingId}
          >
            <div className={`${styles.heading} ${stays ? styles.stays : ''}`}>
              <h3 id={headingId} className={needsYou ? styles.needsYou : undefined}>
                <span>{groupNameOf(group, startOfToday, { t, formatDate })}</span>
                {isCounted && (needsYou || group.key === 'working') && <span className={styles.count}>· {formatNumber(placed.chats)}</span>}
                {group.key === 'automations' && <NewAnswers />}
              </h3>
              {less && (
                <button type="button" className={styles.fewer} onClick={() => {
                  if (stays) showRow(layout.rows[placed.first], 'at the top');
                  props.onShowOfGroup(group.key, less.shows);
                }}>
                  {t(less.label)}
                </button>
              )}
              {needsYou && <TidyUp name={groupNameOf(group, startOfToday, { t, formatDate })} onPutAway={props.onPutAway} />}
            </div>
            <ul className={styles.items}>
              {inView.map(row => {
                const { id, runs, all } = row;
                const common = {
                  top: row.top - placed.top,
                  startOfToday,
                  position: row.place - placed.first + 1,
                  size: placed.end - placed.first,
                  reachable: id === reachable,
                  choosing: choosing.isChoosing,
                  menuOpen: menu?.id === id,
                };
                if (all !== undefined) return (
                  <li key={id} className={styles.row} style={{ top: common.top, height: row.height }} data-chat={id}>
                    <button type="button" className={styles.showAll} tabIndex={common.reachable ? 0 : -1} data-part="all" data-row>
                      {isCounted ? t('ui.showAll', { count: formatNumber(all) }) : t('chat.start.showAll')}
                    </button>
                  </li>
                );
                return runs ? (
                  <TroubleRow
                    key={id}
                    {...common}
                    placed={{ ...row, runs }}
                    current={openedChat !== undefined && !openRuns.has(id) && runs.includes(openedChat)}
                    chosen={runs.every(run => choosing.chosen.has(run))}
                    open={openRuns.has(id)}
                  />
                ) : (
                  <ChatRow
                    key={id}
                    {...common}
                    placed={row}
                    href={props.addressOf(...placeOf(id))}
                    worthSaying={worthSaying}
                    current={id === openedChat}
                    chosen={choosing.chosen.has(id)}
                    renaming={renaming === id}
                    helpers={!helpers.has(id) ? 'closed' : helpers.get(id) ? 'open' : 'reading'}
                    onRename={props.onRenamed}
                  />
                );
              })}
            </ul>
          </section>
        );
      })}
      <CutNameHint list={list} />
    </div>
  );
}
