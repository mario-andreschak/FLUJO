'use client';

import { useCallback, useLayoutEffect, useRef, useState, type ComponentType, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useMediaQuery } from '@mui/material';
import ViewSidebarOutlined from '@mui/icons-material/ViewSidebarOutlined';
import { QuietButton } from '@/frontend/components/ui';
import { offerToastPlace } from '@/frontend/components/ui/toastPlace';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { OnTop } from '@/frontend/hooks/useOnTop';
import { lazyOptional } from '@/frontend/lazy';
import { useChatStore } from '../store/react';
import { DetailsHead, PANE_ID, tabId } from './DetailsHead';
import { COVERS_TALK, LIES_OVER_TALK, useDetails, type DetailsItem, type DetailsPart } from './place';
import { Resizer } from './Resizer';
import type { ItemProps, PartProps, TalkForDetails } from './types';
import styles from './Details.module.css';

const PANEL_ID = 'chat-details';

function Loading() {
  const { t } = useI18n();
  return <p className={styles.quiet}>{t('chat.details.loading')}</p>;
}

const options = (name: string) => ({ name, fallback: () => <Loading /> });

const parts: Record<Exclude<DetailsPart, 'apps'>, ComponentType<PartProps>> = {
  progress: lazyOptional(() => import('./progress/Progress'), options('DetailsProgress')),
  files: lazyOptional(() => import('./files/Files'), options('DetailsFiles')),
  steps: lazyOptional(() => import('./steps/Steps'), options('DetailsSteps')),
  ai: lazyOptional(() => import('./requests/Requests'), options('DetailsRequests')),
};

const Apps = lazyOptional(() => import('./Apps'), options('DetailsApps'));

const items: Record<Exclude<DetailsItem['kind'], 'chat'>, ComponentType<ItemProps>> = {
  team: lazyOptional(() => import('./progress/TeamDetails'), options('DetailsTeam')),
  workflow: lazyOptional(() => import('./progress/WorkflowDetails'), options('DetailsWorkflow')),
  map: lazyOptional(() => import('./progress/ConnectedChats'), options('DetailsConnected')),
  file: lazyOptional(() => import('./files/FileChanges'), options('DetailsFile')),
  request: lazyOptional(() => import('./requests/RequestDetails'), options('DetailsRequest')),
};

function OpenedItem({ item, chatId, talk }: PartProps & { item: DetailsItem }) {
  if (item.kind === 'chat') return talk.renderChat(item.id);
  const Item = items[item.kind];
  return <Item chatId={item.chat ?? chatId} id={item.id} />;
}

/** Items that fill the panel to its edges and scroll by themselves. */
const fills: ReadonlySet<DetailsItem['kind']> = new Set(['chat']);

/** The keyboard follows what is shown: into the panel, to what was opened, and back to where the person came from. */
function useFocus(panel: { current: HTMLElement | null }, coversTalk: boolean) {
  const { isOpen, path, part, call } = useDetails();
  const opener = useRef<Element | null>(null);
  const lastInPart = useRef<HTMLElement | null>(null);
  const before = useRef({ isOpen: false, depth: 0, part });

  useLayoutEffect(() => {
    const was = before.current;
    before.current = { isOpen, depth: path.length, part };
    const { activeElement } = document;
    const isInside = panel.current?.contains(activeElement) ?? false;
    const focus = (element: Element | null | undefined) => {
      if (element instanceof HTMLElement && element.isConnected) element.focus({ preventScroll: true });
    };
    if (isOpen && !was.isOpen) opener.current = activeElement;
    if (!isOpen) {
      if (!was.isOpen || !(isInside || activeElement === document.body)) return;
      const { current } = opener;
      focus(current?.isConnected && current !== document.body ? current : document.querySelector(`[aria-controls="${PANEL_ID}"]`));
    } else if (was.isOpen && was.part === part && path.length === 0 && was.depth > 0) {
      focus(lastInPart.current?.isConnected ? lastInPart.current : panel.current);
    } else if (was.isOpen && path.length !== was.depth && was.part === part) {
      focus(panel.current?.querySelector('[data-way-back]'));
    }
  }, [panel, isOpen, path.length, part]);

  useLayoutEffect(() => {
    if (isOpen && (call || coversTalk) && !panel.current?.contains(document.activeElement)) {
      panel.current?.focus({ preventScroll: true });
    }
  }, [panel, isOpen, call, coversTalk]);

  return useCallback((element: HTMLElement) => { lastInPart.current = element; }, []);
}

