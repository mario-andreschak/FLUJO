'use client';

import isEqual from 'lodash/isEqual';
import { ItemRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatGroupOf, compareChats, isInChatList, isUnread, type ConversationListItem } from '@/shared/types/chatPage';
import { useFocusIsHere, useHeld, usePointerIsHere } from './list/useHeld';
import type { ChatPageState } from './store';
import { useChatStore } from './store/react';
import styles from './Start.module.css';

const AT_MOST = 3;

const newAnswers = ({ rows }: ChatPageState): ConversationListItem[] =>
  [...rows.values()].filter(row => chatGroupOf(row) === 'automations' && isUnread(row) && isInChatList(row, {})).sort(compareChats).slice(0, AT_MOST);

/** What the automations came to since the person looked last. The list has them all. */
export function NewAnswers({ onOpenChat }: { onOpenChat: (chatId: string) => void }) {
  const { t } = useI18n();
  const pointer = usePointerIsHere();
  const focus = useFocusIsHere();
  const answers = useHeld(useChatStore(newAnswers), {
    held: pointer.isHere || focus.isHere, hold: (shown, next) => shown.length ? shown : next, isSame: isEqual,
  });
  if (!answers.length) return null;
  return (
    <section aria-label={t('chat.start.newAnswers')} className={styles.goesOn} {...pointer.handlers} {...focus.handlers}>
      {answers.map(({ id, title, automation }) => (
        <ItemRow key={id} primary={title} secondary={<span className={styles.answer}>{automation?.answer}</span>} onSelect={() => onOpenChat(id)} />
      ))}
    </section>
  );
}
