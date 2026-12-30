'use client';

import { useEffect, useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatsWithNews } from '@/frontend/utils/chatAddresses';
import type { ChatNewsCount } from '@/shared/types/chatPage';
import { useChatActions } from './store/react';
import { sayDayOf, useStartOfToday } from './store/timeWords';
import { useAway, type Away } from './visits';
import styles from './Start.module.css';

const PARTS = ['finished', 'waiting', 'failed'] as const;

/** What the chats of the list did in this time. It is counted again when one of those the page knows has changed. */
function useNewsOf({ from, to }: Away): ChatNewsCount | undefined {
  const { followNews } = useChatActions();
  const [news, setNews] = useState<ChatNewsCount>();
  useEffect(() => followNews(from, to, setNews), [followNews, from, to]);
  return news;
}

function News({ away }: { away: Away }) {
  const { t, tp, formatDay, formatNearTime } = useI18n();
  const today = useStartOfToday();
  const news = useNewsOf(away);
  if (!news?.unread) return null;
  const parts = PARTS.flatMap(part => news[part] ? [tp(`chat.since.${part}`, news[part])] : []);
  return (
    <QuietButton size="small" className={styles.since} href={chatsWithNews(away)}>
      {`${sayDayOf(away.from, today, { t, formatDay, formatNearTime })}: ${parts.join(', ')}`}
    </QuietButton>
  );
}

/** In one line what happened while the person was away, until all of it was seen. It leads to exactly these chats. */
export function SinceLastVisit() {
  const away = useAway();
  return away && <News away={away} />;
}
