import { useEffect, useMemo, useState } from 'react';
import { useMediaQuery } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { hasNoChatHere } from '@/shared/types/chatPage';
import { useChatActions } from '../store/react';
import { ChatRow } from './ChatRow';
import { CutNameHint } from './CutNameHint';
import { groupNameOf } from './groupName';
import { layoutOf, rowsBetween, type PlacedRow } from './listLayout';
import { useOpenHelpers } from './useOpenHelpers';
import type { ShownChats } from './useShownChats';
import type { Choosing } from './useChoosing';
import { useListWindow } from './useListWindow';
import { useRowKeys } from './useRowKeys';
import type { RowMenuPlace } from './RowMenu';
import { actionsFor } from './rowActions';
import styles from './ChatList.module.css';

const forMouse = { heading: 32, oneLine: 32, twoLines: 52 };
const forFingers = { heading: 36, oneLine: 44, twoLines: 58 };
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
  hasFocus: React.RefObject<boolean>;
  /** Grouped by something else than the day, only all chats together are right. */
  loadAll: boolean;
}

function chatAt(target: EventTarget): string | undefined {
  return (target as Element).closest<HTMLElement>('[data-chat]')?.dataset.chat;
}

/** The rows of the list. Only those in view are drawn, and a row is painted again only when its own chat changes. */
export function ChatRows(props: ChatRowsProps) {
  const { shown, scroller, openedChat, choosing, menu, renaming } = props;
  const { entries, startOfToday, worthSaying } = shown;
  const { t, formatDate } = useI18n();
  const { showMore, getState } = useChatActions();
  const { helpers, toggle } = useOpenHelpers(shown.held);
  const heights = useMediaQuery('(pointer: coarse)', { noSsr: true }) ? forFingers : forMouse;
  const layout = useMemo(() => layoutOf(entries, helpers, heights), [entries, helpers, heights]);
  const { list, setList, drawn, showRow } = useListWindow(scroller, { name: shown.name, isWhole: shown.isWhole, layout });
  const [reached, setReached] = useState<Pick<PlacedRow, 'id' | 'place'>>();
  const reachable = reached !== undefined && !layout.byId.has(reached.id)
    ? layout.rows[Math.min(reached.place, layout.rows.length - 1)]?.id
    : reached?.id ?? (layout.byId.has(openedChat ?? '') ? openedChat : layout.rows[0]?.id);
  const rows = rowsBetween(layout, drawn.from, drawn.to, reachable);

  const { more, read } = shown;
  const isAtTheEnd = more && (props.loadAll || layout.height - drawn.to < LOAD_AHEAD);
  useEffect(() => { if (isAtTheEnd) void showMore(); }, [isAtTheEnd, read, showMore]);

  const placeOf = (id: string): [chatId: string, messageId?: string] => {
    const place = getState().said?.places.get(id);
    return place ? [place.chat, place.message] : [id];
  };
  const reach = (id: string) => {
    const row = layout.byId.get(id);
    if (row) setReached(row);
  };
  const onKeyDown = useRowKeys({
    layout, list, scroller, reachable, hasFocus: props.hasFocus, showRow, choosing,
    toggleHelpers: (id, open) => { if (getState().rows.get(id)?.helpers?.total) toggle(id, open); },
    actionsOf: ids => actionsFor(ids.flatMap(id => getState().rows.get(id) ?? [])),
    onMove: reach,
    onRename: props.onRename,
    onDelete: props.onDelete,
    onChooseAll: props.onChooseAll,
  });

  const onClick = (event: React.MouseEvent) => {
    const id = chatAt(event.target);
    const control = (event.target as Element).closest<HTMLElement>('a, [data-part]');
    if (id === undefined || !control) return;
    const { part } = control.dataset;
    const isHelper = layout.byId.get(id)?.helper !== undefined;
    if (part === 'helpers') toggle(id);
    else if (part === 'more') props.onMenu({ id, anchor: control });
    else if (part === 'check') choosing.toggle(id);
    else {
      event.preventDefault();
      const canBeChosen = !isHelper && !hasNoChatHere(id);
      if (canBeChosen && event.shiftKey) choosing.chooseUpTo(id, openedChat);
      else if (canBeChosen && (event.ctrlKey || event.metaKey || choosing.isChoosing)) choosing.toggle(id);
      else {
        choosing.setStart(id);
        props.onOpen(...placeOf(id));
      }
    }
  };

  const onContextMenu = (event: React.MouseEvent) => {
    const id = chatAt(event.target);
    if (id === undefined || renaming === id) return;
    event.preventDefault();
    reach(id);
    props.onMenu({ id, anchor: { left: event.clientX, top: event.clientY } });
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
        const needsYou = group.kind === 'needs-you';
        return (
          <section
            key={key}
            className={styles.group}
            style={{ top: placed.top, height: placed.height }}
            aria-labelledby={headingId}
          >
            <h3 id={headingId} className={`${styles.heading} ${needsYou ? styles.needsYou : ''}`}>
              <span>{groupNameOf(group, startOfToday, { t, formatDate })}</span>
              {(needsYou || group.kind === 'working') && <span>· {placed.chats}</span>}
            </h3>
            <ul className={styles.items}>
              {inView.map(row => (
                <ChatRow
                  key={row.id}
                  placed={row}
                  top={row.top - placed.top}
                  href={props.addressOf(...placeOf(row.id))}
                  startOfToday={startOfToday}
                  worthSaying={worthSaying}
                  position={row.place - placed.first + 1}
                  size={placed.end - placed.first}
                  current={row.id === openedChat}
                  reachable={row.id === reachable}
                  chosen={choosing.chosen.has(row.id)}
                  choosing={choosing.isChoosing}
                  menuOpen={menu?.id === row.id}
                  renaming={renaming === row.id}
                  helpers={!helpers.has(row.id) ? 'closed' : helpers.get(row.id) ? 'open' : 'reading'}
                  onRename={props.onRenamed}
                />
              ))}
            </ul>
          </section>
        );
      })}
      <CutNameHint list={list} />
    </div>
  );
}
