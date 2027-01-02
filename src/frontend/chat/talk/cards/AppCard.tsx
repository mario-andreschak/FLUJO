'use client';

import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import CloseRounded from '@mui/icons-material/CloseRounded';
import FullscreenRounded from '@mui/icons-material/FullscreenRounded';
import { IconButton } from '@mui/material';
import { arriveInCard, isOfMessage, openInTalk, viewOfResult } from '@/frontend/appViews/results';
import { putBeside, showOnSide } from '@/frontend/appViews/sides';
import { StandingView } from '@/frontend/appViews/StandingView';
import { useAppViews } from '@/frontend/appViews/useAppViews';
import { useViewName } from '@/frontend/appViews/useViewName';
import { changeView, closeView } from '@/frontend/appViews/views';
import { showWindow } from '@/frontend/appViews/windowPlace';
import { CutText, Face, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { useOpenChat } from '@/frontend/hooks/useOpenChat';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { NEW_CHAT } from '../../store';
import type { TalkStep } from '../types';
import styles from './Cards.module.css';

/**
 * The view of an app. One that comes while the person looks opens by itself, unless they want to be asked in the
 * settings or it stands beside the chat already. An older one opens on demand.
 */
export function AppCard({ chatId, message, step, isNew }: {
  chatId: string;
  message: FlujoChatMessage;
  step: TalkStep;
  isNew: boolean;
}) {
  const { t } = useI18n();
  const nameOf = useViewName();
  const isPhone = useIsSmallWindow();
  const openChat = useOpenChat();
  const { settings, settingsHydrated } = useStorage();
  const opens = isNew && settingsHydrated !== false && !settings?.mcp?.requireAppLaunchClick;
  const asked = useMemo(() => viewOfResult(chatId, message, step), [chatId, message, step]);
  const view = useAppViews(({ views }) => views.find(one => isOfMessage(one, chatId, message.id) || one.news !== undefined && isOfMessage(one.news, chatId, message.id)));
  const before = useRef(message.id);

  const arrive = useEffectEvent(() => {
    if (asked) arriveInCard(chatId, asked, { before: before.current, opens });
    before.current = message.id;
  });
  useEffect(() => arrive(), [message.id, opens]);

  if (!asked) return null;
  const name = nameOf(asked);
  const isElsewhere = view?.chatId !== undefined && view.chatId !== chatId;
  const show = () => {
    if (!view) return;
    if (view.spot === 'window') showWindow(view.id);
    else showOnSide(view.id);
    if (isElsewhere && view.spot !== 'window') openChat(view.chatId === NEW_CHAT ? undefined : view.chatId);
  };
  if (view?.spot === 'talk') {
    return (
      <StandingView
        view={view}
        fills={false}
        className={styles.app}
        buttons={isPhone ? (
          <>
            <IconButton size="small" aria-label={t('views.large')} onClick={() => changeView(view.id, { isLarge: true })}><FullscreenRounded fontSize="small" /></IconButton>
            <IconButton size="small" aria-label={t('views.hide')} onClick={() => void closeView(view.id)}><CloseRounded fontSize="small" /></IconButton>
          </>
        ) : (
          <>
            <QuietButton size="small" onClick={() => void putBeside(view.id)}>{t('views.place.beside')}</QuietButton>
            <QuietButton size="small" onClick={() => void closeView(view.id)}>{t('views.hide')}</QuietButton>
          </>
        )}
      />
    );
  }
  return (
    <div className={`${styles.app} ${styles.appLine}`} role="group" aria-label={name}>
      <Face name={name} isThing size={22} />
      <CutText className={styles.appName}>{name}</CutText>
      {view ? (
        <>
          <span className={styles.side}>{t(view.spot === 'window' ? 'views.shown.window' : isElsewhere ? 'views.shown.elsewhere' : 'views.shown.beside')}</span>
          <QuietButton size="small" onClick={show}>{t('views.show')}</QuietButton>
        </>
      ) : <QuietButton size="small" onClick={() => openInTalk(asked)}>{t('views.open')}</QuietButton>}
    </div>
  );
}
