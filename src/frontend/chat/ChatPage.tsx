'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import { CutText, MenuButton } from '@/frontend/components/ui';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { chatNewsAt } from '@/shared/types/chatPage';
import { messageOf, problemId } from './store';
import { useChatActions, useChatStore } from './store/react';
import { TalkOfChat } from './talk/TalkOfChat';
import type { MessageAction } from './talk/types';
import styles from './ChatPage.module.css';

function onVisibility(callback: () => void) {
  document.addEventListener('visibilitychange', callback);
  return () => document.removeEventListener('visibilitychange', callback);
}

/** Without a title until it is known. */
function Head({ title }: { title?: string }) {
  return (
    <header className={styles.head}>
      <MenuButton />
      {title && <CutText component="h1" variant="h3">{title}</CutText>}
    </header>
  );
}

function OpenedChat({ chatId }: { chatId: string }) {
  const { t } = useI18n();
  const store = useChatActions();
  const title = useChatStore(state => state.rows.get(chatId)?.title);
  const problem = useChatStore(state => state.problems.get(problemId('chat', chatId)));
  const newsAt = useChatStore(state => {
    const row = state.rows.get(chatId);
    return row && chatNewsAt(row);
  });
  const isSeen = useSyncExternalStore(onVisibility, () => document.visibilityState === 'visible', () => false);

  useEffect(() => store.openChat(chatId), [store, chatId]);
  useEffect(() => { if (newsAt && isSeen) void store.markSeen(chatId); }, [store, chatId, newsAt, isSeen]);

  const act = useCallback((action: MessageAction, messageId: string) => {
    const content = messageOf(store.getState(), chatId, messageId)?.content;
    if (action === 'copy' && typeof content === 'string') void copyText(content);
  }, [store, chatId]);

  return (
    <>
      <Head title={title} />
      {problem && <p className={styles.problem} role="status">{t(problem.key as TranslationKey)}</p>}
      <div className={styles.talk}><TalkOfChat chatId={chatId} onAction={act} /></div>
    </>
  );
}

/** The page of one chat, or of a new one. */
export function ChatPage() {
  const { t } = useI18n();
  const chatId = useSearchParams().get('conversation');
  return (
    <div className={styles.page}>
      {chatId ? <OpenedChat key={chatId} chatId={chatId} /> : <Head title={t('chat.list.new')} />}
    </div>
  );
}
