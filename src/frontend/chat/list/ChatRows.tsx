import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import takeWhile from 'lodash/takeWhile';
import without from 'lodash/without';
import { useEffect, useMemo, useState } from 'react';
import { useMediaQuery } from '@mui/material';
import { CutTextHint } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatGroupOf, hasNoChatHere, isNewFailure, isUnread } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../store/react';
import { ChatRow } from './ChatRow';
import { groupNameOf } from './groupName';
import { canClose, canFold, chatsOf, headingOf, type GroupShows } from './listEntries';
import { layoutOf, rowsBetween, type PlacedRow } from './listLayout';
import type { ListView } from './listView';
import { nameOfTrouble, TroubleRow } from './TroubleRow';
import { useOpenedInView } from './useOpenedInView';
import { useOpenHelpers } from './useOpenHelpers';
import { useWereChatsKnown, type ShownChats } from './useShownChats';
import type { Choosing } from './useChoosing';
import { useListWindow } from './useListWindow';
import { rowAt, useRowKeys } from './useRowKeys';
import type { RowMenuPlace } from './RowMenu';
import { actionsFor } from './rowActions';
import { NEEDS_YOU_HEADING } from './NeedsYouNews';
import { TidyUp } from './TidyUp';
import styles from './ChatList.module.css';

const forMouse = { heading: 32, oneLine: 32, twoLines: 52, threeLines: 71 };
const forFingers = { heading: 36, oneLine: 44, twoLines: 58, threeLines: 77 };
/** So much of the list is still below what is drawn when the next chats are asked for. */
const LOAD_AHEAD = 2_000;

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
  /** Something else that needs the person stands above, and has the heading for these chats too. */
  needsYouIsNamed: boolean;
}


/** How many automations have an answer nobody has seen, also while their group is closed. */
function NewAnswers() {
  const { tp } = useI18n();
  const count = useChatStore(({ list, onTop }) => takeWhile(list.order, id => onTop.has(id)).filter(id => {
    const row = onTop.get(id)!;
    return chatGroupOf(row) === 'automations' && isUnread(row);
  }).length);
  return count > 0 && <span className={styles.count}>· {tp('chat.list.newAnswers', count)}</span>;
}

