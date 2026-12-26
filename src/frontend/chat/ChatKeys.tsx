'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import KeyList from '@/frontend/components/shared/KeyList';
import { Sheet, useFrame } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isInField, isShortcut } from '@/frontend/utils/keyboard';
import { MESSAGE_FIELD } from '@/frontend/utils/messageField';
import { CHAT_SEARCH, type ListView } from './list';

/**
 * The keys that work on every page, the ones people know from ChatGPT and Claude: a new chat, the search, and the list
 * of all keys. Whoever is there already leaves the key to the browser, which has a use of its own for it.
 */
export function ChatKeys({ view: { text, setText }, isStart, onNewChat }: { view: ListView; isStart: boolean; onNewChat: () => void }) {
  const { t } = useI18n();
  const frame = useFrame();
  const isLookOnly = useIsLookOnly();
  const [isOpen, setIsOpen] = useState(false);

  const search = () => {
    if (frame?.column === 'narrow') frame.setNarrow(false);
    if (frame?.column === 'away') frame.openColumn();
    setText(text ?? '');
    document.getElementById(CHAT_SEARCH)?.focus();
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || document.activeElement?.closest('[aria-modal="true"]')) return;
    const at = document.activeElement?.id;
    const act = isShortcut(event, 'o', true) && !isLookOnly && !(isStart && at === MESSAGE_FIELD) ? onNewChat
      : isShortcut(event, 'k') && at !== CHAT_SEARCH ? search
        : isShortcut(event, '/') || (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey && !isInField(event.target)) ? () => setIsOpen(true)
          : undefined;
    if (!act) return;
    event.preventDefault();
    act();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);

  return <Sheet open={isOpen} title={t('keys.title')} onClose={() => setIsOpen(false)}><KeyList /></Sheet>;
}
