'use client';

import { Typography } from '@mui/material';
import { ItemRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import { chatNewsAt, isInChatList } from '@/shared/types/chatPage';
import { secondLineOf, timeOf } from './list/rowFacts';
import { useChatStore } from './store/react';
import { useStartOfToday } from './store/timeWords';
import styles from './Start.module.css';

/** As many as fit on the page. All of them stand in the list beside it. */
const AT_MOST = 8;

/** What Start is for somebody who may only look: what the others wrote about last. */
export function LatestChats({ onOpenChat }: { onOpenChat: (chatId: string) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const today = useStartOfToday();
  const isLoaded = useChatStore(({ list }) => list.loaded);
  const rows = useChatStore(state => state.rows);
  const latest = [...rows.values()]
    .filter(row => isInChatList(row, {}))
    .sort((a, b) => chatNewsAt(b) - chatNewsAt(a))
    .slice(0, AT_MOST);
  if (isLoaded && !latest.length) return <Typography color="textSecondary" align="center">{t('chat.start.noChatsYet')}</Typography>;
  return (
    <div role="group" aria-label={t('chat.start.latestOfTeam')} className={styles.latest}>
      {latest.map(row => (
        <ItemRow
          key={row.id}
          roomy
          primary={nameOfRow(row, t)}
          secondary={secondLineOf(row, { folder: true, archived: false }, today, i18n, true)}
          state={<Typography component="span" variant="body2" color="textSecondary">{timeOf(row, today, i18n)}</Typography>}
          onSelect={() => onOpenChat(row.id)}
        />
      ))}
    </div>
  );
}