function Panel({ chatId, talk, coversTalk, page }: PartProps & {
  coversTalk: boolean;
  page: { current: HTMLDivElement | null };
}) {
  const { t } = useI18n();
  const { isOpen, part, path, apps, back, close } = useDetails();
  /** The server knows a chat from its first message on. */
  const isOnItsWay = useChatStore(({ chats }) => {
    const chat = chats.get(chatId);
    return chat !== undefined && !chat.pages.length && chat.outbox.length > 0;
  });
  const panel = useRef<HTMLElement>(null);
  const liesOverTalk = useMediaQuery(LIES_OVER_TALK);
  const rememberFocus = useFocus(panel, coversTalk);
  const item = path.at(-1);
  const Part = part === 'apps' ? undefined : parts[part];
  /** App views stay alive from the first time somebody looks at them. */
  const showsApps = isOpen && part === 'apps';
  const [keepsApps, setKeepsApps] = useState(showsApps);
  if (showsApps && !keepsApps) setKeepsApps(true);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    if (item) back();
    else close();
  };

  return (
    <aside
      ref={panel}
      id={PANEL_ID}
      aria-label={t('chat.details.title')}
      hidden={!isOpen}
      tabIndex={-1}
      className={styles.panel}
      onKeyDown={onKeyDown}
    >
      {isOpen && liesOverTalk && (
        <>
          <OnTop close={close} />
          {path.map((opened, depth) => <OnTop key={`${depth} ${opened.kind} ${opened.id}`} close={back} />)}
        </>
      )}
      <Resizer page={page} />
      <DetailsHead />
      {isOpen && item && (
        <div className={fills.has(item.kind) ? `${styles.pane} ${styles.filled}` : styles.pane}>
          <OpenedItem key={`${item.kind} ${item.id}`} item={item} chatId={chatId} talk={talk} />
        </div>
      )}
      {isOpen && Part && (
        <div
          key={part}
          id={PANE_ID}
          role="tabpanel"
          aria-labelledby={tabId(part)}
          tabIndex={0}
          hidden={item !== undefined}
          className={styles.pane}
          onFocus={event => rememberFocus(event.target)}
        >
          {isOnItsWay ? <Loading /> : <Part chatId={chatId} talk={talk} />}
        </div>
      )}
      {keepsApps && apps.length > 0 && (
        <div
          id={part === 'apps' ? PANE_ID : undefined}
          role="tabpanel"
          aria-labelledby={tabId('apps')}
          hidden={!showsApps}
          className={`${styles.pane} ${styles.filled}`}
        >
          <Apps chatId={chatId} />
        </div>
      )}
      {isOpen && <div ref={offerToastPlace} />}
    </aside>
  );
}

/**
 * The talk with the panel of its details: beside it where there is room, over it on smaller windows, and as a page of
 * its own on a phone. Nothing in either of the two starts anew when the size of the window changes.
 */
export function WithDetails({ chatId, talk, children }: {
  /** Without a chat there are no details of it. */
  chatId: string | undefined;
  talk: TalkForDetails;
  children: ReactNode;
}) {
  const { isOpen, width, close } = useDetails();
  const page = useRef<HTMLDivElement>(null);
  const coversTalk = useMediaQuery(COVERS_TALK);
  useLayoutEffect(() => page.current?.style.setProperty('--details-width', `${width}px`), [width]);
  const isCovered = chatId !== undefined && isOpen && coversTalk;
  const giveRoomToFocus = ({ target }: FocusEvent<HTMLElement>) => {
    const panel = page.current?.querySelector(`#${PANEL_ID}:not([hidden])`)?.getBoundingClientRect();
    const place = target.getBoundingClientRect();
    if (panel && place.width > 0 && place.left >= panel.left && place.left < panel.right) close();
  };
  const closeFromTalk = ({ target, currentTarget }: MouseEvent) => { if (isCovered && target === currentTarget) close(); };
  return (
    <div ref={page} className={styles.page} onClick={closeFromTalk}>
      <div className={styles.talk} inert={isCovered} onFocus={giveRoomToFocus}>{children}</div>
      {chatId !== undefined && <Panel key={chatId} chatId={chatId} talk={talk} coversTalk={coversTalk} page={page} />}
    </div>
  );
}

/** Opens and closes the panel. It stands in the head of the chat. */
export function DetailsButton() {
  const { t } = useI18n();
  const { isOpen, open, close } = useDetails();
  return (
    <QuietButton
      className={styles.opens}
      startIcon={<ViewSidebarOutlined />}
      aria-label={t('chat.details.title')}
      aria-expanded={isOpen}
      aria-controls={PANEL_ID}
      sx={isOpen ? { '&, &:hover': { bgcolor: 'var(--selected)', color: 'var(--text)' } } : undefined}
      onClick={() => isOpen ? close() : open()}
    >
      <span>{t('chat.details.title')}</span>
    </QuietButton>
  );
}
