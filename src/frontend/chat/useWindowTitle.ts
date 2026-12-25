import { useEffect } from 'react';
import { nameOfPage } from '@/frontend/components/ui/places';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsVisible } from '@/frontend/hooks/useIsVisible';
import { useChatStore } from './store/react';

/** The title of the window says how many chats need the person, and what is open. */
export function useWindowTitle({ pathname, openedChat, waiting }: {
  pathname: string;
  openedChat?: string;
  waiting: number;
}): void {
  const { t, formatNumber } = useI18n();
  const isVisible = useIsVisible();
  const keepsWatch = useChatStore(state => state.keepsWatch);
  const chat = useChatStore(({ rows }) => openedChat === undefined ? undefined : rows.get(openedChat)?.title);
  const page = openedChat === undefined ? nameOfPage(pathname) : undefined;
  const name = [chat ?? (page && t(page)), 'FLUJO'].filter(Boolean).join(' · ');
  const title = waiting && (isVisible || keepsWatch) ? `(${formatNumber(waiting)}) ${name}` : name;
  useEffect(() => { document.title = title; }, [title]);
}
