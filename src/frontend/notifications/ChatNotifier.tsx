"use client";

import { useEffect, useEffectEvent } from 'react';
import { useRouter } from 'next/navigation';
import { chatAddress } from '@/frontend/chat/addresses';
import { useChatActions, useChatStore } from '@/frontend/chat/store/react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { waitingWords } from '@/frontend/utils/waitingWords';
import { holdLock } from '@/frontend/utils/windowLock';
import { createChatNews, type ChatNews } from './chatNews';
import { useNotificationPreferences } from './preferences';

const IN_FRONT = 'flujo-in-front';

const TEXTS: Readonly<Record<ChatNews['state'], TranslationKey>> = {
  'needs-you': 'notifications.needsYou',
  done: 'notifications.done',
  failed: 'notifications.failed',
};

function sayWhileInFront(): () => void {
  let leave: (() => void) | undefined;
  const look = () => {
    const isInFront = document.visibilityState === 'visible' && document.hasFocus();
    if (isInFront) leave ??= holdLock(IN_FRONT, 'shared', () => undefined);
    else {
      leave?.();
      leave = undefined;
    }
  };
  look();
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

async function isAnyWindowInFront(): Promise<boolean> {
  const { held = [] } = await navigator.locks.query();
  return held.some(({ name }) => name === IN_FRONT);
}

/** Of all open windows of a workspace, the one that keeps watch tells about the chats while the person is elsewhere. */
export default function ChatNotifier() {
  const { permission, wanted } = useNotificationPreferences();
  const keepsWatch = useChatStore(state => state.keepsWatch);
  return permission === 'granted' && wanted && 'locks' in navigator ? <Tell keepsWatch={keepsWatch} /> : null;
}

function Tell({ keepsWatch }: { keepsWatch: boolean }) {
  const store = useChatActions();
  const { t } = useI18n();
  const { sound } = useNotificationPreferences();
  const router = useRouter();

  const tell = useEffectEvent(async (news: ChatNews[]) => {
    if (news.length === 0 || await isAnyWindowInFront()) return;
    for (const { chat, title, state, asks } of news) {
      const looks = { body: (asks && waitingWords(asks, t)) || t(TEXTS[state]), tag: chat, renotify: true, icon: '/favicon.ico', silent: !sound };
      const note = new Notification(title, looks);
      note.onclick = () => {
        window.focus();
        router.push(chatAddress(chat));
        note.close();
      };
    }
  });

  useEffect(() => sayWhileInFront(), []);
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
