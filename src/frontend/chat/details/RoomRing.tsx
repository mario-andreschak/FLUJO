'use client';

import { IconButton, Tooltip } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../store/react';
import { useDetails } from './place';
import styles from './RoomRing.module.css';

const NEARLY_FULL = 0.8;

/** How full the memory of the AI is for this chat. Nothing while nobody knows it. */
export function RoomRing({ chatId }: { chatId: string }) {
  const { t, formatNumber } = useI18n();
  const { open } = useDetails();
  const room = useChatStore(state => state.chats.get(chatId)?.room);
  if (!room) return null;
  const share = Math.min(1, room.used / room.total);
  const percent = formatNumber(share, { style: 'percent' });
  const isNearlyFull = share >= NEARLY_FULL;
  const says = [
    t('chat.head.room', { used: formatNumber(room.used), total: formatNumber(room.total), share: percent }),
    ...(isNearlyFull ? [t('chat.head.roomEnds')] : []),
  ].join(' ');
  return (
    <Tooltip title={says}>
      <IconButton className={styles.ring} aria-label={says} onClick={() => open({ part: 'ai' })}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" />
          <circle cx="10" cy="10" r="7.5" pathLength="100" strokeDasharray={`${share * 100} 100`} />
        </svg>
        {isNearlyFull && <span>{percent}</span>}
      </IconButton>
    </Tooltip>
  );
}
