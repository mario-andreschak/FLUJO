'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { MessageBox, type MessageBoxHandle } from './box/MessageBox';
import { useKeyboardHeight } from './box/useKeyboardHeight';
import type { TranslationKey } from '@/frontend/i18n';
import { problemId, type ChatStore } from './store';
import { ChatStoreProvider, useChatActions, useChatStore } from './store/react';
import { TalkOfChat } from './talk/TalkOfChat';
import type { MessageAction } from './talk/types';
import styles from './ChatPage.module.css';

const addressOf = (chatId: string | undefined) =>
  withWorkspaceUrl(chatId === undefined ? '/chat/new' : `/chat/new?conversation=${encodeURIComponent(chatId)}`);

function OpenedChat({ first }: { first: string | undefined }) {
  const { t } = useI18n();
  const store = useChatActions();
  const [chatId, setChatId] = useState(first);
  const problem = useChatStore(state => state.problems.get(problemId('chat', chatId)));
  const box = useRef<MessageBoxHandle>(null);
  const keyboardHeight = useKeyboardHeight();
  useEffect(() => store.openChat(chatId), [store, chatId]);

  const show = useCallback((next: string | undefined) => {
    setChatId(next);
    window.history.replaceState(null, '', addressOf(next));
  }, []);
  const act = useCallback((action: MessageAction, messageId: string) => {
    if (action === 'edit') box.current?.edit(messageId);
    else if (action === 'take-back') box.current?.takeBack(messageId);
    else if (action === 'try-again') box.current?.focus();
  }, []);

  return (
    <div className={styles.page} style={{ '--keyboard-height': `${keyboardHeight}px` } as CSSProperties} data-new={chatId === undefined || undefined}>
      {problem && <p className={styles.problem} role="status">{t(problem.key as TranslationKey)}</p>}
      {chatId === undefined
        ? <h1 className={styles.question}>{t('chat.box.whatToDo')}</h1>
        : <div className={styles.talk}><TalkOfChat chatId={chatId} onAction={act} /></div>}
      <MessageBox ref={box} chatId={chatId} onStarted={show} onNewChat={() => show(undefined)} />
    </div>
  );
}

/** One chat, or the box of a new one. */
export function ChatPage({ chatId, create }: { chatId?: string; create?: () => ChatStore }) {
  return (
    <ChatStoreProvider create={create}>
      <OpenedChat first={chatId} />
    </ChatStoreProvider>
  );
}
