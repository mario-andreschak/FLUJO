"use client";

import { useEffect, useEffectEvent } from 'react';
import { useRouter } from 'next/navigation';
import { createChatStore } from '@/frontend/chat/store';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { workspaceLocalStorageKey } from '@/frontend/utils/workspaceSelection';
import { createChatNews, type ChatNews } from './chatNews';
import { useNotificationPreferences } from './preferences';

const TELLS = 'flujo-tells-about-chats';
const IN_FRONT = 'flujo-in-front';

const TEXTS: Readonly<Record<ChatNews['state'], TranslationKey>> = {
  'needs-you': 'notifications.needsYou',
  done: 'notifications.done',
  failed: 'notifications.failed',
};

/** Holds a lock until the returned function is called. The browser gives it back by itself when the window goes away. */
function hold(name: string, mode: LockMode, whileHeld: () => (() => void) | void): () => void {
  const over = new AbortController();
  void navigator.locks.request(name, { mode, signal: over.signal }, () => {
    const end = whileHeld();
    return new Promise<void>((resolve) => {
      over.signal.addEventListener('abort', () => {
        end?.();
        resolve();
      });
    });
  }).catch(() => undefined);
  return () => over.abort();
}

function sayWhileInFront(): () => void {
  let leave: (() => void) | undefined;
  const look = () => {
    const isInFront = document.visibilityState === 'visible' && document.hasFocus();
    if (isInFront) leave ??= hold(IN_FRONT, 'shared', () => undefined);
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

/** Of all open windows of a workspace, one follows its chats and tells about them while the person is elsewhere. */
export default function ChatNotifier() {
  const { permission, wanted } = useNotificationPreferences();
  return permission === 'granted' && wanted && 'locks' in navigator ? <Follow /> : null;
}

function Follow() {
  const { t } = useI18n();
  const { sound } = useNotificationPreferences();
  const router = useRouter();

  const tell = useEffectEvent(async (news: ChatNews[]) => {
    if (news.length === 0 || await isAnyWindowInFront()) return;
    for (const { chat, title, state, text } of news) {
      const looks = { body: text || t(TEXTS[state]), tag: chat, renotify: true, icon: '/favicon.ico', silent: !sound };
      const note = new Notification(title, looks);
      note.onclick = () => {
        window.focus();
        router.push(`/chat?conversation=${encodeURIComponent(chat)}`);
        note.close();
      };
    }
  });

  useEffect(() => sayWhileInFront(), []);
  useEffect(() => hold(workspaceLocalStorageKey(TELLS), 'exclusive', () => {
    const store = createChatStore();
    const newsIn = createChatNews();
    const look = () => {
      const { list, rows } = store.getState();
      if (list.loaded) void tell(newsIn(rows.values()));
    };
    const forget = store.subscribe(look);
    const stop = store.start();
    return () => {
      forget();
      stop();
    };
  }), []);

  return null;
}
