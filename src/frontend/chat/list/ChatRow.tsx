import { memo } from 'react';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import PauseRounded from '@mui/icons-material/PauseRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDuration } from '@/frontend/hooks/useDuration';
import type { TranslationKey } from '@/frontend/i18n';
import { useServerNow } from '@/frontend/services/serverClock';
import { chatNewsAt, chatStateOf, chatTimeOf, hasNoChatHere, nameOfHelper, type ConversationListItem } from '@/shared/types/chatPage';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import type { ChatDoing } from '../store/state';
import { useChatStore } from '../store/react';
import { timeWords } from '../store/timeWords';
import ChooseBox from './ChooseBox';
import type { PlacedRow } from './listLayout';
import { NameField } from './NameField';
import { actionsFor, type RowAction } from './rowActions';
import { sayWhyFailed, secondLineOf, signName, signOf, timeOf, type RowSign, type WorthSaying } from './rowFacts';
import styles from './ChatList.module.css';

const signs: Record<RowSign, React.ReactNode> = {
  question: <span className={styles.mark} aria-hidden>?</span>,
  approval: <span className={styles.mark} aria-hidden>!</span>,
  failed: <span className={`${styles.mark} ${styles.markFailed}`} aria-hidden>!</span>,
  working: <span className={styles.ring} aria-hidden />,
  paused: <PauseRounded className={styles.pause} aria-hidden />,
  unread: <span className={styles.dot} aria-hidden />,
};

/** An icon of MUI in every row makes scrolling slow. */
const threeDots = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2m12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2m-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2" />
  </svg>
);

/** What a row offers itself. Everything else is in its menu. */
const quick = {
  stop: { name: 'chat.list.stop', icon: 'M8 6h8c1.1 0 2 .9 2 2v8c0 1.1-.9 2-2 2H8c-1.1 0-2-.9-2-2V8c0-1.1.9-2 2-2' },
  pin: { name: 'ui.list.star', icon: 'm19.65 9.04-4.84-.42-1.89-4.45c-.34-.81-1.5-.81-1.84 0L9.19 8.63l-4.83.41c-.88.07-1.24 1.17-.57 1.75l3.67 3.18-1.1 4.72c-.2.86.73 1.54 1.49 1.08l4.15-2.5 4.15 2.51c.76.46 1.69-.22 1.49-1.08l-1.1-4.73 3.67-3.18c.67-.58.32-1.68-.56-1.75M12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28z' },
  unpin: { name: 'ui.list.unstar', icon: 'm12 17.27 4.15 2.51c.76.46 1.69-.22 1.49-1.08l-1.1-4.72 3.67-3.18c.67-.58.31-1.68-.57-1.75l-4.83-.41-1.89-4.46c-.34-.81-1.5-.81-1.84 0L9.19 8.63l-4.83.41c-.88.07-1.24 1.17-.57 1.75l3.67 3.18-1.1 4.72c-.2.86.73 1.54 1.49 1.08z' },
} as const satisfies Partial<Record<RowAction, { name: TranslationKey; icon: string }>>;

function quickActionOf(row: ConversationListItem): keyof typeof quick | undefined {
  const can = actionsFor([row]);
  if (chatStateOf(row) === 'working' && can.has('stop')) return 'stop';
  return can.has('pin') ? 'pin' : can.has('unpin') ? 'unpin' : undefined;
}

const doingName: Record<ChatDoing, TranslationKey> = {
  stopping: 'chat.talk.stopping',
  copying: 'chat.list.copying',
};

export interface ChatRowProps {
  placed: PlacedRow;
  /** Measured from the beginning of its group. */
  top: number;
  href: string;
  startOfToday: number;
  worthSaying: WorthSaying;
  /** The automation all chats of this group are runs of. Such a run is called after its time. */
  automation?: string;
  /** The number of this row in its group, and how many rows the group has. */
  position: number;
  size: number;
  current: boolean;
  /** The Tab key comes to this row. */
  reachable: boolean;
  chosen: boolean;
  choosing: boolean;
  menuOpen: boolean;
  renaming: boolean;
  helpers: 'closed' | 'reading' | 'open';
  onRename: (id: string, title: string | undefined) => void;
}

const SECOND = 1000;

function WorkedFor({ startedAt }: { startedAt: number }) {
  const duration = useDuration();
  const took = useServerNow(SECOND) - startedAt;
  return took >= SECOND ? <span className={styles.took}>{duration(took)}</span> : null;
}