/** The rows of the list. Only those in view are drawn, and a row is painted again only when its own chat changes. */
export function ChatRows(props: ChatRowsProps) {
  const { shown, scroller, openedChat, choosing, menu, renaming, sought, onFound, needsYouIsNamed } = props;
  const { entries, counts, startOfToday, worthSaying } = shown;
  const { t, formatDate, formatNumber } = useI18n();
  const { showMore, getState, stopChat, markChats } = useChatActions();
  const isCounted = useWereChatsKnown();
  const { helpers, toggle } = useOpenHelpers(shown.held);
  const heights = useMediaQuery('(pointer: coarse)', { noSsr: true }) ? forFingers : forMouse;
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(new Set());
  const layout = useMemo(() => layoutOf(entries, helpers, openRuns, heights, needsYouIsNamed), [entries, helpers, openRuns, heights, needsYouIsNamed]);
  const { list, setList, drawn, showRow } = useListWindow(scroller, { name: shown.name, isWhole: shown.isWhole, layout });
  const [reached, setReached] = useState<Pick<PlacedRow, 'id' | 'place'>>();
  const reachable = reached !== undefined && !layout.byId.has(reached.id)
    ? layout.rows[Math.min(reached.place, layout.rows.length - 1)]?.id
    : reached?.id ?? (layout.byId.has(openedChat ?? '') ? openedChat : (layout.rows.find(({ heading }) => !heading) ?? layout.rows[0])?.id);
  const rows = rowsBetween(layout, drawn.from, drawn.to, reachable);

  const { more, read, showsOf } = shown;
  const { sections } = shown.list;
  /** The first open group around what is seen whose end is not loaded. */
  const goesOnIn = layout.groups.find(({ group: { key }, top, height }) => sections.get(key)?.isRead === false && showsOf(key) !== 'none'
    && top + height > drawn.from - LOAD_AHEAD && top + height < drawn.to + LOAD_AHEAD)?.group.key;
  const isAtTheEnd = more && !shown.list.more && layout.height < drawn.to + LOAD_AHEAD;
  useEffect(() => { if (goesOnIn !== undefined || isAtTheEnd) void showMore(goesOnIn); }, [goesOnIn, isAtTheEnd, read, showMore]);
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
  const onMenu = (id: string, anchor: RowMenuPlace['anchor']) => {
    const runs = layout.byId.get(id)?.runs;
    const [newest] = runs?.flatMap(run => getState().rows.get(run) ?? []) ?? [];
    props.onMenu({ id, anchor, ...(newest ? { runs, name: nameOfTrouble(newest) } : {}) });
  };
  const openGroup = (heading: PlacedRow, open: boolean) => {
    const { key } = layout.groups[heading.group].group;
    if ((showsOf(key) !== 'none') === open) return;
    if (!open) showRow(heading);
    props.onShowOfGroup(key, open ? 'first' : 'none');
  };
  const onKeyDown = useRowKeys({
    layout, list, scroller, reachable, hasFocus: props.hasFocus, showRow, choosing,
    openRow,
    openGroup,
    actionsOf: ids => actionsFor(ids.flatMap(id => getState().rows.get(id) ?? [])),
    onMove: reach,
    onMenu: (id, anchor) => { if (renaming !== id) onMenu(id, anchor); },
    onRename: props.onRename,
    onDelete: props.onDelete,
    onChooseAll: props.onChooseAll,
  });

  const onClick = (event: React.MouseEvent) => {
    const id = rowAt(event.target);
    const control = (event.target as Element).closest<HTMLElement>('a, [data-part]');
    if (id === undefined || !control) return;
    const { part } = control.dataset;
    const row = layout.byId.get(id);
    const chats = row ? chatsOf(row) : [id];
    if (row?.heading) openGroup(row, showsOf(layout.groups[row.group].group.key) === 'none');
    else if (row?.all !== undefined) props.onShowOfGroup(layout.groups[row.group].group.key, 'all');
    else if (part === 'helpers') toggle(id);
    else if (part === 'more') onMenu(id, control);
    else if (control.ariaDisabled === 'true') return;
    else if (part === 'stop') void stopChat(id);
    else if (part === 'pin' || part === 'unpin') void markChats([id], { pinned: part === 'pin' || null });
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
    const id = rowAt(event.target);
    const row = layout.byId.get(id ?? '');
    if (id === undefined || renaming === id || (row && !chatsOf(row).length)) return;
    event.preventDefault();
    reach(id);
    onMenu(id, { left: event.clientX, top: event.clientY });
  };

  const groups = [...new Set(rows.map(row => row.group))].map(index => {
    const placed = layout.groups[index];
    const { key } = placed.group;
    const isFirst = layout.groups.findIndex(({ group }) => group.key === key) === index;
    return { index, placed, key: isFirst ? key : `${key} ${index}`, rows: rows.filter(row => row.group === index && !row.heading) };
  });

  return (
    <div
      ref={setList}
      className={styles.rows}
      style={{ height: layout.height }}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onFocus={event => reach(rowAt(event.target) ?? '')}
    >
      {groups.map(({ index, placed, key, rows: inView }) => {
        const { group } = placed;
        const needsYou = group.key === 'needs-you';
        const isNamed = needsYou && needsYouIsNamed;
        const headingId = isNamed ? NEEDS_YOU_HEADING : `chat-group-${index}`;
        const shows = showsOf(group.key);
        const hasFewer = shown.isWhole && shows === 'all' && canFold(group, placed.own);
        const heading = canClose(group) ? headingOf(group.key) : undefined;
        const name = groupNameOf(group, startOfToday, { t, formatDate });
        const count = isCounted && group.kind !== 'opened' && <span className={styles.count}>· {formatNumber(counts.get(group.key) ?? placed.chats)}</span>;
        return (
          <section
            key={key}
            className={styles.group}
            style={{ top: placed.top, height: placed.height }}
            aria-labelledby={headingId}
          >
            {!isNamed && (
              <div className={`${styles.heading} ${hasFewer || heading ? styles.stays : ''}`} data-heading={heading}>
                <h3 id={headingId} className={needsYou ? styles.needsYou : undefined}>
                  {heading ? (
                    <button
                      type="button"
                      className={styles.fold}
                      tabIndex={heading === reachable ? 0 : -1}
                      aria-expanded={shows !== 'none'}
                      data-part="group"
                      data-row
                    >
                      <span>{name}</span>
                      {count}
                      {group.key === 'automations' && <NewAnswers />}
                      <ExpandMoreRounded aria-hidden />
                    </button>
                  ) : <><span>{name}</span>{count}</>}
                </h3>
                {hasFewer && (
                  <button type="button" className={styles.fewer} onClick={() => {
                    showRow(layout.rows[placed.first], 'at the top');
                    props.onShowOfGroup(group.key, 'first');
                  }}>
                    {t('chat.list.showFewer')}
                  </button>
                )}
                {needsYou && <TidyUp name={name} onPutAway={props.onPutAway} />}
              </div>
            )}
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
                    automation={group.kind === 'automation' ? group.name : undefined}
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
      <CutTextHint row="[data-chat]" text='[data-part="title"], [data-part="second"]' placement="right" />
    </div>
  );
}
