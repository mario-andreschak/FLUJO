'use client';

import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import ExpandLessRounded from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import ViewColumnOutlined from '@mui/icons-material/ViewColumnOutlined';
import WebAssetOutlined from '@mui/icons-material/WebAssetOutlined';
import { visuallyHidden } from '@mui/utils';
import { CutText, Face } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chooseView } from './opening';
import { changeSide, closeByHand, showOnSide } from './sides';
import { useAppName, useViewName } from './useViewName';
import { ViewMenu } from './ViewMenu';
import type { AppView, Side } from './views';
import styles from './views.module.css';

const towards = { left: ChevronLeftRounded, right: ChevronRightRounded, top: ExpandLessRounded, bottom: ExpandMoreRounded };
const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const;

/** A tab and the panel it opens belong together for somebody who hears the page. */
export const panelId = (view: string) => `view-${view}`;

/** The tabs of some views. They follow the usual keys; Delete closes one. */
export function ViewTabs({ label, tabs, active, isUpright = false, before, onShow, onPull }: {
  label: string;
  tabs: readonly AppView[];
  active: AppView | undefined;
  /** Below one another, only with their faces. */
  isUpright?: boolean;
  /** Where a pulled tab would go: in front of the one of this view, or empty behind the last one. */
  before?: string;
  onShow: (id: string) => void;
  onPull?: (event: PointerEvent<HTMLElement>, view: AppView) => void;
}) {
  const { t } = useI18n();
  const nameOf = useViewName();
  const appNameOf = useAppName();
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const at = tabs.findIndex(({ id }) => id === active?.id);
    if (event.key === 'Delete' && active) {
      event.preventDefault();
      const next = tabs[at + 1] ?? tabs[at - 1];
      if (next) list.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
      void closeByHand(active.id);
      return;
    }
    const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const { id } = tabs.at(to % tabs.length)!;
    onShow(id);
    list.current?.querySelector<HTMLElement>(`[data-tab="${id}"]`)?.focus();
  };
  return (
    <div ref={list} role="tablist" aria-label={label} aria-orientation={isUpright ? 'vertical' : undefined} className={styles.tabs} data-drop-last={before === '' || undefined} onKeyDown={onKeyDown}>
      {tabs.map(view => {
        const name = nameOf(view, tabs);
        return (
          <div key={view.id} role="presentation" className={styles.tab} data-front={view === active || undefined} data-tab-of={view.id} data-drop-before={before === view.id || undefined}>
            <Tooltip title={isUpright ? name : ''} placement="right">
              <button
                type="button"
                role="tab"
                data-tab={view.id}
                aria-selected={view === active}
                aria-controls={panelId(view.id)}
                tabIndex={view === active ? 0 : -1}
                onClick={() => onShow(view.id)}
                onPointerDown={event => onPull?.(event, view)}
              >
                <Face name={appNameOf(view)} isThing size={18} />
                {isUpright ? <span style={visuallyHidden}>{name}</span> : <CutText className={styles.tabName}>{name}</CutText>}
                {(view.hasNews || view.news) && <span className={styles.sign}><span style={visuallyHidden}>{t('views.isNew')}</span></span>}
              </button>
            </Tooltip>
            {!isUpright && (
              <button type="button" tabIndex={-1} className={styles.closeTab} aria-label={t('views.closeThis', { view: name })} onClick={() => void closeByHand(view.id)}>
                <CloseRounded />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The tabs of one side and what can be done with all of it. Folded, a side at the left or right is a narrow rail. */
export function SideBar({ chatId, side, tabs, active, isOpen, isSplit, before, onPull }: {
  chatId: string;
  side: Side;
  tabs: readonly AppView[];
  active: AppView;
  isOpen: boolean;
  isSplit: boolean;
  before?: string;
  onPull: (event: PointerEvent<HTMLElement>, view: AppView) => void;
}) {
  const { t } = useI18n();
  const Fold = towards[isOpen ? side : opposite[side]];
  const isUpright = !isOpen && (side === 'left' || side === 'right');
  return (
    <div className={styles.bar} data-upright={isUpright || undefined}>
      <ViewTabs label={t(`views.side.${side}`)} tabs={tabs} active={active} isUpright={isUpright} before={before} onShow={showOnSide} onPull={onPull} />
      {isOpen && (
        <Tooltip title={t('views.choose.title')} disableInteractive>
          <IconButton size="small" aria-label={t('views.choose.title')} onClick={() => chooseView({ spot: 'beside', chatId, side })}><AddRounded fontSize="small" /></IconButton>
        </Tooltip>
      )}
      <span className={styles.space} />
      {isOpen && tabs.length > 1 && (
        <Tooltip title={t(isSplit ? 'views.unsplit' : 'views.split')} disableInteractive>
          <IconButton size="small" aria-pressed={isSplit} aria-label={t('views.split')} onClick={() => changeSide(chatId, side, { isSplit: !isSplit })}>
            {isSplit ? <WebAssetOutlined fontSize="small" /> : <ViewColumnOutlined fontSize="small" />}
          </IconButton>
        </Tooltip>
      )}
      {isOpen && !isSplit && <ViewMenu view={active} />}
      <Tooltip title={t(isOpen ? 'views.fold' : 'views.unfold')} disableInteractive>
        <IconButton
          size="small"
          aria-expanded={isOpen}
          aria-label={t(isOpen ? 'views.fold' : 'views.unfold')}
          onClick={() => isOpen ? changeSide(chatId, side, { isFolded: true }) : showOnSide(active.id)}
        >
          <Fold fontSize="small" />
        </IconButton>
      </Tooltip>
    </div>
  );
}
