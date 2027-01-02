'use client';

import { NEW_CHAT } from '@/frontend/chat/store';
import { useChatActions, useChatStore } from '@/frontend/chat/store/react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';

/** What the chat of a view is called. Nothing without one, and while it is not known. */
export function useChatOfView(chatId: string | undefined): string | undefined {
  const { t } = useI18n();
  const { rowOf } = useChatActions();
  const known = useChatStore(({ rows }) => chatId === undefined ? undefined : rows.get(chatId)?.title);
  const isAsked = chatId !== undefined && chatId !== NEW_CHAT && known === undefined;
  const { value } = useReading(isAsked ? chatId : null, rowOf);
  return chatId === NEW_CHAT ? t('views.give.new') : known ?? value?.title;
}
