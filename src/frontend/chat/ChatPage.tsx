'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore, type CSSProperties } from 'react';
import { useSearchParams } from 'next/navigation';
import { useKeyedState } from '@/frontend/components/Chat/hooks/useKeyedState';
import { CutText, MenuButton } from '@/frontend/components/ui';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { chatNewsAt, machineInId } from '@/shared/types/chatPage';
import { chatAddress } from './addresses';
import { ChatElsewhere } from './ChatElsewhere';
import { MessageBox, type MessageBoxHandle } from './box/MessageBox';
import { useKeyboardHeight } from './box/useKeyboardHeight';
import { messageOf, problemId } from './store';
import { useChatActions, useChatStore } from './store/react';
import { TalkOfChat } from './talk/TalkOfChat';
import type { MessageAction } from './talk/types';
import styles from './ChatPage.module.css';

function onVisibility(callback: () => void) {
  document.addEventListener('visibilitychange', callback);
  return () => document.removeEventListener('visibilitychange', callback);
}

/** Tells the server that the news of the opened chat were seen. */
function useSeen(chatId: string | undefined) {
  const store = useChatActions();
  const newsAt = useChatStore(({ rows }) => {
    const row = chatId === undefined ? undefined : rows.get(chatId);
    return row && chatNewsAt(row);
  });
  const isSeen = useSyncExternalStore(onVisibility, () => document.visibilityState === 'visible', () => false);
  useEffect(() => { if (chatId !== undefined && newsAt && isSeen) void store.markSeen(chatId); }, [store, chatId, newsAt, isSeen]);
}

/** The page of one chat, or the box of a new one. */
export function ChatPage() {
  const address = useSearchParams().get('conversation') ?? undefined;
  const machineId = address && machineInId(address);
  return machineId ? <ChatElsewhere key={address} chatId={address} machineId={machineId} /> : <ChatHere address={address} />;
}

function ChatHere({ address }: { address: string | undefined }) {
  const { t } = useI18n();
  const store = useChatActions();
  const [chatId, setChatId] = useKeyedState(address, address);
  const title = useChatStore(({ rows }) => chatId === undefined ? undefined : rows.get(chatId)?.title);
  const problem = useChatStore(({ problems }) => problems.get(problemId('chat', chatId)));
  const box = useRef<MessageBoxHandle>(null);
  const keyboardHeight = useKeyboardHeight();
  useEffect(() => store.openChat(chatId), [store, chatId]);
  useSeen(chatId);

  const show = useCallback((next: string | undefined) => {
    setChatId(next);
    window.history.replaceState(null, '', chatAddress(next));
  }, [setChatId]);
  const act = useCallback((action: MessageAction, messageId: string) => {
    if (action === 'edit') box.current?.edit(messageId);
    else if (action === 'take-back') box.current?.takeBack(messageId);
    else if (action === 'try-again') box.current?.focus();
    else if (action === 'copy' && chatId !== undefined) {
      const content = messageOf(store.getState(), chatId, messageId)?.content;
      if (typeof content === 'string') void copyText(content);
    }
  }, [store, chatId]);

  return (
    <div className={styles.page} style={{ '--keyboard-height': `${keyboardHeight}px` } as CSSProperties} data-new={chatId === undefined || undefined}>
      <header className={styles.head}>
        <MenuButton />
        {title && <CutText component="h1" variant="h3">{title}</CutText>}
      </header>
      {problem && <p className={styles.problem} role="status">{t(problem.key as TranslationKey)}</p>}
      {chatId === undefined
        ? <h1 className={styles.question}>{t('chat.box.whatToDo')}</h1>
        : <div className={styles.talk}><TalkOfChat chatId={chatId} onAction={act} /></div>}
      <MessageBox ref={box} chatId={chatId} onStarted={show} onNewChat={() => show(undefined)} />
    </div>
  );
}
