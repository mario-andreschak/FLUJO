import { memo, useId } from 'react';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatNewsAt, type ConversationListItem } from '@/shared/types/chatPage';
import { useChatStore } from '../store/react';
import { timeWords } from '../store/timeWords';
import type { PlacedRow } from './listLayout';
import { sayWhyFailed } from './rowFacts';
import styles from './ChatList.module.css';

/** What fails again and again: an automation, or an agent that works in the background. */
export const nameOfTrouble = ({ plannedExecutionId, agentName, title }: ConversationListItem): string =>
  plannedExecutionId ? title : agentName ?? title;

export interface TroubleRowProps {
  placed: PlacedRow & { runs: readonly string[] };
  top: number;
  startOfToday: number;
  position: number;
  size: number;
  /** One of its chats is the opened one, and the row is not opened to it. */
  current: boolean;
  reachable: boolean;
  chosen: boolean;
  choosing: boolean;
  menuOpen: boolean;
  open: boolean;
}

/** Several chats that could not finish, all of one automation or one agent. Like every row, the list knows it by `data-chat`. */
export const TroubleRow = memo(function TroubleRow({ placed, top, startOfToday, reachable, ...props }: TroubleRowProps) {
  const { id, runs, height } = placed;
  const words = useId();
  const i18n = useI18n();
  const { t, formatNumber } = i18n;
  const rows = useChatStore(state => runs.flatMap(run => state.rows.get(run) ?? []));
  if (!rows.length) return <li className={styles.row} style={{ top, height }} aria-hidden />;

  const [newest] = rows;
  const name = nameOfTrouble(newest);
  const times = t('chat.list.times', { count: formatNumber(runs.length) });
  const tabIndex = reachable ? 0 : -1;
  const className = [
    styles.row,
    props.current && (props.choosing ? styles.opened : styles.current),
    props.chosen && styles.chosen,
    props.menuOpen && styles.menuOpen,
  ].filter(Boolean).join(' ');

  return (
    <li className={className} style={{ top, height }} data-chat={id} aria-setsize={props.size} aria-posinset={props.position}>
      <button
        type="button"
        className={styles.link}
        tabIndex={tabIndex}
        aria-expanded={props.open}
        aria-label={t('chat.list.showRuns', { name })}
        aria-describedby={`${words}-second ${words}-times ${words}-end`}
        data-part="runs"
        data-row
      />
      {props.choosing && (
        <input
          type="checkbox"
          className={`${styles.checkbox} ${styles.touchable}`}
          checked={props.chosen}
          readOnly
          tabIndex={tabIndex}
          aria-label={name}
          data-part="check"
        />
      )}
      <span className={styles.title} data-part="title">{name}</span>
      <span className={styles.below}>
        <span id={`${words}-second`} className={styles.second} data-part="second" data-whole={sayWhyFailed(newest, i18n, true)}>
          {sayWhyFailed(newest, i18n)}
        </span>
        <span id={`${words}-times`} className={styles.times} data-open={props.open || undefined}>
          {times}
          <ExpandMoreRounded aria-hidden />
        </span>
      </span>
      <button
        type="button"
        className={`${styles.more} ${styles.touchable}`}
        tabIndex={tabIndex}
        aria-haspopup="menu"
        aria-expanded={props.menuOpen}
        aria-label={t('chat.list.actionsOf', { name })}
        data-part="more"
      >
        <MoreHorizRounded aria-hidden />
      </button>
      <span id={`${words}-end`} className={styles.end}>
        {t('chat.list.since', { time: timeWords(Math.min(...rows.map(chatNewsAt)), startOfToday, i18n) })}
        <span className={`${styles.mark} ${styles.markFailed}`} aria-hidden>!</span>
        <span className="sr-only">{t('chat.list.state.failed')}</span>
      </span>
    </li>
  );
});
