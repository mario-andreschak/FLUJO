'use client';

import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatStore } from '../store/react';
import styles from './Above.module.css';

/** Somebody else was chosen while one works: who works finishes first. One that gets no answer hands over at once. */
export function WhoIsNext({ chatId }: { chatId: string }) {
  const { t } = useI18n();
  const { now, next } = useChatStore(({ chats }) => {
    const { run, setup, stopping } = chats.get(chatId) ?? {};
    const by = run?.answeredBy;
    const chosen = setup?.answerer;
    if (!by?.name || !chosen?.id || chosen.kind === 'meeting' || run?.retryAt || stopping) return {};
    /* The words of an agent with memory name it by a word only this chat knows. */
    const isSame = by.kind === chosen.kind && (by.kind === 'memory' ? by.name === chosen.name : by.id === chosen.id);
    return isSame ? {} : { now: by.name, next: chosen.name };
  });
  return now && next && (
    <div role="status" className={styles.alongside}>
      <CutText variant="inherit" lines={2} className={styles.part}>{t('chat.box.takesOver', { now, next })}</CutText>
    </div>
  );
}
