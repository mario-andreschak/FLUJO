'use client';

import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import DragIndicatorRounded from '@mui/icons-material/DragIndicatorRounded';
import ExpandRounded from '@mui/icons-material/ExpandRounded';
import CompressRounded from '@mui/icons-material/CompressRounded';
import UnfoldLessRounded from '@mui/icons-material/UnfoldLessRounded';
import UnfoldMoreRounded from '@mui/icons-material/UnfoldMoreRounded';
import { useMay } from '@/frontend/access/rights';
import { useChatActions } from '@/frontend/chat/store/react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { ChatOfView } from './ChatOfView';
import { lookForTile } from './dashboard';
import styles from './dashboard.module.css';
import { takeOffDashboard } from './giving';
import { startTool } from './opening';
import { shift } from './sides';
import { StandingView } from './StandingView';
import { fitted } from './tiles';
import { ToolButtons } from './ToolButtons';
import { useAppViews } from './useAppViews';
import { useToolsOf } from './useToolsOf';
import type { Way } from './ViewMenu';
import { changeView, type AppView, type TileSize } from './views';

/** From these widths on the head has room for the name of the chat and so many buttons of tools. Otherwise the menu has them. */
const buttonsIn = (width: number) => width >= 640 ? 3 : width >= 420 ? 1 : 0;

const KEYS: Readonly<Record<string, { x: number; y: number }>> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};
const onArrows = (change: (step: { x: number; y: number }) => void) => (event: KeyboardEvent) => {
  const step = KEYS[event.key];
  if (!step) return;
  event.preventDefault();
  change(step);
};

/** A view on the dashboard. It lives on in its place: another order or size is only said in CSS. */
export function DashboardTile({ view, name, place, columns, size, columnWidth, drop, isPulled, instead, onPullHead, onPullCorner }: {
  view: AppView;
  name: string;
  /** Which one it is, in their order. */
  place: number;
  columns: number;
  size: TileSize;
  columnWidth: number;
  drop: 'before' | 'behind' | undefined;
  isPulled: boolean;
  /** Why its app cannot be here now. */
  instead: ReactNode;
  onPullHead: (event: PointerEvent<HTMLElement>) => void;
  onPullCorner: (event: PointerEvent<HTMLElement>, tile: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const { id, chatId } = view;
  const chats = useChatActions();
  const mayWrite = useMay('edit');
  const isPhone = useIsSmallWindow();
  const slot = useRef<HTMLDivElement>(null);
  const isSeen = useAppViews(({ seen }) => seen.has(id));
  const isSought = useAppViews(({ dashboard }) => dashboard.sought === id);
  const most = buttonsIn(size.width * columnWidth);
  const { value: tools = [] } = useToolsOf(mayWrite && isSeen && most > 0 && !instead ? view : undefined);
  useEffect(() => {
    if (!isSought) return;
    slot.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    lookForTile(undefined);
  }, [isSought]);

  const { ask, shown, failure } = view;
  const hasFailedMeanwhile = instead !== undefined && ask !== undefined && failure !== undefined;
  useEffect(() => {
    if (hasFailedMeanwhile) changeView(id, { failure: undefined, waits: !shown, isResting: !shown });
  }, [id, hasFailedMeanwhile, shown]);

  const resize = ({ x, y }: { x: number; y: number }) => changeView(id, { tile: fitted({ width: size.width + x, height: size.height + y }, columns) });
  const way = (key: string, label: string, icon: ReactNode, x: number, y: number): Way[] => {
    const next = fitted({ width: size.width + x, height: size.height + y }, columns);
    return next.width === size.width && next.height === size.height ? [] : [{ key, label, icon, onSelect: () => resize({ x, y }) }];
  };
  const ways = [
    ...way('wider', t('views.dashboard.wider'), <ExpandRounded className={styles.sideways} />, 1, 0),
    ...way('narrower', t('views.dashboard.narrower'), <CompressRounded className={styles.sideways} />, -1, 0),
    ...way('higher', t('views.dashboard.higher'), <UnfoldMoreRounded />, 0, 1),
    ...way('lower', t('views.dashboard.lower'), <UnfoldLessRounded />, 0, -1),
  ];
  return (
    <div
      ref={slot}
      className={styles.slot}
      data-tile={id}
      data-drop={drop}
      data-pulled={isPulled || undefined}
      style={{ order: place, '--columns': size.width, '--rows': size.height } as CSSProperties}
    >
      <StandingView
        view={view}
        name={name}
        className={styles.tile}
        ways={ways}
        instead={instead}
        onPullHead={isPhone ? undefined : onPullHead}
        grip={isPhone ? undefined : (
          <IconButton size="small" data-grip aria-label={t('views.dashboard.move', { view: name })} onKeyDown={onArrows(({ x, y }) => shift(id, x + y < 0 ? -1 : 1))}>
            <DragIndicatorRounded fontSize="small" />
          </IconButton>
        )}
        buttons={(
          <>
            {chatId !== undefined && most > 0 && <ChatOfView chatId={chatId} />}
            {tools.length > 0 && <ToolButtons view={name} tools={tools} most={most} onChoose={tool => startTool(view, tool)} />}
          </>
        )}
        last={(
          <Tooltip title={t('views.dashboard.remove')} disableInteractive>
            <IconButton size="small" aria-label={t('views.closeThis', { view: name })} onClick={() => takeOffDashboard(chats, [id], name)}><CloseRounded fontSize="small" /></IconButton>
          </Tooltip>
        )}
      >
        {!isPhone && !view.isLarge && (
          <button
            type="button"
            className={styles.corner}
            aria-label={t('views.dashboard.size', { view: name })}
            onKeyDown={onArrows(resize)}
            onPointerDown={event => onPullCorner(event, slot.current!)}
          />
        )}
      </StandingView>
    </div>
  );
}
