'use client';

import { useEffect, useMemo, useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatsWithNews } from '@/frontend/utils/chatAddresses';
import { chatNewsAt, countNews, hasNoChatHere, isInChatList, isUnread, type ChatNewsCount } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from './store/react';
import { sayDayOf, useStartOfToday } from './store/timeWords';
import { useAway, type Away } from './visits';
import styles from './Start.module.css';

const PARTS = ['finished', 'waiting', 'failed'] as const;

/** What the chats of the list did in this time. It is counted again when one of those the page knows has changed. */
function useNewsOf({ from, to }: Away): ChatNewsCount | undefined {
  const { ask, newsBetween } = useChatActions();
  const [news, setNews] = useState<ChatNewsCount>();
  const known = useChatStore(({ rows }) => {
    const own = [...rows.values()].filter(row => isInChatList(row, { newsFrom: from, newsTo: to }));
    return own.map(row => `${row.id} ${chatNewsAt(row)} ${isUnread(row)}`).sort().join();
  });
  const elsewhere = useChatStore(({ rows }) => [...rows.values()]
    .filter(row => hasNoChatHere(row.id) && isInChatList(row, { newsFrom: from, newsTo: to })));
  useEffect(() => {
    const closed = new AbortController();
    void ask(() => newsBetween(from, to), { signal: closed.signal }).then(setNews, () => undefined);
    return () => closed.abort();
  }, [ask, newsBetween, from, to, known]);
  return useMemo(() => {
    const more = countNews(elsewhere);
    return news && {
      finished: news.finished + more.finished, waiting: news.waiting + more.waiting,
      failed: news.failed + more.failed, unread: news.unread + more.unread,
    };
  }, [news, elsewhere]);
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
