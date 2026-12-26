"use client";

import { useEffect, useEffectEvent } from 'react';
import { useRouter } from 'next/navigation';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { useChatActions, useChatStore } from '@/frontend/chat/store/react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useOpenedChatId } from '@/frontend/hooks/useOpenedChatId';
import type { TranslationKey } from '@/frontend/i18n';
import { nameOfRow, waitingWords } from '@/frontend/utils/waitingWords';
import { holdLock } from '@/frontend/utils/windowLock';
import type { ChatNews } from '@/shared/chat/chatNews';
import { createChatNews } from './chatNews';
import { useNotificationPreferences } from './preferences';

const IN_FRONT = 'flujo-in-front';
const onScreen = (chat: string) => `${IN_FRONT}:${chat}`;

const TEXTS: Readonly<Record<ChatNews['state'], TranslationKey>> = {
  'needs-you': 'notifications.needsYou',
  done: 'notifications.done',
  failed: 'notifications.failed',
};

function sayWhileInFront(name: string): () => void {
  let leave: (() => void) | undefined;
  const look = () => {
    const isInFront = document.visibilityState === 'visible' && document.hasFocus();
    if (isInFront) leave ??= holdLock(name, 'shared', () => undefined);
    else {
      leave?.();
      leave = undefined;
    }
  };
  look();
  // eslint-disable-next-line flujo/person-returns-through-helper -- says whether this window is in front, also when it no longer is
  window.addEventListener('focus', look);
  window.addEventListener('blur', look);
  document.addEventListener('visibilitychange', look);
  return () => {
    window.removeEventListener('focus', look);
    window.removeEventListener('blur', look);
    document.removeEventListener('visibilitychange', look);
    leave?.();
  };
}

async function whatIsInFront(): Promise<ReadonlySet<string | undefined>> {
  const { held = [] } = await navigator.locks.query();
  return new Set(held.map(({ name }) => name));
}

/**
 * Of all open windows of a workspace, the one that keeps watch tells about the chats while the person is elsewhere, or
 * always when they want that, but never about the chat they look at.
 */
export default function ChatNotifier() {
  const { permission, wanted } = useNotificationPreferences();
  const keepsWatch = useChatStore(state => state.keepsWatch);
  return permission === 'granted' && wanted && 'locks' in navigator ? <Tell keepsWatch={keepsWatch} /> : null;
}

function Tell({ keepsWatch }: { keepsWatch: boolean }) {
  const store = useChatActions();
  const i18n = useI18n();
  const { t } = i18n;
  const { sound, always } = useNotificationPreferences();
  const router = useRouter();
  const openedChat = useOpenedChatId();

  const tell = useEffectEvent(async (news: ChatNews[]) => {
    if (news.length === 0) return;
    const inFront = await whatIsInFront();
    for (const { chat, title, state, asks } of news) {
      if (inFront.has(always ? onScreen(chat) : IN_FRONT)) continue;
      const looks = { body: (asks && waitingWords(asks, i18n)) || t(TEXTS[state]), tag: chat, renotify: true, icon: '/favicon.ico', silent: !sound };
      const note = new Notification(nameOfRow({ title, missing: asks?.missing }, t), looks);
      note.onclick = () => {
        window.focus();
        router.push(chatAddress(chat));
        note.close();
      };
    }
  });

  useEffect(() => sayWhileInFront(IN_FRONT), []);
  useEffect(() => openedChat === undefined ? undefined : sayWhileInFront(onScreen(openedChat)), [openedChat]);
  useEffect(() => {
    if (!keepsWatch) return undefined;
    const newsIn = createChatNews();
    let seen: unknown;
    const look = () => {
      const { rows } = store.getState();
      if (rows === seen) return;
      seen = rows;
      void tell(newsIn(rows.values()));
    };
    look();
    return store.subscribe(look);
  }, [keepsWatch, store]);

  return null;
}