/** One chat. What is done with it is caught by the list, which knows the row by `data-chat`. */
export const ChatRow = memo(function ChatRow(props: ChatRowProps) {
  const { placed, top, startOfToday, reachable, renaming, onRename } = props;
  const { id, helper, runOf } = placed;
  const i18n = useI18n();
  const { t, tp } = i18n;
  const row = useChatStore(state => state.rows.get(id));
  const doing = useChatStore(state => state.doing.get(id));
  const said = useChatStore(state => state.said?.places.get(id)?.text);
  const place = {
    top,
    height: placed.height,
    ...(helper || runOf ? { paddingInlineStart: 10 + 16 * (helper?.depth ?? 1) } : {}),
  };
  if (!row) return <li className={styles.row} style={place} aria-hidden />;

  const sign = signOf(row);
  const signText = doing ? t(doingName[doing]) : sign && t(signName[sign]);
  const second = doing ? signText : said ?? secondLineOf(row, props.worthSaying, startOfToday, i18n);
  const whole = doing || said !== undefined ? second : secondLineOf(row, props.worthSaying, startOfToday, i18n, true);
  const isShort = whole !== second;
  const isAtStep = sign === 'working' && !doing && said === undefined && !row.waitsForAutomation;
  const stepSince = isAtStep && typeof row.activity === 'object' ? row.activity.startedAt : undefined;
  const isMeeting = row.source === 'meeting';
  const helpers = row.helpers?.total
    ? isMeeting ? tp('chat.list.members', row.helpers.takePart ?? row.helpers.total) : tp('chat.list.helpers', row.helpers.total)
    : undefined;
  const nameId = `chat-${id}-name`;
  const isRun = !helper && props.automation !== undefined && row.title === props.automation;
  const when = runOf || isRun ? timeWords(runOf ? chatNewsAt(row) : chatTimeOf(row), startOfToday, i18n) : undefined;
  const own = props.choosing ? undefined : quickActionOf(row);
  const className = [
    styles.row,
    props.current && (props.choosing ? styles.opened : styles.current),
    props.chosen && styles.chosen,
    props.menuOpen && styles.menuOpen,
    sign === 'unread' && styles.unread,
  ].filter(Boolean).join(' ');

  return (
    <li
      className={className}
      style={place}
      data-chat={id}
      aria-setsize={props.size}
      aria-posinset={props.position}
      aria-level={helper ? helper.depth + 1 : runOf ? 2 : undefined}
    >
      <a
        className={styles.link}
        href={props.href}
        tabIndex={reachable ? 0 : -1}
        draggable={false}
        aria-current={props.current ? 'page' : undefined}
        aria-labelledby={`${nameId} chat-${id}-sign chat-${id}-second`}
        data-row
      />
      {props.choosing && !helper && !hasNoChatHere(id) && (
        <ChooseBox isChosen={props.chosen} tabIndex={reachable ? 0 : -1} aria-labelledby={nameId} />
      )}
      {renaming
        ? <NameField title={row.title} onEnd={title => onRename(id, title)} />
        : (
          <span id={nameId} className={styles.title} data-part="title" data-whole={runOf ? whole : undefined}>
            {helper ? nameOfHelper(row) : runOf ? `${when} · ${sayWhyFailed(row, i18n)}` : when ?? nameOfRow(row, t)}
          </span>
        )}
      {placed.twoLines && (
        <span className={styles.below}>
          {second && (
            <span id={`chat-${id}-second`} className={styles.second} data-part="second" data-whole={isShort ? whole : undefined}>
              {isShort ? <><span aria-hidden>{second}</span><span className="sr-only">{whole}</span></> : second}
            </span>
          )}
          {stepSince !== undefined && <WorkedFor startedAt={stepSince} />}
          {helpers && (
            <button
              type="button"
              className={`${styles.helpers} ${styles.touchable}`}
              tabIndex={reachable ? 0 : -1}
              aria-expanded={props.helpers !== 'closed'}
              aria-busy={props.helpers === 'reading'}
              aria-label={`${helpers}. ${t(isMeeting ? 'chat.list.showMembers' : 'chat.list.showHelpers', { name: row.title })}`}
              data-part="helpers"
            >
              {helpers}
              <ExpandMoreRounded aria-hidden />
              {props.helpers === 'reading' && <span className={styles.ring} aria-hidden />}
            </button>
          )}
        </span>
      )}
      {!renaming && (
        <span className={`${styles.acts} ${styles.touchable}`}>
          {own && (
            <button
              id={`chat-${id}-quick`}
              type="button"
              className={`${styles.more} ${styles.quick}`}
              tabIndex={reachable ? 0 : -1}
              aria-disabled={doing !== undefined}
              aria-label={t(quick[own].name)}
              aria-labelledby={`chat-${id}-quick ${nameId}`}
              title={t(quick[own].name)}
              data-part={own}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={quick[own].icon} /></svg>
            </button>
          )}
          <button
            type="button"
            className={styles.more}
            tabIndex={reachable ? 0 : -1}
            aria-haspopup="menu"
            aria-expanded={props.menuOpen}
            aria-label={t('chat.list.actionsOf', { name: nameOfRow(row, t) })}
            data-part="more"
          >
            {threeDots}
          </button>
        </span>
      )}
      <span id={`chat-${id}-sign`} className={styles.end}>
        {doing ? <span className={`${styles.ring} ${styles.doing}`} aria-hidden /> : !runOf && sign && signs[sign]}
        {signText && <span className="sr-only">{signText}</span>}
        {!when && !signText && timeOf(row, startOfToday, i18n)}
      </span>
    </li>
  );
});
