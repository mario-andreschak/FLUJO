'use client';

import uniqBy from 'lodash/uniqBy';
import { ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import { troubleOf, type ConversationListItem } from '@/shared/types/chatPage';
import { sayWhyFailed } from '../list/rowFacts';
import { nameOfTrouble } from '../list/TroubleRow';
import { putAway } from '../putAway';
import { useChatActions } from '../store/react';
import { AskCard } from '../talk/cards/Card';

/** So many of them say why. */
const AT_MOST = 3;

/** One card for all chats that could not finish. `rows` are the ones the list has under "Needs you", newest first. */
export function FailedChats({ rows, showAll, onOpenChat }: {
  rows: readonly ConversationListItem[];
  showAll: string;
  onOpenChat: (chatId: string) => void;
}) {
  const i18n = useI18n();
  const { t, tp, formatNumber } = i18n;
  const store = useChatActions();
  const newest = uniqBy(rows, row => troubleOf(row) ?? row.id).slice(0, AT_MOST);

  return (
    <AskCard
      tone="failed"
      title={tp('chat.start.failed', rows.length)}
      buttons={(
        <>
          <QuietButton href={showAll}>{t('chat.start.showAll')}</QuietButton>
          <QuietButton onClick={() => putAway(store, rows.map(({ id }) => id))}>{t('chat.start.putAllAway')}</QuietButton>
        </>
      )}
    >
      <div>
        {newest.map(row => {
          const trouble = troubleOf(row);
          const times = trouble === undefined ? 1 : rows.filter(other => troubleOf(other) === trouble).length;
          return (
            <ItemRow
              key={row.id}
              primary={times > 1 ? nameOfTrouble(row) : nameOfRow(row, t)}
              secondary={[sayWhyFailed(row, i18n), times > 1 && t('chat.list.times', { count: formatNumber(times) })].filter(Boolean).join(' · ')}
              onSelect={() => onOpenChat(row.id)}
            />
          );
        })}
      </div>
    </AskCard>
  );
}
