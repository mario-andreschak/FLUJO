'use client';

import { useLayoutEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from 'react';
import FullscreenExitRounded from '@mui/icons-material/FullscreenExitRounded';
import { IconButton, LinearProgress, Tooltip } from '@mui/material';
import { useFixedOriginOffset } from './pulling';
import Spinner from '@/frontend/components/shared/Spinner';
import { CutText, QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsAlone } from '@/frontend/hooks/useIsAlone';
import { useCoversPage } from '@/frontend/hooks/useOnTop';
import { AppFace } from './AppFace';
import { askAgain } from './asking';
import { PhoneBar } from './PhoneViews';
import { foldOnPhone } from './sides';
import { useAppName, useViewName } from './useViewName';
import { ViewMenu, type Way } from './ViewMenu';
import { ViewPlace } from './ViewPlace';
import { changeView, isWaiting, type AppView } from './views';
import styles from './views.module.css';

/** What is out of sight keeps the size it had, so that no app draws itself anew for a place without room. */
function useKeepsSize(frame: RefObject<HTMLElement | null>, isShown: boolean) {
  useLayoutEffect(() => {
    const element = frame.current;
    if (!isShown || !element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      element.style.setProperty('--last-width', `${element.offsetWidth}px`);
      element.style.setProperty('--last-height', `${element.offsetHeight}px`);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [frame, isShown]);
}

/**
 * A view in its place, with a head that names it and holds its menu. Large it covers the page from where it stands. All of
 * this is only said in CSS, so the app in it goes on.
 */
export function StandingView({
  id, view, name: asNamed, isShown = true, isFolded = false, onPhone, hasHead = true, fills = true, grip, buttons, last, ways, instead, className, style, onUse, onPullHead, children,
}: {
  id?: string;
  view: AppView;
  name?: string;
  isShown?: boolean;
  /** Only its head is to be seen. */
  isFolded?: boolean;
  /** It has the whole screen of a phone, with the tabs of these views. */
  onPhone?: readonly AppView[];
  /** False where something else names it, such as its tab. Large it always has one. */
  hasHead?: boolean;
  /** The place says how large it is. Otherwise it is as high as the app asks for. */
  fills?: boolean;
  /** In the head, in front of everything. */
  grip?: ReactNode;
  buttons?: ReactNode;
  /** In the head, behind the menu. */
  last?: ReactNode;
  /** More that can be done with it in this place. */
  ways?: readonly Way[];
  /** Why its app cannot be here now. */
  instead?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Somebody uses it, with the pointer or the keyboard. */
  onUse?: () => void;
  onPullHead?: (event: PointerEvent<HTMLElement>) => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const nameOf = useViewName();
  const appNameOf = useAppName();
  const name = asNamed ?? nameOf(view);
  const frame = useRef<HTMLElement>(null);
  const isLarge = view.isLarge === true && isShown && !onPhone;
  const covers = isLarge || onPhone !== undefined && isShown;
  const makeSmall = () => changeView(view.id, { isLarge: false });
  useCoversPage(covers, onPhone ? foldOnPhone : makeSmall);
  useIsAlone(frame, covers);
  const origin = useFixedOriginOffset(frame, covers);
  useKeepsSize(frame, isShown && !isFolded && !covers);
  return (
    <section
      ref={frame}
      id={id}
      aria-label={name}
      className={className ? `${styles.standing} ${className}` : styles.standing}
      data-fills={fills || undefined}
      data-away={!isShown || undefined}
      data-instead={instead !== undefined || undefined}
      data-folded={isFolded && !isLarge || undefined}
      data-fullscreen={covers || undefined}
      style={covers ? { ...style, left: -origin.x, top: -origin.y } : style}
      onPointerDownCapture={onUse}
      onFocusCapture={onUse}
      {...(covers ? { role: 'dialog', 'aria-modal': true, tabIndex: -1 } : {})}
    >
      {onPhone && isShown && <PhoneBar tabs={onPhone} shown={view} />}
      {(hasHead && !onPhone || isLarge) && (
        <header className={styles.head} onPointerDown={isLarge ? undefined : onPullHead} data-pulled={onPullHead !== undefined && !isLarge || undefined}>
          {!isLarge && grip}
          <Tooltip title={t('chat.app.sandboxHelp')}><span><AppFace app={view.serverName} size={22} /></span></Tooltip>
          <CutText className={styles.name}>{name}</CutText>
          {isLarge
            ? <IconButton size="small" aria-label={t('views.small')} onClick={makeSmall}><FullscreenExitRounded fontSize="small" /></IconButton>
            : buttons}
          <ViewMenu view={view} ways={ways} />
          {last}
        </header>
      )}
      {view.news && (
        <div className={styles.news} role="status">
          <span>{t('views.newer')}</span>
          <QuietButton size="small" onClick={() => changeView(view.id, { ...view.news, news: undefined })}>{t('views.showNewer')}</QuietButton>
        </div>
      )}
      {view.failure !== undefined && (
        <div className={styles.news} role="alert">
          <div><Reason says={t('views.choose.failed', { app: appNameOf(view) })}>{view.failure}</Reason></div>
          {view.ask && <QuietButton size="small" onClick={() => void askAgain(view.id)}>{t('common.tryAgain')}</QuietButton>}
          <QuietButton size="small" onClick={() => changeView(view.id, { failure: undefined })}>{t('views.hide')}</QuietButton>
        </div>
      )}
      {instead !== undefined && <div className={styles.coming}>{instead}</div>}
      {isShown && !instead && isWaiting(view) && <div className={styles.coming}><Spinner />{view.working?.says !== undefined && <p>{view.working.says}</p>}</div>}
      {view.working && !isWaiting(view) && <div className={styles.working} role="status" aria-label={view.working.says ?? t('common.loading')}><LinearProgress /></div>}
      <ViewPlace view={view.id} isShown={isShown && !instead && (!isFolded || isLarge)} />
      {children}
    </section>
  );
}
