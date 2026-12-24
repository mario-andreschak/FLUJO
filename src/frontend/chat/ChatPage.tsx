'use client';

import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { MessageBox } from './box/MessageBox';
import { useKeyboardHeight } from './box/useKeyboardHeight';
import type { ChatStore } from './store';
import { ChatStoreProvider, useChatActions } from './store/react';
import { TalkOfChat } from './talk/TalkOfChat';
import type { MessageAction } from './talk/types';
import styles from './ChatPage.module.css';

const addressOf = (chatId: string | undefined) =>
  withWorkspaceUrl(chatId === undefined ? '/chat/new' : `/chat/new?conversation=${encodeURIComponent(chatId)}`);

function OpenedChat({ first }: { first: string | undefined }) {
  const { t } = useI18n();
  const store = useChatActions();
  const [chatId, setChatId] = useState(first);
  const keyboardHeight = useKeyboardHeight();
  useEffect(() => store.openChat(chatId), [store, chatId]);

  const show = useCallback((next: string | undefined) => {
    setChatId(next);
    window.history.replaceState(null, '', addressOf(next));
  }, []);
  const act = useCallback((action: MessageAction, messageId: string) => {
    if (action === 'edit' && chatId !== undefined) void store.editMessage(chatId, messageId);
  }, [store, chatId]);

  return (
    <div className={styles.page} style={{ '--keyboard-height': `${keyboardHeight}px` } as CSSProperties} data-new={chatId === undefined || undefined}>
      {chatId === undefined
        ? <h1 className={styles.question}>{t('chat.box.whatToDo')}</h1>
        : <div className={styles.talk}><TalkOfChat chatId={chatId} onAction={act} /></div>}
      <MessageBox chatId={chatId} onStarted={show} onNewChat={() => show(undefined)} />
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
